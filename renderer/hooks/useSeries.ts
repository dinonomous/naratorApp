import { useCallback, useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export function useSeriesList() {
  const [series, setSeries] = useState<RouterOutputs['series']['list']>([])
  const [loading, setLoading] = useState(true)

  const refetch = useCallback(async () => {
    setLoading(true)
    try {
      setSeries(await getTrpc().series.list.query())
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    refetch()
  }, [refetch])

  return { series, loading, refetch }
}

export function useSeries(slug: string | undefined) {
  const [series, setSeries] = useState<RouterOutputs['series']['get'] | null>(null)
  const [loading, setLoading] = useState(true)

  const refetch = useCallback(async () => {
    if (!slug) return
    setLoading(true)
    try {
      setSeries(await getTrpc().series.get.query(slug))
    } finally {
      setLoading(false)
    }
  }, [slug])

  useEffect(() => {
    refetch()
  }, [refetch])

  return { series, loading, refetch }
}
