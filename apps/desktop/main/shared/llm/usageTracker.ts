import { BaseCallbackHandler } from '@langchain/core/callbacks/base'
import type { LLMResult } from '@langchain/core/outputs'
import type { AIMessage } from '@langchain/core/messages'
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import log from '~/core/logger'
import { config } from '~/core/config'
import { insertLlmCall } from '../db/repository/llmCalls'
import { contentText, traceFile, traceLine, traceMessages } from './callTrace'
import { reportedCost } from './reportedCost'

/**
 * Attached once per `ChatGoogleGenerativeAI` instance (see LLMService), not
 * per call site. LangChain's callback manager propagates through every
 * invocation path that model takes — plain `.invoke()`, and
 * `.withStructuredOutput()` (which binds tools onto the same instance rather
 * than constructing a new one, verified against the installed
 * @langchain/core@1.2.3 / @langchain/google-genai@2.2.0 source) — so every
 * current and future `llm.generate*()` call is counted with zero code at the
 * call site. Chat models fire `handleChatModelStart` (not `handleLLMStart`)
 * but share the same `handleLLMEnd`/`handleLLMError` as plain LLMs.
 *
 * `recordUsage()` is the one sink: it logs and writes the `llm_calls` ledger
 * the Usage page reads. A LangChain model gets this handler and is covered; a
 * call LangChain can't make (openrouterImage's raw fetch) calls `recordUsage()`
 * itself. That is the whole contract for a new provider.
 *
 * Which chapter a call belongs to is never passed by a call site: whoever
 * starts the work wraps it in `withUsageScope()` once (pipeline/run.ts for
 * every stage, the tRPC handlers for one-off calls).
 */
export interface UsageScope {
  seriesSlug?: string
  chapterNumber?: number
  stage?: string
}

const scopeStore = new AsyncLocalStorage<UsageScope>()

export function withUsageScope<T>(scope: UsageScope, fn: () => T): T {
  return scopeStore.run(scope, fn)
}

export function currentUsageScope(): UsageScope | undefined {
  return scopeStore.getStore()
}

export interface LlmUsageEvent {
  label: string
  /** The Settings provider (`openrouter`, `gemini`, `sarvam`, `opencode`). */
  provider: string
  model: string
  ok: boolean
  inputTokens: number
  outputTokens: number
  totalTokens: number
  /**
   * Input tokens served from the provider's context cache rather than billed
   * at full rate. Worth its own field because ~94% of a narration prompt is a
   * byte-identical prefix of the previous batch's (the personality block, the
   * shared rules and the output contract never change within a chapter) — so
   * this number, not the raw `in=`, is what says whether that repetition is
   * actually costing anything. `cached=0` on every line across a chapter means
   * implicit caching is NOT engaging and the prefix is being paid for ~N times
   * per chapter; a large `cached=` means the prompt's length is mostly free
   * and trimming instruction text is the wrong lever.
   */
  cachedTokens: number
  /**
   * Which OpenRouter host actually served the call. One model id fans across
   * many independent hosts that do NOT behave alike — minimax-m3 on one of
   * them returns empty content after spending the whole budget on reasoning,
   * while the same request on its sibling succeeds. Without this field the log
   * shows two identical-looking lines with opposite outcomes and the only fix
   * (naming the bad host in OPENROUTER_DENY_PROVIDERS) is unreachable.
   * Absent for Gemini, which has no such fan-out.
   */
  servedBy?: string
  /** Provider-reported USD: OpenRouter billed cost, OpenCode Go allowance consumed (+ balance charge). Never estimated. */
  costUsd?: number
  latencyMs: number
  error?: string
  /** Defaults to the scope the call is running in. */
  scope?: UsageScope
  /** What was sent and what came back — written only when NARATOR_TRACE_LLM is on (callTrace.ts). */
  trace?: { prompt: { role: string; content: string }[]; response: string; toolCalls?: unknown }
}

export function recordUsage(event: LlmUsageEvent): void {
  const { label, model, ok, inputTokens, outputTokens, totalTokens, cachedTokens, servedBy, latencyMs, error } = event
  const status = ok ? 'ok' : `FAILED: ${error}`
  const via = servedBy ? ` via=${servedBy}` : ''
  log.info(
    `[llm-usage] ${label} model=${model}${via} in=${inputTokens} cached=${cachedTokens} out=${outputTokens} total=${totalTokens} ${latencyMs}ms ${status}`,
  )
  const scope = event.scope ?? scopeStore.getStore() ?? {}
  let llmCallId: number | null = null
  try {
    llmCallId = insertLlmCall({
      label,
      provider: event.provider,
      model,
      servedBy: servedBy ?? null,
      seriesSlug: scope.seriesSlug ?? null,
      chapterNumber: scope.chapterNumber ?? null,
      stage: scope.stage ?? null,
      inputTokens,
      outputTokens,
      cachedTokens,
      totalTokens,
      costUsd: event.costUsd ?? null,
      latencyMs,
      ok,
      error: error ?? null,
    })
  } catch (err) {
    // Bookkeeping must never fail the generation it describes.
    log.warn(`[llm-usage] could not record call: ${err}`)
  }
  if (config.traceLlmCalls && event.trace) writeTrace(event, scope, llmCallId)
}

