import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import { ChatOpenAI } from '@langchain/openai'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessage, HumanMessage } from '@langchain/core/messages'
import { type InteropZodType } from '@langchain/core/utils/types'
import { toJsonSchema } from '@langchain/core/utils/json_schema'
import { config } from '~/core/config'
import { describeSchemaViolation, extractJson } from './jsonExtract'
import { structuredOutputProviders } from './openrouterRouting'
import { TokenUsageCallbackHandler } from './usageTracker'

export interface StructuredOptions<T> {
  /**
   * Extra "is this actually usable?" test, run after the schema passes.
   *
   * A zod schema constrains SHAPE, not substance, and the degenerate shape is
   * usually still legal: `{"panels": []}` satisfies `z.array(...)` with nothing
   * in it. A model that returned empty content will happily produce exactly
   * that when asked to repair itself, and without this the empty answer counts
   * as success — which silently skips the schema-in-prompt fallback that would
   * have produced the real one. Callers that know what "non-empty" means for
   * their schema say so here.
   */
  accept?: (value: T) => boolean
}

export type ThinkingLevel = 'low' | 'medium' | 'high'

export interface LLMServiceOptions {
  model: string
  temperature?: number
  topP?: number
  topK?: number
  /** Only applied for gemini-3 models gate. */
  thinkingLevel?: ThinkingLevel
  signal?: AbortSignal
  /**
   * Identifies this instance's calls in the token-usage log (e.g. 'vision',
   * 'narration'). Set once here, at construction — every `generate*()` call
   * this instance makes is labeled automatically, no per-call-site code.
   * Defaults to `model` so an instance that skips this still gets tracked,
   * just less legibly.
   */
  label?: string
}

export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

/**
 * True when a failure means "this model cannot enforce a schema", as opposed to
 * a transport or quota problem. Providers word this inconsistently, so match on
 * the mechanism names rather than on any one provider's phrasing.
 */
function isSchemaUnsupported(err: unknown): boolean {
  const m = (err instanceof Error ? err.message : String(err)).toLowerCase()
  if (m.includes('429') || m.includes('rate limit') || m.includes('timeout')) return false
  return (
    m.includes('response_format') ||
    m.includes('json_schema') ||
    m.includes('tool') ||
    m.includes('function call') ||
    m.includes('not supported') ||
    m.includes('unsupported')
  )
}

/**
 * True when the model ACCEPTED the schema mechanism but never produced output
 * matching it — the retry loop exhausted on validation, not on transport.
 *
 * This is a different failure from `isSchemaUnsupported`: a provider that
 * quietly ignores `response_format` (or a reasoning model that spends its whole
 * completion on thinking tokens and returns an empty content field) never
 * raises an explicit refusal, so the refusal-only fallback never fired and the
 * stage burned every retry — plus a repair call each — on every batch, then
 * failed anyway. Matches only the message thrown below, which is reached solely
 * after `callWithRetry` has already given up.
 */
function isSchemaIgnored(err: unknown): boolean {
  return /zod validation error/i.test(err instanceof Error ? err.message : String(err))
}

/**
 * What the repair call is told when the shape was fine but the content was not.
 * Kept distinct from the schema-violation messages because the fix is different:
 * nothing is structurally wrong, the model simply has to produce the entries.
 */
const EMPTY_RESULT_VIOLATION =
  'the JSON was structurally valid but contained no entries — it was empty. ' +
  'The structure was never the problem: produce the actual items that were asked for.'

/** Schema-valid AND caller-acceptable. See StructuredOptions.accept. */
function usable<T>(value: T | null, accept?: (value: T) => boolean): value is T {
  return value !== null && (!accept || accept(value))
}


function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('cancelled')
}

function interruptibleSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('cancelled'))
      return
    }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new Error('cancelled'))
      },
      { once: true },
    )
  })
}

/** Parses an optional "retry in Xs" hint from provider error text; else a default wait. */
function rateLimitSleepSeconds(errMessage: string, fallback = 15): number {
  const match = errMessage.toLowerCase().match(/retry in ([\d.]+)/)
  return match ? Number(match[1]) + 1 : fallback
}

/**
 * normalizes LangChain/Gemini
 * message content to plain text. Needed because gemini-3 models with
 * thinking enabled return `.content` as an array of blocks (some tagged
 * "thinking"/"thought") rather than a plain string.
 */
function messageContentToText(content: unknown): string {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const texts: string[] = []
    for (const part of content) {
      if (typeof part === 'string') {
        texts.push(part)
        continue
      }
      if (part && typeof part === 'object') {
        const p = part as Record<string, unknown>
        const blockType = String(p.type ?? '')
        if (blockType === 'thinking' || blockType === 'thought') continue
        if (typeof p.text === 'string') texts.push(p.text)
      }
    }
    return texts.join('')
  }
  return String(content)
}

