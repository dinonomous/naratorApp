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
  latencyMs: number
  error?: string
}

function record(event: LlmUsageEvent): void {
  const { label, model, ok, inputTokens, outputTokens, totalTokens, latencyMs, error } = event
  const status = ok ? 'ok' : `FAILED: ${error}`
  log.info(
    `[llm-usage] ${label} model=${model} in=${inputTokens} out=${outputTokens} total=${totalTokens} ${latencyMs}ms ${status}`,
  )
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
