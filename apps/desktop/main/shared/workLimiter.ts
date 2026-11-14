import { CancelledError } from './cancel'

/** Limit in-flight work across callers. A changed limit applies on the next admission. */
export function createWorkLimiter(limit: () => number) {
  let running = 0
  const waiting = new Set<() => void>()

  return async function run<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const check = () => {
      if (signal?.aborted) throw signal.reason ?? new CancelledError()
    }
    check()
    while (running >= Math.max(1, limit())) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          waiting.delete(wake)
          signal?.removeEventListener('abort', wake)
          resolve()
        }
        waiting.add(wake)
        signal?.addEventListener('abort', wake, { once: true })
      })
      check()
    }
    running++
    try {
      return await work()
    } finally {
      running--
      for (const wake of [...waiting]) wake()
    }
  }
}