/**
 * OpenRouter model ids are always `vendor/model` (`deepseek/deepseek-chat`,
 * `sao10k/l3-8b-stheno-v3.2`); Gemini ids never contain a slash. So the model
 * id alone picks the provider — no provider enum, no factory, and switching
 * one stage to OpenRouter is just setting that stage's model env var.
 */
export function isOpenRouterModel(model: string): boolean {
  return !isSarvamModel(model) && model.includes('/')
}

/**
 * Sarvam ids are `sarvam-105b` / `sarvam-105b-conversations` — no slash, so
 * without this they would fall through to Gemini and fail on an unknown model.
 *
 * Sarvam's chat API is OpenAI-compatible (`POST {base}/chat/completions`,
 * `Authorization: Bearer`), so it reuses the ChatOpenAI client already here
 * rather than adding a dependency: `langchain-sarvam` is Python-only and there
 * is no JS equivalent. Both `tools` and `response_format: json_schema` are
 * supported, so structured output takes the same jsonSchema path as OpenRouter.
 *
 * It is TEXT-ONLY. Do not point VISION_MODEL or THUMBNAIL_PROMPT_MODEL here.
 */
export function isSarvamModel(model: string): boolean {
  return model.startsWith('sarvam-')
}

export class LLMService {
  private llm: BaseChatModel
  private signal?: AbortSignal
  private openRouter: boolean
  private sarvam: boolean
  /**
   * True for the two OpenAI-shaped providers, which both take a JSON schema in
   * `response_format` and can both be wrong about it. Gemini enforces natively
   * and must keep throwing its own errors, so it is excluded.
   */
  private get openAiCompatible(): boolean {
    return this.openRouter || this.sarvam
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
  private readonly model: string

  constructor(options: LLMServiceOptions) {
    this.signal = options.signal
    this.model = options.model
    this.sarvam = isSarvamModel(options.model)
    this.openRouter = isOpenRouterModel(options.model)

    if (this.sarvam) {
      if (!config.sarvamApiKey) {
        throw new Error(
          `Sarvam model "${options.model}" requested but SARVAM_API_KEY is not set ` +
            '(add it to the .env at the project root).',
        )
      }
      this.llm = new ChatOpenAI({
        model: options.model,
        apiKey: config.sarvamApiKey,
        temperature: options.temperature ?? 0,
        topP: options.topP,
        maxRetries: 0, // this class does its own retry loop
        timeout: config.sarvamTimeoutMs, // see config: an unbounded call stalled a run for 82 minutes
        configuration: { baseURL: config.sarvamBaseUrl },
        // Unlike every other provider here, `maxTokens` is set explicitly:
        // Sarvam's default of 2048 is shared with an always-on reasoning
        // preamble that can consume all of it. See config.sarvamMaxTokens.
        maxTokens: config.sarvamMaxTokens,
        modelKwargs: {
          // Sarvam takes `reasoning_effort` top-level, unlike OpenRouter's
          // nested `reasoning.effort`. ALWAYS sent, never conditional on
          // `thinkingLevel`: sarvam-105b reasons whether or not you ask, and
          // omitting this returns `content: null` on a trivial prompt (see
          // config.sarvamReasoningEffort). thinkingLevel still overrides it
          // for a stage that wants to pay for more.
          reasoning_effort: options.thinkingLevel ?? config.sarvamReasoningEffort,
        },
        // None of OpenRouter's `provider` routing applies — Sarvam serves its
        // own model, so there is no host pool to pin, prefer, or deny.
        callbacks: [new TokenUsageCallbackHandler(options.label ?? options.model, options.model)],
      })
      return
    }

    if (this.openRouter) {
      if (!config.openrouterApiKey) {
        throw new Error(
          `OpenRouter model "${options.model}" requested but OPENROUTER_API_KEY is not set ` +
            '(add it to the .env at the project root).',
        )
      }
      this.llm = new ChatOpenAI({
        model: options.model,
        apiKey: config.openrouterApiKey,
        temperature: options.temperature ?? 0,
        topP: options.topP,
        maxRetries: 0, // this class does its own retry loop
        configuration: { baseURL: config.openrouterBaseUrl },
        modelKwargs: {
          // OpenRouter fans one model id out across many hosts, and they do NOT
          // behave alike: deepseek-v4-flash returned a well-formed batch from
          // DeepInfra and Alibaba, and empty content from StreamLake, for the
          // identical request. `require_parameters` restricts routing to hosts
          // that actually implement what was asked for — without it, one batch
          // in a chapter can silently land on a host that ignores
          // response_format and comes back with nothing.
          provider: { require_parameters: true },
          // Reasoning models on OpenRouter default to an UNBOUNDED thinking
          // budget. Measured on one narration batch: out=18398 tokens for ~400
          // words of prose, so ~18k went to reasoning nobody reads — 100s of
          // latency and the whole output-token bill, per batch. thinkingLevel
          // was only ever wired to the Gemini client, so the existing knob
          // silently did nothing here. A non-reasoning model ignores this field.
          ...(options.thinkingLevel ? { reasoning: { effort: options.thinkingLevel } } : {}),
        },
        callbacks: [new TokenUsageCallbackHandler(options.label ?? options.model, options.model)],
      })
      return
    }

    if (!config.googleApiKey) {
      throw new Error(
        'Gemini API key missing. Set GOOGLE_API_KEY or GEMINI_API_KEY ' +
          '(e.g. in a .env file at the project root: GOOGLE_API_KEY=your_key).',
      )
    }

    const isGemini3 = /gemini-3/i.test(options.model)
    const thinkingConfig =
      options.thinkingLevel && isGemini3
        ? { thinkingLevel: options.thinkingLevel.toUpperCase() as 'LOW' | 'MEDIUM' | 'HIGH' }
        : undefined

    this.llm = new ChatGoogleGenerativeAI({
      model: options.model,
      apiKey: config.googleApiKey,
      temperature: options.temperature ?? 0,
      topP: options.topP,
      topK: options.topK,
      convertSystemMessageToHumanContent: true,
      maxRetries: 0, // this class does its own retry loop
      thinkingConfig,
      // Fires on every invocation this model makes, including through
      // `.withStructuredOutput()` — see usageTracker.ts's header comment.
      callbacks: [new TokenUsageCallbackHandler(options.label ?? options.model, options.model)],
    })
  }

  /**
   * Restricts routing to hosts that actually enforce a JSON schema, once per
   * instance and only when a structured call is about to happen (a plain
   * `generate()` has nothing to enforce, so it keeps the full host pool).
   *
   * Applied after construction because the lookup is async and the constructor
   * is not. `modelKwargs` is spread into the body by `invocationParams()` on
   * every request, so a later write is honoured — but it MUST be an in-place
   * mutation of the original object, never a replacement.
   *
   * ChatOpenAI builds a second, internal `completions` model from the same
   * `fields` (chat_models/index.cjs), and it is THAT copy whose `modelKwargs`
   * is spread into the request (chat_models/completions.cjs). The two share one
   * object reference from construction, so mutating it in place updates both;
   * assigning `llm.modelKwargs = {...}` would rebind only the outer one and the
   * request would silently keep the old routing. Both are written below anyway,
   * so this does not depend on that sharing continuing to hold.
   */
  private pinRouting(): Promise<void> {
    if (!this.openRouter) return Promise.resolve()
    this.routingPinned ??= structuredOutputProviders(this.model)
      .then((providers) => {
        if (!providers || providers.length === 0) return
        const targets = [
          this.llm as ChatOpenAI,
          (this.llm as unknown as { completions?: ChatOpenAI }).completions,
        ]
        for (const target of targets) {
          if (!target) continue
          const kwargs = (target.modelKwargs ??= {}) as Record<string, unknown>
          const provider = (kwargs.provider ?? {}) as Record<string, unknown>
          // Mutate the held object; do not rebind `target.modelKwargs`.
          // `order` is first-choice, not exclusive — allow_fallbacks stays on.
          const preferred = config.openrouterPreferProviders
          kwargs.provider = {
            ...provider,
            only: providers,
            ...(preferred.length > 0 ? { order: preferred } : {}),
          }
        }
      })
      .catch(() => {
        /* never let a routing hint break generation */
      })
    return this.routingPinned
  }

  /** Throws once retries are exhausted; callers turn that into placeholder facts. */
  private async callWithRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: unknown
    for (let attempt = 1; attempt <= config.pipelineMaxRetries; attempt++) {
      checkCancelled(this.signal)
      try {
        return await fn()
      } catch (err) {
        lastError = err
        if (attempt === config.pipelineMaxRetries) break

        const message = err instanceof Error ? err.message : String(err)
        const isRateLimit = message.includes('429') || message.includes('RESOURCE_EXHAUSTED')
        const isValidationError = /zod|validation/i.test(message)

        if (isRateLimit) {
          await interruptibleSleep(rateLimitSleepSeconds(message) * 1000, this.signal)
        } else if (isValidationError) {
          await interruptibleSleep(1000, this.signal)
        } else {
          await interruptibleSleep(2000, this.signal)
        }
      }
    }
    throw lastError
  }

