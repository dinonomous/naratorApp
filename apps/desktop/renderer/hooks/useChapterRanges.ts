import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from './useQuery'

export function useChapterRanges(seriesSlug: string | undefined) {
  const {
    data: ranges,
    loading,
    refetch,
  } = useQuery<RouterOutputs['chapterRanges']['list']>(
    seriesSlug ? () => getTrpc().chapterRanges.list.query(seriesSlug) : null,
    [seriesSlug],
    [],
  )
  return { ranges, loading, refetch }
}
