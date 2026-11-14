import { TRPCError } from '@trpc/server'
import { CancelledError } from '~/shared/cancel'

/**
 * One render per key at a time, and a Stop for it. For the renders that run inside a tRPC mutation (the series'
 * full recap, a range's video), which have no job row for the pipeline's own cancellation to find.
 */
export function createRenderLock(what: string) {
  const running = new Map<string, AbortController>()
  return {
    /** Claims `key`; the signal aborts with a CancelledError when `cancel(key)` is called. Pair with `end`. */
    start(key: string): AbortSignal {
      if (running.has(key)) throw new TRPCError({ code: 'CONFLICT', message: `${what} is already rendering.` })
      const controller = new AbortController()
      running.set(key, controller)
      return controller.signal
    },
    end(key: string): void {
      running.delete(key)
    },
    /** True when something was running to stop. */
    cancel(key: string): boolean {
      const controller = running.get(key)
      controller?.abort(new CancelledError())
      return Boolean(controller)
    },
  }
}
