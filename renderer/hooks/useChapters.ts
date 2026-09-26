import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from './useQuery'

export function useChapters(seriesSlug: string | undefined) {
  const { data: chapters, loading, refetch } = useQuery<RouterOutputs['chapters']['list']>(
    seriesSlug ? () => getTrpc().chapters.list.query(seriesSlug) : null,
    [seriesSlug],
    [],
  )
  return { chapters, loading, refetch }
}
