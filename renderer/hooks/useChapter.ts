import { useCallback, useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export function useChapter(seriesSlug: string | undefined, chapterNumber: number | undefined) {
  const [chapter, setChapter] = useState<RouterOutputs['chapters']['getByNumber'] | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)

  const refetch = useCallback(async () => {
    if (!seriesSlug || chapterNumber === undefined) return
    setLoading(true)
    setNotFound(false)
    try {
      setChapter(await getTrpc().chapters.getByNumber.query({ seriesSlug, chapterNumber }))
    } catch {
      setNotFound(true)
    } finally {
      setLoading(false)
    }
  }, [seriesSlug, chapterNumber])

  useEffect(() => {
    refetch()
  }, [refetch])

  return { chapter, loading, notFound, refetch }
}
