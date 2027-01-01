/**
 * When the chapter poller should check a series — pure and import-free so tools/checks/syncPlan.check.ts
 * runs under plain node (reader-app library-update model: fixed interval, per-series failure backoff,
 * deterministic jitter on successful checks so due times spread across ticks).
 */

export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
export const RETRY_BASE_MS = 15 * 60 * 1000
export const MAX_RETRY_DELAY_MS = 24 * 60 * 60 * 1000
// Strictly shorter than the first retry step (RETRY_BASE_MS): a failure's timestamp lands after the
// tick that started it, so an equal period would make the next tick miss the due time by seconds.
export const TICK_INTERVAL_MS = 5 * 60 * 1000
export const STARTUP_DELAY_MS = 15 * 1000

export interface SyncState {
  watched: boolean
  lastCheckedAtMs: number | null
  failCount: number
}

export const UNCHECKED: SyncState = { watched: true, lastCheckedAtMs: null, failCount: 0 }

/** 0–10 min, derived from the slug so it is stable across restarts. Applied to success intervals only. */
export function slugJitterMs(slug: string): number {
  let h = 0
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) | 0
  return Math.abs(h) % (10 * 60 * 1000)
}

/** Wait before the next check: the base interval after a success, doubling from RETRY_BASE after failures. */
export function nextDelayMs(failCount: number): number {
  if (failCount <= 0) return CHECK_INTERVAL_MS
  return Math.min(MAX_RETRY_DELAY_MS, RETRY_BASE_MS * 2 ** Math.min(failCount - 1, 10))
}

export function isDue(slug: string, state: SyncState, now: number): boolean {
  if (!state.watched) return false
  // A newly linked series is checked on the first sweep (spreading startup is not worth delaying it).
  if (state.lastCheckedAtMs == null) return true
  // Failures retry on the exact backoff step; jitter only spreads success intervals.
  const jitter = state.failCount <= 0 ? slugJitterMs(slug) : 0
  return now - state.lastCheckedAtMs >= nextDelayMs(state.failCount) + jitter
}

export function dueSlugs(slugs: string[], syncOf: (slug: string) => SyncState | undefined, now: number): string[] {
  return slugs.filter((slug) => isDue(slug, syncOf(slug) ?? UNCHECKED, now))
}
