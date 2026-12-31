/**
 * Provider-reported cost in USD, read from the raw response `usage` object.
 * OpenRouter reports the billed charge in top-level `cost`; OpenCode Go reports
 * a Go call's plan consumption in `opencode.allowance` (its top-level `cost` is
 * 0 inside the plan) and an over-limit/balance charge in `cost`.
 */
export function reportedCost(provider: string, usage: unknown): number | undefined {
  if (!usage || typeof usage !== 'object') return undefined
  const u = usage as { cost?: unknown; opencode?: { allowance?: unknown } }
  if (provider === 'opencode') {
    const parts = [u.opencode?.allowance, u.cost].filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
    return parts.length ? parts.reduce((a, b) => a + b, 0) : undefined
  }
  return typeof u.cost === 'number' && Number.isFinite(u.cost) ? u.cost : undefined
}
