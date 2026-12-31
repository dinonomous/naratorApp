import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import type { BaseMessage } from '@langchain/core/messages'
import { type InteropZodType } from '@langchain/core/utils/types'
import { config } from '~/core/config'
import { getApiKey, getModelChoice, type ModelSlot, type Provider, type Thinking } from '../settings'
import { agentQueue, checkJson, checkText, currentAgent, jsonSchemaOf, outsideAgentScope, type AgentOwner } from './agentQueue'
import { Cooldown } from './cooldown'
import { buildChatModel, pinRouting, type ThinkingLevel } from './providers'
import { learnOffStep, reasoningForStep, setReasoning, type OffStep } from './reasoning'
import { callWithRetry } from './retry'
import {
  chatMessages,
  generateNativeStructured,
  generateSchemaInPrompt,
  generateText,
  isSchemaIgnored,
  isSchemaUnsupported,
  type StructuredContext,
  type StructuredOptions,
} from './structured'
import { currentUsageScope, recordUsage, TokenUsageCallbackHandler, withUsageScope, type UsageScope } from './usageTracker'

export type { StructuredOptions } from './structured'
export type { ThinkingLevel } from './providers'

export interface LLMServiceOptions {
  /**
   * Which Settings → Models row this instance runs: provider, model and
   * thinking level all come from there, resolved once at construction.
   */
  slot: ModelSlot
  /**
   * Overrides the slot's thinking level for this caller only. For a measured
   * exception, not taste: cast resolve shares the general slot but breaks when
   * its budget is capped (see resolveGroups.ts).
   */
  thinking?: Thinking
  temperature?: number
  topP?: number
  topK?: number
  signal?: AbortSignal
  /**
   * Identifies this instance's calls in the token-usage log. Set once here, at
   * construction — every `generate*()` call this instance makes is labeled
   * automatically. Defaults to the slot name.
   */
  label?: string
}

/** Options of the plain-text calls. `system` is sent as a system message ahead of the prompt (the agent path shows it first). */
export interface TextOptions {
  system?: string
}

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }

/**
 * The model client the pipeline stages talk to. It owns one instance's state
 * (cooldown, the "thinking off" rung, whether the provider enforces schemas)
 * and is otherwise an orchestrator: clients are built in providers.ts, the
 * transport retry loop is retry.ts, schema fallback and repair are structured.ts.
 */
export class LLMService {
  private llm!: BaseChatModel
  private signal?: AbortSignal
  // ponytail: per instance, so two stages or chapters on the same key don't
  // share it; a module-level map keyed by provider+model if that shows in logs.
  private rateLimit = new Cooldown()
  private openRouter: boolean
  private sarvam: boolean
  private opencode: boolean
  /**
   * True for the OpenAI-shaped providers, which all take a JSON schema in
   * `response_format` and can all be wrong about it. Gemini enforces natively
   * and must keep throwing its own errors, so it is excluded.
   */
  private get openAiCompatible(): boolean {
    return this.openRouter || this.sarvam || this.opencode
  }
  /**
   * Set once a provider proves it cannot enforce a response schema, after
   * which every call on this instance takes the text-JSON path.
   *
   * Structured output has three mechanisms and OpenRouter models pick and
   * choose: Gemini enforces natively; OpenAI-style models use tool calling;
   * and the creative finetunes this exists to evaluate typically reject
   * `tools` outright but DO accept a JSON schema in `response_format` (that is
   * exactly what thedrummer/cydonia-24b-v4.1 advertises). So OpenRouter is
   * tried with `method: 'jsonSchema'` rather than the default function-calling,
   * and only falls back to describing the schema in the prompt if even that is
   * refused — one wasted retry cycle per stage run, not per batch.
   */
  private schemaInPrompt = false

  /** Resolved once per instance, on the first structured call. See `pinRouting`. */
  private routingPinned: Promise<void> | null = null
  /** Which rung of the "thinking off" ladder is being sent (see reasoning.ts); null = not an off-thinking OpenRouter call. */
  private offStep: OffStep | null = null
  /** The model id this instance calls — what vision records on its results. */
  readonly model: string
  readonly provider: Provider | 'agent'
  /**
   * Set when this instance was built inside work an agent harness started (agentQueue.ts): every call
   * goes to that harness instead of the slot's provider, and no key is read.
   */
  private agent?: { owner: AgentOwner; label: string; slot: string; scope?: UsageScope; hints: { temperature?: number; thinking?: string } }

