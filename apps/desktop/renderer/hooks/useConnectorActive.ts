import { useEffect, useState } from 'react'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'

/** True while at least one YouTube connection is active; drives the sidebar entry. */
export function useConnectorActive(): boolean {
  const [active, setActive] = useState(false)

  useEffect(() => {
    let cancelled = false
    getTrpc()
      .connectors.list.query()
      .then((list) => {
        if (!cancelled) setActive(list.connections.some((c) => c.status === 'active'))
      })
      .catch(() => {})
    const sub = getTrpc().connectors.events.subscribe(undefined, {
      onData: (event) => {
        if (!cancelled) setActive(event.active)
      },
      onError: (err) => reportError('Lost connector status updates', err),
    })
    return () => {
      cancelled = true
      sub.unsubscribe()
    }
  }, [])

  return active
}
