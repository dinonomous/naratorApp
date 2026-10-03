import { useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'
import type { RouterOutputs } from '@/lib/trpcTypes'

export type UpdateStatus = RouterOutputs['updates']['status']

/** App self-update status: seeded by `updates.status`, then every change pushed by `updates.events`. */
export function useUpdateStatus() {
  const [status, setStatus] = useState<UpdateStatus | null>(null)
  useEffect(() => {
    const trpc = getTrpc()
    trpc.updates.status
      .query()
      .then(setStatus)
      .catch((err) => reportError('Update status', err, { toast: false }))
    const sub = trpc.updates.events.subscribe(undefined, {
      onData: setStatus,
      onError: (err) => reportError('Update status stream', err, { toast: false }),
    })
    return () => sub.unsubscribe()
  }, [])
  return status
}