  constructor(options: LLMServiceOptions) {
    const owner = currentAgent()
    if (owner) {
      this.signal = options.signal
      this.model = `agent:${owner.harness}`
      this.provider = 'agent'
      this.openRouter = false
      this.sarvam = false
      this.opencode = false
      this.agent = {
        owner,
        label: options.label ?? options.slot,
        slot: options.slot,
        scope: currentUsageScope(),
        hints: { temperature: options.temperature, thinking: options.thinking },
      }
      return
    }
    // Both throw a SettingsError naming the Settings row to fix, which is what
    // the stage then fails with — before any work, not on the first batch.
    const choice = getModelChoice(options.slot)
    const apiKey = getApiKey(choice.provider)
    const thinking = options.thinking ?? choice.thinking
    const thinkingLevel: ThinkingLevel | undefined = thinking === 'off' ? undefined : thinking
    const callbacks = [new TokenUsageCallbackHandler(options.label ?? options.slot, choice.provider, choice.model)]

    this.signal = options.signal
    this.model = choice.model
    this.provider = choice.provider
    this.sarvam = choice.provider === 'sarvam'
    this.openRouter = choice.provider === 'openrouter'
    this.opencode = choice.provider === 'opencode'
    const built = buildChatModel(choice.provider, choice.model, apiKey, thinkingLevel, options, callbacks)
    this.llm = built.llm
    this.offStep = built.offStep
  }

  /** Restricts routing to schema-enforcing hosts, once per instance, before the first structured call. */
  private pinRouting(): Promise<void> {
    if (!this.openRouter) return Promise.resolve()
    this.routingPinned ??= pinRouting(this.llm, this.model)
    return this.routingPinned
  }

  /** This instance's transport retry loop (retry.ts), bound to its cooldown, cancel signal and thinking ladder. */
  private retry<T>(fn: () => Promise<T>): Promise<T> {
    return callWithRetry(
      {
        signal: this.signal,
        rateLimit: this.rateLimit,
        budgets: { failures: config.pipelineMaxRetries, rateLimits: config.rateLimitRetries },
        offStep: () => this.offStep,
        onStepDown: (from, to) => {
          // Several calls can be in flight when a model refuses "off"; only the first refusal steps down.
          if (this.offStep !== from) return
          this.offStep = to
          learnOffStep(this.model, to)
          setReasoning(this.llm as unknown as Parameters<typeof setReasoning>[0], reasoningForStep(to))
          console.warn(
            `[llm] ${this.model} refused thinking=none; retrying with ${to === 'minimal' ? 'effort=minimal' : 'no reasoning parameter'}`,
          )
        },
      },
      fn,
    )
  }

  private structuredContext(): StructuredContext {
    return {
      llm: this.llm,
      signal: this.signal,
      model: this.model,
      openAiCompatible: this.openAiCompatible,
      validationAttempts: config.structuredValidationAttempts,
      retry: (fn) => this.retry(fn),
    }
  }

  /** Simple text-based generation. Same retry loop as structured calls. */
  async generate(prompt: string, options: TextOptions = {}): Promise<string> {
    if (this.agent) return this.ask([{ type: 'text', text: prompt }], undefined, options) as Promise<string>
    // Pinned like the structured calls: an unrestricted pool is what stopped
    // narrate ever warming a prompt cache. See pinRouting.
    await this.pinRouting()
    return generateText(this.structuredContext(), prompt, options.system)
  }

  /** Structured output from pre-built multimodal content parts. */
  async generateParsedWithContent<T extends Record<string, unknown>>(
    contentParts: ContentPart[],
    schema: InteropZodType<T>,
    options: StructuredOptions<T> = {},
  ): Promise<T> {
    if (this.agent) return this.ask(contentParts, schema, options) as Promise<T>
    return this.generateStructured(chatMessages(contentParts, options.system), schema, options)
  }

  /** Plain text generation from pre-built multimodal content parts. */
  async generateWithContent(contentParts: ContentPart[], options: TextOptions = {}): Promise<string> {
    if (this.agent) return this.ask(contentParts, undefined, options) as Promise<string>
    return generateText(this.structuredContext(), contentParts, options.system)
  }

  /** Structured JSON from a plain text prompt. */
  async generateParsed<T extends Record<string, unknown>>(
    prompt: string,
    schema: InteropZodType<T>,
    options: StructuredOptions<T> = {},
  ): Promise<T> {
    if (this.agent) return this.ask([{ type: 'text', text: prompt }], schema, options) as Promise<T>
    return this.generateStructured(chatMessages(prompt, options.system), schema, options)
  }

