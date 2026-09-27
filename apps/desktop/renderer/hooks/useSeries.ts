import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from './useQuery'

export function useSeriesList() {
  const { data: series, loading, refetch } = useQuery<RouterOutputs['series']['list']>(
    () => getTrpc().series.list.query(),
    [],
    [],
  )
  return { series, loading, refetch }
}

export function useSeries(slug: string | undefined) {
  const { data: series, loading, refetch } = useQuery<RouterOutputs['series']['get'] | null>(
    slug ? () => getTrpc().series.get.query(slug) : null,
    [slug],
    null,
  )
  return { series, loading, refetch }
}
