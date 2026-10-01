/**
 * What "thinking: off" has to send to OpenRouter. Import-free so tools/checks can
 * pin it.
 *
 * Sending nothing is NOT off: a reasoning model then thinks at its default level
 * and bills those tokens as output (Gemini 3.8 Flash, one vision batch: 1,542 of
 * 2,562 output tokens). Measured per model on OpenRouter:
 *   - `effort: none`    truly off on Kimi, Qwen, DeepSeek, Luna, Haiku, but a 400
 *                       ("Reasoning is mandatory") on Gemini 3.x and GLM 5.3.
 *   - `effort: minimal` accepted by those, and the floor on the mandatory ones,
 *                       BUT on Claude it turns thinking ON, so it can't be the default.
 *   - omitted           the only thing a model without a `reasoning` parameter takes:
 *                       with `require_parameters` it is a 404 "No endpoints found".
 * Hence a ladder walked at most twice per model: none -> minimal -> omitted.
 */
export type OffStep = 'none' | 'minimal' | 'omitted'

export type Reasoning = { effort: string } | undefined

export function reasoningForStep(step: OffStep): Reasoning {
  return step === 'omitted' ? undefined : { effort: step }
}

/** Steps a model has already refused this run, so later instances start where the last one landed. */
const learned = new Map<string, OffStep>()

export function offStepFor(model: string): OffStep {
  return learned.get(model) ?? 'none'
}

export function learnOffStep(model: string, step: OffStep): void {
  learned.set(model, step)
}

export function isReasoningMandatory(err: unknown): boolean {
  return /reasoning is mandatory/i.test(err instanceof Error ? err.message : String(err))
}

function isNoEndpoints(err: unknown): boolean {
  return /no endpoints found that can handle the requested parameters/i.test(err instanceof Error ? err.message : String(err))
}

/** The next step down after `err`, or null when the error is not about reasoning (or nothing is left). */
export function nextOffStep(step: OffStep, err: unknown): OffStep | null {
  if (step === 'omitted') return null
  if (step === 'none' && isReasoningMandatory(err)) return 'minimal'
  if (isNoEndpoints(err)) return 'omitted'
  return null
}

interface HasKwargs {
  modelKwargs?: Record<string, unknown>
}

/**
 * Rewrites `reasoning` on a ChatOpenAI IN PLACE, on both the outer model and the
 * internal `completions` copy. Same trap as LLMService.pinRouting: the request body
 * is built from the completions copy, which shares the outer `modelKwargs` object
 * by reference, so rebinding either one would silently keep the old value.
 */
export function setReasoning(llm: HasKwargs & { completions?: HasKwargs }, reasoning: Reasoning): void {
  for (const target of [llm, llm.completions]) {
    if (!target) continue
    const kwargs = (target.modelKwargs ??= {})
    if (reasoning) kwargs.reasoning = reasoning
    else delete kwargs.reasoning
  }
}