  /** Simple text-based generation. Same retry loop as structured calls. */
  async generate(prompt: string): Promise<string> {
    // Pinned like the structured calls: an unrestricted pool is what stopped
    // narrate ever warming a prompt cache. See pinRouting.
    await this.pinRouting()
    const message = new HumanMessage({ content: prompt })
    const response = await this.callWithRetry(() => this.llm.invoke([message]))
    return messageContentToText(response.content)
  }

  /** Structured output from pre-built multimodal content parts. */
  async generateParsedWithContent<T extends Record<string, unknown>>(
    contentParts: ContentPart[],
    schema: InteropZodType<T>,
    options: StructuredOptions<T> = {},
  ): Promise<T> {
    return this.generateStructured(new HumanMessage({ content: contentParts }), schema, options)
  }

  /** Plain text generation from pre-built multimodal content parts. */
  async generateWithContent(contentParts: ContentPart[]): Promise<string> {
    const message = new HumanMessage({ content: contentParts })
    const response = await this.callWithRetry(() => this.llm.invoke([message]))
    return messageContentToText(response.content)
  }

  /** Structured JSON from a plain text prompt. */
  async generateParsed<T extends Record<string, unknown>>(
    prompt: string,
    schema: InteropZodType<T>,
    options: StructuredOptions<T> = {},
  ): Promise<T> {
    return this.generateStructured(new HumanMessage({ content: prompt }), schema, options)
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
    message: HumanMessage,
    schema: InteropZodType<T>,
    options: StructuredOptions<T> = {},
  ): Promise<T> {
    // Providers that can't enforce a schema: describe it in the prompt and
    // parse the text back. This is the path every roleplay/creative finetune
    // takes. It also has to re-supply the shape, because JSON_OUTPUT was
    // deliberately stripped of field names and the example blob once Gemini
    // began enforcing the schema natively — that information now only exists
    // in the zod schema, so it is rendered from there rather than duplicated.
    if (this.schemaInPrompt) return this.generateSchemaInPrompt(message, schema, options)
    await this.pinRouting()
    try {
      return await this.generateNativeStructured(message, schema, options)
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
      return this.generateSchemaInPrompt(message, schema, options)
    }
  }

