import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from '@langchain/core/messages'
import { type InteropZodType } from '@langchain/core/utils/types'
import { toJsonSchema } from '@langchain/core/utils/json_schema'
import { describeSchemaViolation, extractJson } from './jsonExtract'
import { checkCancelled } from './retry'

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
  /** Rules for this call, sent as a system message ahead of the prompt (plan 33 P2). Omitted = today's single human message. */
  system?: string
}

/** What the structured-output paths need from the service: a model, its retry loop and its knobs. */
export interface StructuredContext {
  llm: Pick<BaseChatModel, 'invoke' | 'withStructuredOutput'>
  signal?: AbortSignal
  model: string
  /** The two OpenAI-shaped providers, which take the schema in `response_format`. */
  openAiCompatible: boolean
  /** Schema failures tolerated before giving up (a retry costs a whole batch, so this is small). */
  validationAttempts: number
  /** One call's transport-level retry loop (retry.ts). */
  retry: <T>(fn: () => Promise<T>) => Promise<T>
}

/**
 * True when a failure means "this model cannot enforce a schema", as opposed to
 * a transport or quota problem. Providers word this inconsistently, so match on
 * the mechanism names rather than on any one provider's phrasing.
 */
export function isSchemaUnsupported(err: unknown): boolean {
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
export function isSchemaIgnored(err: unknown): boolean {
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

/**
 * normalizes LangChain/Gemini
 * message content to plain text. Needed because gemini-3 models with
 * thinking enabled return `.content` as an array of blocks (some tagged
 * "thinking"/"thought") rather than a plain string.
 */
export function messageContentToText(content: unknown): string {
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

/** What the model is sent: the human content, behind a system message when there is one. */
export function chatMessages(content: HumanMessage['content'], system?: string): BaseMessage[] {
  const human = new HumanMessage({ content })
  return system ? [new SystemMessage(system), human] : [human]
}

/** Plain text generation: one call through the retry loop. */
export async function generateText(ctx: StructuredContext, content: HumanMessage['content'], system?: string): Promise<string> {
  const response = await ctx.retry(() => ctx.llm.invoke(chatMessages(content, system), { signal: ctx.signal }))
  return messageContentToText(response.content)
}

export async function generateNativeStructured<T extends Record<string, unknown>>(
  ctx: StructuredContext,
  messages: BaseMessage[],
  schema: InteropZodType<T>,
  options: StructuredOptions<T> = {},
): Promise<T> {
  // `includeRaw: true` changes failure behavior: instead of throwing, a
  // validation failure comes back as `parsed: null` (re-verified against
  // @langchain/core@1.2.9's structured_output.cjs, which still builds the
  // parser with a `{ parsed: () => null }` fallback — its.d.ts claims
  // `parsed` is never null here, but the runtime fallback path proves
  // otherwise, so this is deliberately not trusting that type).
  const structuredLlm = ctx.openAiCompatible
    ? ctx.llm.withStructuredOutput(schema, { method: 'jsonSchema', includeRaw: true })
    : ctx.llm.withStructuredOutput(schema, { includeRaw: true })

  // Two nested budgets, deliberately separate. `callWithRetry` covers ONE
  // attempt's transport failures (429s, timeouts) where re-sending genuinely
  // helps. This loop counts SCHEMA failures, which re-sending mostly does not
  // fix — and each retry costs a whole image batch, so its budget is smaller.
  let violation = 'structured output did not match the schema'
  for (let attempt = 1; attempt <= ctx.validationAttempts; attempt++) {
    const result = (await ctx.retry(() => structuredLlm.invoke(messages, { signal: ctx.signal }))) as {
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

    violation = result.parsed !== null || salvaged !== null ? EMPTY_RESULT_VIOLATION : describeSchemaViolation(schema, rawText)
    const repaired = await repairStructuredOutput(ctx, schema, rawText, violation)
    if (usable(repaired, options.accept)) return repaired

    // Without this the reply is discarded and the failure is undiagnosable:
    // "did not match schema" cannot tell you whether the model returned prose,
    // a truncated object, or nothing at all. The length is the tell — a near
    // -zero rawText next to a large `out=` in the usage log means the
    // completion went to reasoning tokens and content came back empty.
    console.warn(
      `[llm] structured output rejected (attempt ${attempt}/${ctx.validationAttempts}, ` + `rawText ${rawText.length} chars): ${violation}`,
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
export async function generateSchemaInPrompt<T extends Record<string, unknown>>(
  ctx: StructuredContext,
  messages: BaseMessage[],
  schema: InteropZodType<T>,
  options: StructuredOptions<T> = {},
): Promise<T> {
  const shape = JSON.stringify(toJsonSchema(schema))
  // The shape goes on the last (human) message; a system message ahead of it stays as it was.
  const message = messages[messages.length - 1]
  const text = typeof message.content === 'string' ? message.content : ''
  const instruction =
    `\n\n━━ OUTPUT SHAPE ━━\nReturn ONLY a JSON object matching this schema. ` +
    `No prose before or after it, no markdown fences.\n${shape}`

  return ctx.retry(async () => {
    const withShape =
      text.length > 0
        ? new HumanMessage({ content: text + instruction })
        : new HumanMessage({ content: [...(message.content as object[]), { type: 'text', text: instruction }] as never })
    const response = await ctx.llm.invoke([...messages.slice(0, -1), withShape], { signal: ctx.signal })
    const rawText = messageContentToText(response.content)
    const parsed = extractJson(schema, rawText)
    if (usable(parsed, options.accept)) return parsed

    // Same distinction as the native path: a well-formed but empty answer is
    // a content failure, not a shape one, and must not be reported as a shape
    // one or the repair call is sent to fix the wrong thing.
    const violation = parsed !== null ? EMPTY_RESULT_VIOLATION : describeSchemaViolation(schema, rawText)
    const repaired = await repairStructuredOutput(ctx, schema, rawText, violation)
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
async function repairStructuredOutput<T extends Record<string, unknown>>(
  ctx: StructuredContext,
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
    const response = await ctx.llm.invoke([new HumanMessage({ content: prompt })], { signal: ctx.signal })
    return extractJson(schema, messageContentToText(response.content))
  } catch (err) {
    checkCancelled(ctx.signal)
    console.warn(`[llm] ${ctx.model} schema-repair call failed: ${err instanceof Error ? err.message : err}`)
    return null
  }
}