function writeTrace(event: LlmUsageEvent, scope: UsageScope, llmCallId: number | null): void {
  try {
    const file = path.join(app.getPath('userData'), 'traces', traceFile(scope))
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(
      file,
      traceLine({
        llmCallId,
        at: new Date().toISOString(),
        stage: scope.stage ?? null,
        label: event.label,
        model: event.model,
        servedBy: event.servedBy ?? null,
        ok: event.ok,
        error: event.error ?? null,
        prompt: event.trace!.prompt,
        response: event.trace!.response,
        ...(event.trace!.toolCalls ? { toolCalls: event.trace!.toolCalls } : {}),
      }),
    )
  } catch (err) {
    log.warn(`[llm-usage] could not write trace: ${err}`)
  }
}

/**
 * OpenRouter names the serving host in the response body. LangChain drops
 * unrecognised top-level fields into `response_metadata`, so read it from
 * there rather than adding a second HTTP client to ask.
 */
function servingProvider(message: AIMessage | undefined): string | undefined {
  const meta = message?.response_metadata as Record<string, unknown> | undefined
  const provider = meta?.provider
  return typeof provider === 'string' && provider ? provider : undefined
}

/**
 * @langchain/openai copies the raw `usage` object into `response_metadata.usage`
 * whole, so OpenRouter's `cost` and OpenCode's `opencode.allowance` both survive.
 */
function billedCost(provider: string, message: AIMessage | undefined): number | undefined {
  const usage = (message?.response_metadata as { usage?: unknown } | undefined)?.usage
  return reportedCost(provider, usage)
}

export class TokenUsageCallbackHandler extends BaseCallbackHandler {
  name = 'TokenUsageCallbackHandler'
  private startedAt = new Map<string, number>()
  /** The messages each run was sent, held only while tracing is on (NARATOR_TRACE_LLM). */
  private prompts = new Map<string, ReturnType<typeof traceMessages>>()
  /**
   * Captured here, not per call: LangChain may run handlers from a background
   * queue that has lost the caller's async context. LLMService is constructed
   * inside the work it serves, so this is the scope every call belongs to.
   */
  private scope = scopeStore.getStore()

  constructor(
    private label: string,
    private provider: string,
    private model: string,
  ) {
    super()
  }

  handleLLMStart(_llm: unknown, prompts: string[], runId: string): void {
    this.startedAt.set(runId, Date.now())
    if (config.traceLlmCalls)
      this.prompts.set(
        runId,
        prompts.map((content) => ({ role: 'prompt', content })),
      )
  }

  handleChatModelStart(_llm: unknown, messages: unknown, runId: string): void {
    this.startedAt.set(runId, Date.now())
    if (config.traceLlmCalls) this.prompts.set(runId, traceMessages(messages))
  }

  handleLLMEnd(output: LLMResult, runId: string): void {
    // Declared type is the LLM-generic `Generation`; chat models populate it
    // with `ChatGeneration`, which adds `.message` — confirmed at runtime via
    // ChatGoogleGenerativeAI's `_generate()` (google-genai/dist/chat_models.cjs).
    const generation = output.generations[0]?.[0] as { message?: AIMessage } | undefined
    const usage = generation?.message?.usage_metadata
    recordUsage({
      label: this.label,
      provider: this.provider,
      model: this.model,
      ok: true,
      inputTokens: usage?.input_tokens ?? 0,
      outputTokens: usage?.output_tokens ?? 0,
      totalTokens: usage?.total_tokens ?? 0,
      // LangChain normalizes the provider's cache accounting into
      // input_token_details.cache_read; absent entirely when nothing was
      // cached, which reads the same as 0 here.
      cachedTokens: usage?.input_token_details?.cache_read ?? 0,
      servedBy: servingProvider(generation?.message),
      costUsd: billedCost(this.provider, generation?.message),
      latencyMs: this.takeLatency(runId),
      scope: this.scope,
      trace: this.takeTrace(runId, contentText(generation?.message?.content), generation?.message?.tool_calls),
    })
  }

  handleLLMError(err: Error, runId: string): void {
    recordUsage({
      label: this.label,
      provider: this.provider,
      model: this.model,
      ok: false,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      latencyMs: this.takeLatency(runId),
      error: err instanceof Error ? err.message : String(err),
      scope: this.scope,
      trace: this.takeTrace(runId, ''),
    })
  }

  private takeTrace(runId: string, response: string, toolCalls?: unknown[]): LlmUsageEvent['trace'] {
    const prompt = this.prompts.get(runId)
    this.prompts.delete(runId)
    if (!prompt) return undefined
    return { prompt, response, toolCalls: toolCalls?.length ? toolCalls : undefined }
  }

  private takeLatency(runId: string): number {
    const startedAt = this.startedAt.get(runId)
    this.startedAt.delete(runId)
    return startedAt ? Date.now() - startedAt : 0
  }
}