  private async generateNativeStructured<T extends Record<string, unknown>>(
    message: HumanMessage,
    schema: InteropZodType<T>,
    options: StructuredOptions<T> = {},
  ): Promise<T> {
    // `includeRaw: true` changes failure behavior: instead of throwing, a
    // validation failure comes back as `parsed: null` (re-verified against
    // @langchain/core@1.2.9's structured_output.cjs, which still builds the
    // parser with a `{ parsed: () => null }` fallback — its.d.ts claims
    // `parsed` is never null here, but the runtime fallback path proves
    // otherwise, so this is deliberately not trusting that type).
    const structuredLlm = this.openAiCompatible
      ? this.llm.withStructuredOutput(schema, { method: 'jsonSchema', includeRaw: true })
      : this.llm.withStructuredOutput(schema, { includeRaw: true })

    // Two nested budgets, deliberately separate. `callWithRetry` covers ONE
    // attempt's transport failures (429s, timeouts) where re-sending genuinely
    // helps. This loop counts SCHEMA failures, which re-sending mostly does not
    // fix — and each retry costs a whole image batch, so its budget is smaller.
    let violation = 'structured output did not match the schema'
    for (let attempt = 1; attempt <= config.structuredValidationAttempts; attempt++) {
      const result = (await this.callWithRetry(() => structuredLlm.invoke([message]))) as {
        raw: AIMessage
        parsed: T | null
      }
      if (usable(result.parsed, options.accept)) return result.parsed

      // Do NOT fall back to stringifying tool_calls: an empty `[]` there reads
      // downstream as "the model returned a JSON array" and sends you chasing a
      // schema-shape bug that isn't there. Empty content is its own failure —
      // the model spent its budget on reasoning and returned nothing.
      const content = messageContentToText(result.raw.content)
      const toolCalls = result.raw.tool_calls ?? []
      const rawText = content || (toolCalls.length > 0 ? JSON.stringify(toolCalls) : '')

      // Free first: langchain rejects on its own strict parse, but the answer is
      // often sitting right there behind a markdown fence or a reasoning
      // preamble. Costs no tokens, so it is always worth trying before paying.
      const salvaged = extractJson(schema, rawText)
      if (usable(salvaged, options.accept)) return salvaged

      violation =
        result.parsed !== null || salvaged !== null
          ? EMPTY_RESULT_VIOLATION
          : describeSchemaViolation(schema, rawText)
      const repaired = await this.repairStructuredOutput(schema, rawText, violation)
      if (usable(repaired, options.accept)) return repaired

      // Without this the reply is discarded and the failure is undiagnosable:
      // "did not match schema" cannot tell you whether the model returned prose,
      // a truncated object, or nothing at all. The length is the tell — a near
      // -zero rawText next to a large `out=` in the usage log means the
      // completion went to reasoning tokens and content came back empty.
      console.warn(
        `[llm] structured output rejected (attempt ${attempt}/${config.structuredValidationAttempts}, ` +
          `rawText ${rawText.length} chars): ${violation}`,
      )
    }

    throw new Error(`zod validation error: ${violation} (repair attempts also failed)`)
  }

