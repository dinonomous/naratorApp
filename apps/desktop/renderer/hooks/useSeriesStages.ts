import { getTrpc } from '@/lib/trpc'
import type { StageStatuses } from '@/lib/stages'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useActiveRuns } from './useActiveRuns'
import { useSeriesRunKey } from './useRunRefresh'
import { useQuery } from './useQuery'

type Chapter = RouterOutputs['chapters']['list'][number]

/**
 * Every chapter's latest status per stage, keyed by chapter id, with live runs
 * laid over it. The `jobs` log only learns a stage is running once it starts,
 * so the stored answer is re-read whenever this series' live runs move on.
 */
export function useSeriesStages(slug: string | undefined, chapters: Chapter[]) {
  const { runs } = useActiveRuns()
  const mine = runs.filter((r) => r.seriesSlug === slug)
  const runKey = useSeriesRunKey(slug)

  const { data, refetch } = useQuery<Record<number, StageStatuses>>(
    slug ? () => getTrpc().pipeline.stagesForSeries.query(slug) : null,
    [slug, runKey],
    {},
  )

  const byNumber = new Map(chapters.map((c) => [c.chapterNumber, c.id]))
  const stages: Record<number, StageStatuses> = { ...data }
  for (const run of mine) {
    const id = byNumber.get(run.chapterNumber)
    if (id !== undefined && run.stage) stages[id] = { ...stages[id], [run.stage]: 'running' }
  }
  return { stages, refetch }
}
