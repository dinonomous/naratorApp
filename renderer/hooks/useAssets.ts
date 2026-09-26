import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'
import { useQuery } from './useQuery'

type Library = RouterOutputs['files']['library']
export type LibraryAsset = Library['items'][number]

export interface AssetQuery {
  kind?: 'image' | 'audio' | 'video' | 'file'
  origin?: 'import' | 'generated'
  search?: string
  unusedOnly?: boolean
  limit?: number
  offset?: number
}

const EMPTY: Library = {
  items: [],
  total: 0,
  offset: 0,
  limit: 50,
  totals: { count: 0, bytes: 0, unused: 0, imported: 0 },
}

/**
 * A page of the asset library. Filtering and paging happen in main — the list
 * is big enough (hundreds of files, gigabytes) that fetching it whole to slice
 * it here would rebuild every row on every keystroke.
 */
export function useAssets(query: AssetQuery = {}) {
  // Serialized so the query re-runs by value: callers pass an object literal.
  const key = JSON.stringify(query)
  const { data: page, loading, refetch } = useQuery<Library>(
    () => getTrpc().files.library.query(JSON.parse(key) as AssetQuery),
    [key],
    EMPTY,
  )

  return { ...page, loading, refetch }
}
