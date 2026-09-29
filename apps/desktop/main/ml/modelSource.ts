/**
 * What a worker needs to load one model file: a path, and — for an encrypted
 * remote model — the AES key + AAD to decrypt it (see main/ml/modelFormat.ts).
 *
 * Defined in its own leaf file, not in workerPool.ts, so a worker
 * (yolo.worker.ts, clip.worker.ts) can import the TYPE without pulling
 * workerPool's electron-touching import chain (onnx.ts -> electron) into its
 * own webpack entry. workerPool.ts re-exports it for main-thread callers.
 */
export interface ModelSource {
  path: string
  /** Present only for an encrypted remote model; absent for a plain file (dev, or Kokoro). */
  key?: Uint8Array
  aad?: string
  version?: string
}
