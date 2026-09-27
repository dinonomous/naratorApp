import { BaseCallbackHandler } from '@langchain/core/callbacks/base'
import type { LLMResult } from '@langchain/core/outputs'
import type { AIMessage } from '@langchain/core/messages'
import log from '~/core/logger'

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
 * `record()` just logs today ("no DB storing yet" — see chat). It's the one
 * seam a future persistence/billing/dashboard layer replaces or extends;
 * nothing else in this file, or any call site, should need to change when
 * that happens.
 */
export interface LlmUsageEvent {
  label: string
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
  provider?: string
  latencyMs: number
  error?: string
}

function record(event: LlmUsageEvent): void {
  const { label, model, ok, inputTokens, outputTokens, totalTokens, cachedTokens, provider, latencyMs, error } = event
  const status = ok ? 'ok' : `FAILED: ${error}`
  const via = provider ? ` via=${provider}` : ''
  log.info(
    `[llm-usage] ${label} model=${model}${via} in=${inputTokens} cached=${cachedTokens} out=${outputTokens} total=${totalTokens} ${latencyMs}ms ${status}`,
  )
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

export class TokenUsageCallbackHandler extends BaseCallbackHandler {
  name = 'TokenUsageCallbackHandler'
  private startedAt = new Map<string, number>()

  constructor(
    private label: string,
    private model: string,
  ) {
    super()
  }

  handleLLMStart(_llm: unknown, _prompts: string[], runId: string): void {
    this.startedAt.set(runId, Date.now())
  }

  handleChatModelStart(_llm: unknown, _messages: unknown, runId: string): void {
    this.startedAt.set(runId, Date.now())
  }

  handleLLMEnd(output: LLMResult, runId: string): void {
    // Declared type is the LLM-generic `Generation`; chat models populate it
    // with `ChatGeneration`, which adds `.message` — confirmed at runtime via
    // ChatGoogleGenerativeAI's `_generate()` (google-genai/dist/chat_models.cjs).
    const generation = output.generations[0]?.[0] as { message?: AIMessage } | undefined
    const usage = generation?.message?.usage_metadata
    record({
      label: this.label,
      model: this.model,
      ok: true,
      inputTokens: usage?.input_tokens ?? 0,
      outputTokens: usage?.output_tokens ?? 0,
      totalTokens: usage?.total_tokens ?? 0,
      // LangChain normalizes the provider's cache accounting into
      // input_token_details.cache_read; absent entirely when nothing was
      // cached, which reads the same as 0 here.
      cachedTokens: usage?.input_token_details?.cache_read ?? 0,
      provider: servingProvider(generation?.message),
      latencyMs: this.takeLatency(runId),
    })
  }

  handleLLMError(err: Error, runId: string): void {
    record({
      label: this.label,
      model: this.model,
      ok: false,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      latencyMs: this.takeLatency(runId),
      error: err instanceof Error ? err.message : String(err),
    })
  }

  private takeLatency(runId: string): number {
    const startedAt = this.startedAt.get(runId)
    this.startedAt.delete(runId)
    return startedAt ? Date.now() - startedAt : 0
  }
}
