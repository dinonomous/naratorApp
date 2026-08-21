import { createTRPCProxyClient, type CreateTRPCProxyClient } from '@trpc/client'
import { ipcLink } from 'electron-trpc/renderer'

import type { AppRouter } from '../../main/trpc/router'

let client: CreateTRPCProxyClient<AppRouter> | undefined

/**
 * Returns the typed tRPC client, created on first use. Must run in the browser:
 * `ipcLink` needs `window.electronTRPC` (from the preload), which does not exist
 * during Next's server-side render / static export — creating it at module load
 * would crash the page. Call this inside effects/handlers, not at module top.
 *
 *   await getTrpc().system.ping.query('hi')
 *   getTrpc().system.demoStream.subscribe(undefined, { onData })
 */
export function getTrpc(): CreateTRPCProxyClient<AppRouter> {
  if (!client) {
    client = createTRPCProxyClient<AppRouter>({ links: [ipcLink()] })
    // Dev-only handle for quick console / e2e testing.
    if (process.env.NODE_ENV !== 'production') {
      ;(window as unknown as { trpc: CreateTRPCProxyClient<AppRouter> }).trpc =
        client
    }
  }
  return client
}
