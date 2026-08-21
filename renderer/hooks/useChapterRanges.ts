import { useCallback, useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export function useChapterRanges(seriesSlug: string | undefined) {
  const [ranges, setRanges] = useState<RouterOutputs['chapterRanges']['list']>([])
  const [loading, setLoading] = useState(true)

  const refetch = useCallback(async () => {
    if (!seriesSlug) return
    setLoading(true)
    try {
      setRanges(await getTrpc().chapterRanges.list.query(seriesSlug))
    } finally {
      setLoading(false)
    }
  }, [seriesSlug])

  useEffect(() => {
    refetch()
  }, [refetch])

  return { ranges, loading, refetch }
}
