import { useCallback, useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export function usePanels(chapterId: number | undefined) {
  const [panels, setPanels] = useState<RouterOutputs['panels']['listForChapter']>([])
  const [loading, setLoading] = useState(true)

  const refetch = useCallback(async () => {
    if (chapterId === undefined) return
    setLoading(true)
    try {
      setPanels(await getTrpc().panels.listForChapter.query({ chapterId }))
    } finally {
      setLoading(false)
    }
  }, [chapterId])

  useEffect(() => {
    refetch()
  }, [refetch])

  return { panels, loading, refetch }
}
