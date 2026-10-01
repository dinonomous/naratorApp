import { interruptibleSleep } from '../cancel'
import type { Cooldown } from './cooldown'
import { nextOffStep, type OffStep } from './reasoning'

export function checkCancelled(signal?: AbortSignal): void {
  signal?.throwIfAborted()
}

/** Parses an optional "retry in Xs" hint from provider error text; else a default wait. */
export function rateLimitSleepSeconds(errMessage: string, fallback = 15): number {
  const match = errMessage.toLowerCase().match(/retry in ([\d.]+)/)
  return match ? Number(match[1]) + 1 : fallback
}

/** What the retry loop needs from its owner, so it can run (and be checked) without a model. */
export interface RetryContext {
  signal?: AbortSignal
  rateLimit: Cooldown
  budgets: { failures: number; rateLimits: number }
  /** The rung of the "thinking off" ladder the NEXT request is sent with; null when not applicable. */
  offStep: () => OffStep | null
  /** The model refused `from`; the owner steps down to `to` (once per refusal wave, see below). */
  onStepDown: (from: OffStep, to: OffStep) => void
  /** Defaults to an abortable timer; a check passes an instant one. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

/**
 * Throws once retries are exhausted; callers turn that into placeholder facts.
 *
 * Two budgets: `pipelineMaxRetries` for transport failures and
 * `rateLimitRetries` for 429s. A 429 trips the instance-wide cooldown instead
 * of sleeping locally, so every concurrent call on this instance waits out
 * the same window, and the jitter spreads their wake-ups.
 */
export async function callWithRetry<T>(ctx: RetryContext, fn: () => Promise<T>): Promise<T> {
  const sleep = ctx.sleep ?? interruptibleSleep
  const { signal } = ctx
  let failures = 0
  let rateLimits = 0
  for (;;) {
    checkCancelled(signal)
    const wait = ctx.rateLimit.waitMs(Date.now())
    if (wait > 0) await sleep(wait + Math.random() * 1000, signal)
    const stepAtSend = ctx.offStep()
    try {
      const result = await fn()
      // The providers' stream path ends quietly on abort, so a partial result can come back instead of a throw.
      checkCancelled(signal)
      return result
    } catch (err) {
      // Stop aborts the in-flight request; its AbortError must not read as a failure to retry.
      checkCancelled(signal)
      // The model refused the "off" this request was sent with: retry one rung
      // down, without spending a budget. Judged against `stepAtSend`, not the
      // current step — with several calls in flight (vision runs 4 batches at
      // once) the others' refusals arrive after the first has already stepped
      // down, and those must retry too rather than count as failures. It cannot
      // loop: the ladder has two steps and 4xx refusals are not billed.
      const stepDown = stepAtSend ? nextOffStep(stepAtSend, err) : null
      if (stepDown) {
        ctx.onStepDown(stepAtSend!, stepDown)
        continue
      }
      const message = err instanceof Error ? err.message : String(err)
      if (message.includes('429') || message.includes('RESOURCE_EXHAUSTED')) {
        if (++rateLimits > ctx.budgets.rateLimits) throw err
        ctx.rateLimit.trip(Date.now(), rateLimitSleepSeconds(message) * 1000)
        continue
      }
      if (++failures >= ctx.budgets.failures) throw err
      await sleep(/zod|validation/i.test(message) ? 1000 : 2000, signal)
    }
  }
}
