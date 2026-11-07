import { app } from 'electron'
import { TRPCError } from '@trpc/server'
import { publicProcedure } from '~/trpc/trpc'

/**
 * Developer data collection (docs/plans/desktop/29-text-labels.md): hand labels for the next detector and speaker
 * models. It exists in `pnpm dev` only. The renderer compiles its side out (components/dev/devTools.ts), and every
 * route here refuses in a packaged app, so a shipped build can neither show nor write a label.
 */
export function isDevBuild(): boolean {
  return !app.isPackaged
}

/** For callers outside tRPC (the MCP speaker tools): throw `make(message)` in a packaged app. */
export function assertDev(make: (message: string) => Error = (m) => new Error(m)): void {
  if (!isDevBuild()) throw make('Labelling is a development tool')
}

export const devProcedure = publicProcedure.use(({ next }) => {
  assertDev((message) => new TRPCError({ code: 'FORBIDDEN', message }))
  return next()
})
