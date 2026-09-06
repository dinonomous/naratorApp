import { useCallback, useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export function useCharacters(seriesSlug: string | undefined) {
  const [characters, setCharacters] = useState<RouterOutputs['characters']['list']>([])
  const [loading, setLoading] = useState(true)

  // See usePanels: refetch must not re-enter the loading state.
  const refetch = useCallback(async () => {
    if (!seriesSlug) return
    try {
      setCharacters(await getTrpc().characters.list.query(seriesSlug))
    } finally {
      setLoading(false)
    }
  }, [seriesSlug])

  useEffect(() => {
    setLoading(true)
    refetch()
  }, [refetch])

  return { characters, loading, refetch }
}
