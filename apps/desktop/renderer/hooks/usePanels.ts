import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from './useQuery'

export function usePanels(chapterId: number | undefined) {
  const {
    data: panels,
    loading,
    refetch,
  } = useQuery<RouterOutputs['panels']['listForChapter']>(
    chapterId !== undefined ? () => getTrpc().panels.listForChapter.query({ chapterId }) : null,
    [chapterId],
    [],
  )
  return { panels, loading, refetch }
}
