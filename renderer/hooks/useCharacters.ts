import { useCallback, useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export function useCharacters(seriesSlug: string | undefined) {
  const [characters, setCharacters] = useState<RouterOutputs['characters']['list']>([])
  const [loading, setLoading] = useState(true)

  const refetch = useCallback(async () => {
    if (!seriesSlug) return
    setLoading(true)
    try {
      setCharacters(await getTrpc().characters.list.query(seriesSlug))
    } finally {
      setLoading(false)
    }
  }, [seriesSlug])

  useEffect(() => {
    refetch()
  }, [refetch])

  return { characters, loading, refetch }
}
