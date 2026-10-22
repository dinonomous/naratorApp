/** Pure cache eviction policy. Files are evicted only after their 30-day idle
 * window or when the total exceeds the hard budget, oldest access first. */
export interface CacheCandidate {
  relPath: string
  size: number
  lastAccessedAtMs: number
}

export function selectCacheEvictions(entries: readonly CacheCandidate[], nowMs: number, maxBytes: number, maxIdleMs: number): string[] {
  const oldest = [...entries].sort((a, b) => a.lastAccessedAtMs - b.lastAccessedAtMs)
  const expired = new Set(oldest.filter((entry) => nowMs - entry.lastAccessedAtMs >= maxIdleMs).map((entry) => entry.relPath))
  let remaining = oldest.filter((entry) => !expired.has(entry.relPath)).reduce((sum, entry) => sum + entry.size, 0)
  for (const entry of oldest) {
    if (expired.has(entry.relPath)) continue
    if (remaining <= maxBytes) break
    expired.add(entry.relPath)
    remaining -= entry.size
  }
  return [...expired]
}
