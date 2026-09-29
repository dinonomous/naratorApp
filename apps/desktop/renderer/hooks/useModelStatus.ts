import { useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export type ModelsStatus = RouterOutputs['models']['status']

/** Model download status: one `models.status` query to seed it, then every change pushed by `models.events`. */
export function useModelStatus() {
  const [status, setStatus] = useState<ModelsStatus | null>(null)
  useEffect(() => {
    const trpc = getTrpc()
    trpc.models.status.query().then(setStatus).catch(() => undefined)
    const sub = trpc.models.events.subscribe(undefined, { onData: setStatus })
    return () => sub.unsubscribe()
  }, [])
  return status
}
