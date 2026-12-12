/**
 * Series job policy, J4 (plan 37): what happens to a request nobody answers. Pure and import-free:
 * tools/checks/fallbackPolicy.check.ts runs it. Only the decision lives here; fallbackMonitor.ts acts on it.
 */

export const MODEL_FALLBACKS = ['wait', 'notify', 'api'] as const
export type ModelFallback = (typeof MODEL_FALLBACKS)[number]
export const DEFAULT_FALLBACK_MINUTES = 15

export interface FallbackPolicy {
  modelFallback: ModelFallback
  fallbackMinutes: number
}

/** The job's stored policy JSON, with defaults. Anything unrecognised is the safe `wait`. */
export function parseFallbackPolicy(raw: Record<string, unknown> | null | undefined): FallbackPolicy {
  const mode = MODEL_FALLBACKS.find((m) => m === raw?.modelFallback) ?? 'wait'
  const minutes = Number(raw?.fallbackMinutes)
  return { modelFallback: mode, fallbackMinutes: Number.isFinite(minutes) && minutes >= 1 ? minutes : DEFAULT_FALLBACK_MINUTES }
}

export interface WaitingRequest {
  id: string
  /** How long it has waited, ms. */
  waitedMs: number
  /** The policy of the job-started run it belongs to; null = not a job's request (never touched). */
  policy: FallbackPolicy | null
}

/**
 * `notify`: a request that waited past the limit, once. `api`: a request that waited past the limit while the
 * WHOLE server was silent that long (no caller took or answered anything), so an agent that is busy on one batch,
 * or another worker that keeps calling, is never pre-empted.
 */
export function fallbackDecisions(
  lastActivityMsAgo: number,
  waiting: WaitingRequest[],
  alreadyNotified: ReadonlySet<string>,
): { notify: string[]; answer: string[] } {
  const notify: string[] = []
  const answer: string[] = []
  for (const { id, waitedMs, policy } of waiting) {
    if (!policy) continue
    const limit = policy.fallbackMinutes * 60_000
    if (policy.modelFallback === 'notify' && waitedMs > limit && !alreadyNotified.has(id)) notify.push(id)
    if (policy.modelFallback === 'api' && waitedMs > limit && lastActivityMsAgo > limit) answer.push(id)
  }
  return { notify, answer }
}