  /**
   * One call answered by the agent harness. The same schema and `accept` check as the API path decide
   * whether its answer is used; a rejection goes back to the harness with the reason, in place of the
   * repair call. The retry ladder, cooldown and schema fallback don't apply: there is no provider.
   */
  private async ask<T extends Record<string, unknown>>(
    parts: ContentPart[],
    schema?: InteropZodType<T>,
    options: StructuredOptions<T> = {},
  ): Promise<unknown> {
    const agent = this.agent!
    const started = Date.now()
    const usage = {
      label: agent.label,
      provider: 'agent',
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      scope: agent.scope,
    }
    try {
      const answer = await agentQueue.enqueue({
        label: agent.label,
        slot: agent.slot,
        scope: agent.scope,
        hints: agent.hints,
        output: schema ? { kind: 'json', schema: jsonSchemaOf(schema) } : { kind: 'text' },
        parts,
        system: options.system,
        signal: this.signal,
        attempts: config.structuredValidationAttempts + 1,
        validate: (raw) => (schema ? checkJson(schema, raw, options.accept) : checkText(raw)),
        fallback: () => this.viaApi(parts, schema, options),
      })
      // The API fallback's own call already wrote its ledger row (with tokens and cost).
      if (!answer.viaApi)
        recordUsage({
          ...usage,
          model: answer.model ? `${this.model}/${answer.model}` : this.model,
          ok: true,
          latencyMs: Date.now() - started,
        })
      return answer.value
    } catch (err) {
      if (!this.signal?.aborted) {
        const error = err instanceof Error ? err.message : String(err)
        recordUsage({ ...usage, model: this.model, ok: false, error, latencyMs: Date.now() - started })
      }
      throw err
    }
  }

  /**
   * Plan 37 J4: the same call on the slot's own provider (the path the app takes with no agent), for the queue's
   * `answerByFallback`. Built outside the agent scope so it reads the slot's key and model; throws a SettingsError
   * when the slot has none. Bills the user's key.
   */
  private viaApi<T extends Record<string, unknown>>(
    parts: ContentPart[],
    schema: InteropZodType<T> | undefined,
    options: StructuredOptions<T>,
  ) {
    const { slot, label, scope, hints } = this.agent!
    return outsideAgentScope(() =>
      withUsageScope(scope ?? {}, async () => {
        const api = new LLMService({
          slot: slot as ModelSlot,
          label,
          signal: this.signal,
          thinking: hints.thinking as Thinking | undefined,
          temperature: hints.temperature,
        })
        const value = schema
          ? await api.generateParsedWithContent(parts, schema, options)
          : await api.generateWithContent(parts, { system: options.system })
        return { value, model: api.model }
      }),
    )
  }

  /**
   * Shared by generateParsed/generateParsedWithContent. On a schema
   * validation failure — the model responded, its output just didn't match
   * — gives it one cheap text-only repair attempt (its own prior output +
   * "fix the shape", no images or original prompt bulk resent) before
   * falling through to callWithRetry's normal full-resend retry. Most
   * validation failures are shape problems (a missing field, a stray
   * markdown fence, a wrong type) the model can usually fix from its own
   * output alone, without re-seeing the source material — so this trades
   * negligible extra latency on the rare failure for not re-sending a full
   * image batch (vision) or full context block (narration) just to ask for
   * the same content again.
   */
  private async generateStructured<T extends Record<string, unknown>>(
    messages: BaseMessage[],
    schema: InteropZodType<T>,
    options: StructuredOptions<T> = {},
  ): Promise<T> {
    // Providers that can't enforce a schema: describe it in the prompt and
    // parse the text back. This is the path every roleplay/creative finetune
    // takes. It also has to re-supply the shape, because JSON_OUTPUT was
    // deliberately stripped of field names and the example blob once Gemini
    // began enforcing the schema natively — that information now only exists
    // in the zod schema, so it is rendered from there rather than duplicated.
    if (this.schemaInPrompt) return generateSchemaInPrompt(this.structuredContext(), messages, schema, options)
    await this.pinRouting()
    try {
      return await generateNativeStructured(this.structuredContext(), messages, schema, options)
    } catch (err) {
      // Only a shape problem earns the fallback; a rate limit or a network
      // error must keep surfacing as itself. Two shapes of it: an explicit
      // refusal of the mechanism, and a model that accepts the mechanism and
      // then ignores it (see isSchemaIgnored).
      if (!this.openAiCompatible) throw err
      const ignored = isSchemaIgnored(err)
      if (!ignored && !isSchemaUnsupported(err)) throw err
      console.warn(
        ignored
          ? '[llm] Model accepted json_schema but never returned matching output — falling back to schema-in-prompt for this run.'
          : '[llm] Model refused response_format/json_schema — falling back to schema-in-prompt for this run.',
      )
      this.schemaInPrompt = true
      return generateSchemaInPrompt(this.structuredContext(), messages, schema, options)
    }
  }
}
