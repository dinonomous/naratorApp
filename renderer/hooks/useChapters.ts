import { useCallback, useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export function useChapters(seriesSlug: string | undefined) {
  const [chapters, setChapters] = useState<RouterOutputs['chapters']['list']>([])
  const [loading, setLoading] = useState(true)

  const refetch = useCallback(async () => {
    if (!seriesSlug) return
    setLoading(true)
    try {
      setChapters(await getTrpc().chapters.list.query(seriesSlug))
    } finally {
      setLoading(false)
    }
  }, [seriesSlug])

  useEffect(() => {
    refetch()
  }, [refetch])

  return { chapters, loading, refetch }
}
