/** The user pressed Stop. Every controller that means that aborts with one, so signal.throwIfAborted() throws it. */
export class CancelledError extends Error {
  constructor() {
    super('cancelled')
    this.name = 'CancelledError'
  }
}

/** Never matches a generic AbortError or a message: a timeout must stay a retryable failure. */
export function isCancelled(err: unknown): err is CancelledError {
  return err instanceof CancelledError
}

export function interruptibleSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new CancelledError())
      return
    }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason ?? new CancelledError())
      },
      { once: true },
    )
  })
}
