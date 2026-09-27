import { useCallback, useState } from 'react'

/**
 * Which of several same-kind actions are in flight. A single `busyId` state
 * breaks as soon as a second one starts: the first row's spinner stops, and
 * whichever finishes first clears them all.
 */
export function usePending<K>() {
  const [pending, setPending] = useState<ReadonlySet<K>>(() => new Set())

  const track = useCallback(async <T,>(key: K, work: () => Promise<T>): Promise<T> => {
    setPending((prev) => new Set(prev).add(key))
    try {
      return await work()
    } finally {
      setPending((prev) => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
    }
  }, [])

  return { isPending: (key: K) => pending.has(key), count: pending.size, track }
}
