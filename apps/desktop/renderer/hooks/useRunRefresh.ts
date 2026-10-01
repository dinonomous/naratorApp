import { useEffect, useRef } from 'react'
import { useActiveRuns } from './useActiveRuns'

/**
 * One string that changes whenever this series' pipeline runs move on — a
 * stage starting, a stage changing, a run finishing (which empties it).
 * `useSeriesStages` reads it as a query key; `useRunRefresh` as a trigger.
 */
export function useSeriesRunKey(slug: string | undefined): string {
  const { runs } = useActiveRuns()
  return runs
    .filter((r) => r.seriesSlug === slug)
    .map((r) => `${r.chapterNumber}:${r.stage}`)
    .join(',')
}

/**
 * Re-reads a page's own queries whenever this series' runs move on.
 *
 * A run lives in the main process and writes rows from whatever page started
 * it, so a chapter list, a cast list or a video list left open elsewhere goes
 * stale the moment a stage finishes. This is a `refetch()`, deliberately not a
 * dependency change: `useQuery` re-enters `loading` when its deps change,
 * which would swap the list for a skeleton on every stage tick.
 *
 * The first key is skipped — the page has just read on mount.
 */
export function useRunRefresh(slug: string | undefined, ...refetch: (() => unknown)[]) {
  const key = useSeriesRunKey(slug)
  const all = useRef(refetch)
  all.current = refetch
  const seen = useRef<string | null>(null)

  useEffect(() => {
    if (seen.current === null) {
      seen.current = key
      return
    }
    if (seen.current === key) return
    seen.current = key
    for (const run of all.current) run()
  }, [key])
}
