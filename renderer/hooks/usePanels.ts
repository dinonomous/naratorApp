import { useCallback, useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export function usePanels(chapterId: number | undefined) {
  const [panels, setPanels] = useState<RouterOutputs['panels']['listForChapter']>([])
  const [loading, setLoading] = useState(true)

  // No setLoading(true) here: a refetch must not swap the list for a spinner —
  // that unmounts the panel grid and the scroll position goes with it.
  const refetch = useCallback(async () => {
    if (chapterId === undefined) return
    try {
      setPanels(await getTrpc().panels.listForChapter.query({ chapterId }))
    } finally {
      setLoading(false)
    }
  }, [chapterId])

  useEffect(() => {
    setLoading(true)
    refetch()
  }, [refetch])

  return { panels, loading, refetch }
}
