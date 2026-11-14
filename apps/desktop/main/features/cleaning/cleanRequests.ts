import { CancelledError } from '../../shared/cancel'

/** Share an in-flight clean; one preview closing must not cancel an export using the same frame. */
export function createCleanRequests<T>() {
  const pending = new Map<string, { controller: AbortController; promise: Promise<T>; users: number }>()
  return async function run(key: string, work: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    let entry = pending.get(key)
    if (entry?.controller.signal.aborted) {
      // A cancelled native pass may still be finishing. Never overlap its replacement.
      await new Promise<void>((resolve, reject) => {
        const abort = () => {
          signal?.removeEventListener('abort', abort)
          reject(signal?.reason ?? new CancelledError())
        }
        const settled = () => {
          signal?.removeEventListener('abort', abort)
          resolve()
        }
        signal?.addEventListener('abort', abort, { once: true })
        void entry!.promise.then(settled, settled)
      })
      signal?.throwIfAborted()
      return run(key, work, signal)
    }
    if (!entry) {
      const controller = new AbortController()
      entry = { controller, users: 0, promise: Promise.resolve().then(() => work(controller.signal)) }
      pending.set(key, entry)
      const current = entry
      void entry.promise.then(
        () => {
          if (pending.get(key) === current) pending.delete(key)
        },
        () => {
          if (pending.get(key) === current) pending.delete(key)
        },
      )
    }
    entry.users++
    const current = entry
    return new Promise<T>((resolve, reject) => {
      let finished = false
      const finish = (done: () => void) => {
        if (finished) return
        finished = true
        signal?.removeEventListener('abort', abort)
        current.users--
        if (!current.users) current.controller.abort(new CancelledError())
        done()
      }
      const abort = () => finish(() => reject(signal?.reason ?? new CancelledError()))
      signal?.addEventListener('abort', abort, { once: true })
      void current.promise.then(
        (result) => finish(() => resolve(result)),
        (err) => finish(() => reject(err)),
      )
    })
  }
}
