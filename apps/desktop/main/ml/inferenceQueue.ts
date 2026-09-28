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

export function runSerialized<T>(pool: Runnable, task: unknown, breathMs = 0): Promise<T> {
  const next = queue.then(async () => {
    try {
      return (await pool.run(task)) as T
    } finally {
      if (breathMs) await new Promise((r) => setTimeout(r, breathMs))
    }
  })
  // The chain must not break on a failed run, and must not hold the result.
  queue = next.catch(() => undefined)
  return next
}
