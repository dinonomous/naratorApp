import { ChatGoogleGenerativeAI } from '@langchain/google-genai'
import { ChatOpenAI } from '@langchain/openai'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessage, HumanMessage } from '@langchain/core/messages'
import { interopSafeParse, type InteropZodType } from '@langchain/core/utils/types'
import { toJsonSchema } from '@langchain/core/utils/json_schema'
import { config } from '~/core/config'
import { TokenUsageCallbackHandler } from './usageTracker'

/**
 * Ported from `app/services/llm.py::LLMService` — Gemini only. Two paths
 * Python supports are deliberately not ported, both disabled by default in
 * Python's own config and not exercised by the app as it runs today:
 *   - The Ollama provider (`DEFAULT_LLM_PROVIDER` defaults to `"gemini"`).
 *   - The OpenAI 503-fallback (`OPENAI_FALLBACK_ENABLED` defaults to `false`).
 * If either is ever turned on, port them then — no point carrying unused
 * provider integrations now.
 *
 * One real capability gap: Python sets `client_options={"service_tier":
 * "flex"}` on the Gemini client for cheaper/lower-priority billing. Neither
 * `@langchain/google-genai` nor the underlying `@google/generative-ai` SDK
 * expose a service-tier option — there's nothing to port. This only affects
 * Gemini API billing tier, not the model, prompt, or output, so it's not a
 * functional difference from "works as it is now," but flagging it rather
 * than silently dropping it, per the migration plan.
 */

export type ThinkingLevel = 'low' | 'medium' | 'high'

export interface LLMServiceOptions {
  model: string
  temperature?: number
  topP?: number
  topK?: number
  /** Only applied for gemini-3 models, matching Python's `_is_gemini3_model()` gate. */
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

/** Pull the first JSON object out of a (possibly chatty) reply and validate it. */
function extractJson<T extends Record<string, unknown>>(
  schema: InteropZodType<T>,
  text: string,
): T | null {
  const match = text.match(/\{[\s\S]*\}/)
  if (!match) return null
  try {
    const parsed = interopSafeParse(schema, JSON.parse(match[0]))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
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
 * Ported from `_message_content_to_text` — normalizes LangChain/Gemini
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
  return model.includes('/')
}

export class LLMService {
  private llm: BaseChatModel
  private signal?: AbortSignal
  private openRouter: boolean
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

  constructor(options: LLMServiceOptions) {
    this.signal = options.signal
    this.openRouter = isOpenRouterModel(options.model)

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
      maxRetries: 0, // this class does its own retry loop, matching Python
      thinkingConfig,
      // Fires on every invocation this model makes, including through
      // `.withStructuredOutput()` — see usageTracker.ts's header comment.
      callbacks: [new TokenUsageCallbackHandler(options.label ?? options.model, options.model)],
    })
  }

  /** Ported from `_call_structured_with_retry`, simplified: always throws once
   * retries are exhausted (Python silently returns `None` on a final
   * rate-limit/validation failure specifically) — the caller treats a thrown
   * error and an empty result the same way (placeholder facts for the
   * batch), so the observable behavior matches; this is just more debuggable. */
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

  /** Simple text-based generation — ported from `generate`. Same retry loop as structured calls. */
  async generate(prompt: string): Promise<string> {
    const message = new HumanMessage({ content: prompt })
    const response = await this.callWithRetry(() => this.llm.invoke([message]))
    return messageContentToText(response.content)
  }

  /** Structured output from pre-built multimodal content parts — ported from `generate_parsed_with_content`. */
  async generateParsedWithContent<T extends Record<string, unknown>>(
    contentParts: ContentPart[],
    schema: InteropZodType<T>,
  ): Promise<T> {
    return this.generateStructured(new HumanMessage({ content: contentParts }), schema)
  }

  /** Plain text generation from pre-built multimodal content parts — ported from `generate_with_images`. */
  async generateWithContent(contentParts: ContentPart[]): Promise<string> {
    const message = new HumanMessage({ content: contentParts })
    const response = await this.callWithRetry(() => this.llm.invoke([message]))
    return messageContentToText(response.content)
  }

  /** Structured JSON from a plain text prompt — ported from `generate_parsed`. */
  async generateParsed<T extends Record<string, unknown>>(
    prompt: string,
    schema: InteropZodType<T>,
  ): Promise<T> {
    return this.generateStructured(new HumanMessage({ content: prompt }), schema)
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
  ): Promise<T> {
    // Providers that can't enforce a schema: describe it in the prompt and
    // parse the text back. This is the path every roleplay/creative finetune
    // takes. It also has to re-supply the shape, because JSON_OUTPUT was
    // deliberately stripped of field names and the example blob once Gemini
    // began enforcing the schema natively — that information now only exists
    // in the zod schema, so it is rendered from there rather than duplicated.
    if (this.schemaInPrompt) return this.generateSchemaInPrompt(message, schema)
    try {
      return await this.generateNativeStructured(message, schema)
    } catch (err) {
      // Only a shape-mechanism refusal earns the fallback; a rate limit or a
      // network error must keep surfacing as itself.
      if (!this.openRouter || !isSchemaUnsupported(err)) throw err
      console.warn(
        `[llm] Model refused response_format/json_schema — falling back to schema-in-prompt for this run.`,
      )
      this.schemaInPrompt = true
      return this.generateSchemaInPrompt(message, schema)
    }
  }

  private async generateNativeStructured<T extends Record<string, unknown>>(
    message: HumanMessage,
    schema: InteropZodType<T>,
  ): Promise<T> {
    // `includeRaw: true` changes failure behavior: instead of throwing, a
    // validation failure comes back as `parsed: null` (re-verified against
    // @langchain/core@1.2.9's structured_output.cjs, which still builds the
    // parser with a `{ parsed: () => null }` fallback — its .d.ts claims
    // `parsed` is never null here, but the runtime fallback path proves
    // otherwise, so this is deliberately not trusting that type).
    const structuredLlm = this.openRouter
      ? this.llm.withStructuredOutput(schema, { method: 'jsonSchema', includeRaw: true })
      : this.llm.withStructuredOutput(schema, { includeRaw: true })

    return this.callWithRetry(async () => {
      const result = (await structuredLlm.invoke([message])) as { raw: AIMessage; parsed: T | null }
      if (result.parsed !== null) return result.parsed

      const rawText = messageContentToText(result.raw.content) || JSON.stringify(result.raw.tool_calls ?? '')
      const repaired = await this.repairStructuredOutput(schema, rawText)
      if (repaired !== null) return repaired

      throw new Error('zod validation error: structured output did not match schema (repair attempt also failed)')
    })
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
      const parsed = extractJson(schema, messageContentToText(response.content))
      if (parsed !== null) return parsed

      const repaired = await this.repairStructuredOutput(schema, messageContentToText(response.content))
      if (repaired !== null) return repaired
      throw new Error('zod validation error: model did not return JSON matching the schema')
    })
  }

  /** One plain follow-up call asking the model to fix its own invalid output. See generateStructured. */
  private async repairStructuredOutput<T extends Record<string, unknown>>(
    schema: InteropZodType<T>,
    invalidRaw: string,
  ): Promise<T | null> {
    const prompt =
      'Your last response did not match the required JSON schema and was rejected.\n\n' +
      `Your last response:\n${invalidRaw}\n\n` +
      'Return ONLY corrected JSON in the same shape you were originally asked for — no explanation, no markdown fences.'
    try {
      const response = await this.llm.invoke([new HumanMessage({ content: prompt })])
      return extractJson(schema, messageContentToText(response.content))
    } catch {
      return null
    }
  }
}
