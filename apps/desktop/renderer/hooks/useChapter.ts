import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from './useQuery'

export function useChapter(seriesSlug: string | undefined, chapterNumber: number | undefined) {
  const {
    data: chapter,
    loading,
    error,
    refetch,
  } = useQuery<RouterOutputs['chapters']['getByNumber'] | null>(
    seriesSlug && chapterNumber !== undefined ? () => getTrpc().chapters.getByNumber.query({ seriesSlug, chapterNumber }) : null,
    [seriesSlug, chapterNumber],
    null,
  )
  return { chapter, loading, notFound: error !== null, refetch }
}
