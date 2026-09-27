import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from './useQuery'

export function useCharacters(seriesSlug: string | undefined) {
  const { data: characters, loading, refetch } = useQuery<RouterOutputs['characters']['list']>(
    seriesSlug ? () => getTrpc().characters.list.query(seriesSlug) : null,
    [seriesSlug],
    [],
  )
  return { characters, loading, refetch }
}
