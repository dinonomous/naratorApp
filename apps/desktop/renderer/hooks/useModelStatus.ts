import { useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import type { RouterOutputs } from '@/lib/trpcTypes'

export type ModelsStatus = RouterOutputs['models']['status']

/** Model download status: one `models.status` query to seed it, then every change pushed by `models.events`. */
export function useModelStatus() {
  const [status, setStatus] = useState<ModelsStatus | null>(null)
  useEffect(() => {
    const trpc = getTrpc()
    trpc.models.status
      .query()
      .then(setStatus)
      .catch((err) => reportError('Could not read model download status', err))
    const sub = trpc.models.events.subscribe(undefined, {
      onData: setStatus,
      onError: (err) => reportError('Lost model download updates', err),
    })
    return () => sub.unsubscribe()
  }, [])
  return status
}