  /**
   * Text-JSON path: append the schema to the prompt, invoke plainly, extract
   * the JSON object from whatever prose comes back. Shares `extractJson` with
   * the repair path, since "find the object in a chatty reply" is the same
   * problem both times.
   */
  private async generateSchemaInPrompt<T extends Record<string, unknown>>(
    message: HumanMessage,
    schema: InteropZodType<T>,
    options: StructuredOptions<T> = {},
  ): Promise<T> {
    const shape = JSON.stringify(toJsonSchema(schema))
    const text = typeof message.content === 'string' ? message.content : ''
    const instruction =
      `\n\n━━ OUTPUT SHAPE ━━\nReturn ONLY a JSON object matching this schema. ` +
      `No prose before or after it, no markdown fences.\n${shape}`

    return this.callWithRetry(async () => {
      const withShape =
        text.length > 0
          ? new HumanMessage({ content: text + instruction })
          : new HumanMessage({ content: [...(message.content as object[]), { type: 'text', text: instruction }] as never })
      const response = await this.llm.invoke([withShape])
      const rawText = messageContentToText(response.content)
      const parsed = extractJson(schema, rawText)
      if (usable(parsed, options.accept)) return parsed

      // Same distinction as the native path: a well-formed but empty answer is
      // a content failure, not a shape one, and must not be reported as a shape
      // one or the repair call is sent to fix the wrong thing.
      const violation =
        parsed !== null ? EMPTY_RESULT_VIOLATION : describeSchemaViolation(schema, rawText)
      const repaired = await this.repairStructuredOutput(schema, rawText, violation)
      if (usable(repaired, options.accept)) return repaired
      throw new Error(`zod validation error: ${violation}`)
    })
  }

  /**
   * One plain follow-up call asking the model to fix its own invalid output.
   *
   * Carries three things the old version left out, each traceable to an
   * observed failure:
   *  - WHAT was wrong, from `describeSchemaViolation`. "Rejected" alone is not
   *    actionable when the evidence is a two-character `[]`.
   *  - The SCHEMA. The original request is not resent (that is the whole point
   *    — no image batch), so without restating the shape the model is being
   *    asked to match something it can no longer see. One repair with neither
   *    of these spent 13.5k output tokens over 207s regenerating blind.
   *  - A bound on the echoed output, so a truncated 15k-token reply cannot make
   *    the repair call cost more than the call it is repairing.
   *
   * Deliberately not retried: a failed repair falls back to the caller's own
   * next attempt, and two blind repairs cost more than they recover.
   */
  private async repairStructuredOutput<T extends Record<string, unknown>>(
    schema: InteropZodType<T>,
    invalidRaw: string,
    violation: string,
  ): Promise<T | null> {
    const MAX_ECHO = 2000
    const echo =
      invalidRaw.length > MAX_ECHO
        ? `${invalidRaw.slice(0, MAX_ECHO)}\n…[truncated, ${invalidRaw.length} chars total]`
        : invalidRaw || '(empty response)'

    const prompt =
      'Your last response was rejected because it did not match the required JSON schema.\n\n' +
      `What was wrong: ${violation}\n\n` +
      `Your last response was:\n${echo}\n\n` +
      `It must match this JSON schema exactly:\n${JSON.stringify(toJsonSchema(schema))}\n\n` +
      'Return ONLY the corrected JSON object. Keep the content you already produced — ' +
      'fix the structure, do not start over or invent new material. ' +
      'No explanation, no markdown fences.'

    try {
      const response = await this.llm.invoke([new HumanMessage({ content: prompt })])
      return extractJson(schema, messageContentToText(response.content))
    } catch {
      return null
    }
  }
}
