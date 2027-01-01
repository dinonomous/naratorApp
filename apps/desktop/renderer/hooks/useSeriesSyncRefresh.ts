import { useEffect, useRef } from 'react'
import { getTrpc } from '@/lib/trpc'
import { reportError } from '@/lib/report'

/**
 * Re-reads a page's queries when a chapter sync (the background poller, the
 * tray, or the MCP tool) registers new chapters for this series. Same
 * refetch-not-reload pattern as useRunRefresh, so the list never flashes a skeleton.
 */
export function useSeriesSyncRefresh(slug: string | undefined, ...refetch: (() => unknown)[]) {
  const all = useRef(refetch)
  all.current = refetch

  useEffect(() => {
    if (!slug) return
    const sub = getTrpc().series.syncEvents.subscribe(undefined, {
      onData: (event) => {
        if (event.slug !== slug) return
        for (const run of all.current) run()
      },
      onError: (err) => reportError('Chapter sync stream', err, { toast: false }),
    })
    return () => sub.unsubscribe()
  }, [slug])
}
