/**
 * Runs one cast-stage inference at a time, with a short idle gap after each.
 *
 * Two things forced this. The face detector and the CLIP encoder are separate
 * pools — separate threads, separate ONNX sessions — and on the GPU providers
 * they are also two live devices in ONE process, which is where Dawn started
 * failing (`Command encoding already finished`, then SIGTRAP). And on a laptop
 * the GPU running them is the same one drawing the desktop, so back-to-back
 * submissions starve the compositor for the whole stage rather than for one
 * pass. Serializing fixes both: never two devices encoding at once, and a
 * guaranteed window between submissions.
 *
 * It costs less than it looks — `panelConcurrency` was never about parallel
 * inference (each pool is one thread anyway), it overlaps the CPU-side crop and
 * encode of the next panel with this one's pass, and that still happens.
 *
 * Deliberately import-free (a structural `Runnable`, not Piscina, and the gap
 * passed in rather than read from `core/config`, which imports electron) so
 * tools/checks/inferenceQueue.check.ts can run it under plain node.
 */
export interface Runnable {
  run(task: unknown): Promise<unknown>
}

let queue: Promise<unknown> = Promise.resolve()

export function runSerialized<T>(pool: Runnable, task: unknown, breathMs = 0, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  const next = queue.then(async () => {
    signal?.throwIfAborted()
    try {
      return (await pool.run(task)) as T
    } finally {
      if (breathMs) await new Promise((r) => setTimeout(r, breathMs))
    }
  })
  // Keep the queue occupied until running native work finishes, even after Stop.
  queue = next.catch(() => undefined)
  if (!signal) return next
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    void next.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}
