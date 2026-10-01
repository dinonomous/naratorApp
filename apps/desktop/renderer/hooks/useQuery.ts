import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react'
import { reportError } from '@/lib/report'

/**
 * One tRPC read, kept current — the part every resource hook here shares.
 *
 * - `fetch` is null while the key it needs (a slug, a chapter id) isn't known
 *   yet; `loading` stays true until the first answer for the current key, so a
 *   page doesn't flash its empty state before the query param arrives.
 * - A refetch does NOT re-enter `loading`: that would swap a list for a spinner
 *   and unmount it, taking the scroll position with it.
 * - Only the newest request may write. Switching series while the old list is
 *   still in flight must not let the old answer land last.
 * - A failure lands in `error`, is logged and toasted (lib/report.ts), never an
 *   unhandled rejection; `refetch()` always resolves.
 *
 * `deps` decides when to re-read, like an effect's dependency list.
 */
export function useQuery<T>(fetch: (() => Promise<T>) | null, deps: DependencyList, initial: T) {
  const [data, setData] = useState<T>(initial)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)

  const fetchRef = useRef(fetch)
  fetchRef.current = fetch
  const latest = useRef(0)

  const refetch = useCallback(async () => {
    const id = ++latest.current
    const run = fetchRef.current
    if (!run) return
    try {
      const result = await run()
      if (id !== latest.current) return
      setData(result)
      setError(null)
    } catch (err) {
      if (id !== latest.current) return
      reportError('Could not load data', err)
      setError(err)
    } finally {
      if (id === latest.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    setLoading(true)
    void refetch()
    // `deps` is the caller's key list, forwarded on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  return { data, setData, loading, error, refetch }
}
