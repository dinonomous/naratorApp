import { useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import type { RouterOutputs } from '@/lib/trpcTypes'

export type AccountStatus = RouterOutputs['account']['status']

/** Account status: one `account.status` query to seed it, then every change pushed by `account.events`. */
export function useAccountStatus(onError?: (err: unknown) => void) {
  const [status, setStatus] = useState<AccountStatus | null>(null)
  useEffect(() => {
    const trpc = getTrpc()
    trpc.account.status
      .query()
      .then(setStatus)
      .catch(onError ?? (() => undefined))
    const sub = trpc.account.events.subscribe(undefined, { onData: setStatus })
    return () => sub.unsubscribe()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- subscribe once; onError is read at mount
  }, [])
  return [status, setStatus] as const
}
