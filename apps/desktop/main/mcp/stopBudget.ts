/**
 * Per-session Stop-hook block budget: a harness that keeps stopping with no progress (out of usage, a request it
 * cannot answer) may be blocked at most `max` times, then is allowed to stop so the run waits visibly for the user.
 * Kept pure so tools/checks/stopHook.check.ts pins it.
 */
export interface StopBudget {
  /** Records one Stop attempt for `session`; true = block it, false = let it stop. */
  allow(session: string): boolean
  /** Any accepted answer counts as progress and gives every session a fresh budget. */
  progress(): void
}

export function createStopBudget(max = 3): StopBudget {
  const counts = new Map<string, number>()
  return {
    allow(session) {
      const next = (counts.get(session) ?? 0) + 1
      if (counts.size >= 200 && !counts.has(session)) counts.delete(counts.keys().next().value!)
      counts.set(session, next)
      return next <= max
    },
    progress() {
      counts.clear()
    },
  }
}
