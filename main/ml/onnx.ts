import path from 'path'
import { app } from 'electron'

/**
 * Resolves an ONNX/data model file shipped via electron-builder's
 * `extraResources` (see electron-builder.yml): `resources/models/<name>` in
 * dev, `resourcesPath/models/<name>` once packaged.
 *
 * The dev branch is `__dirname`-relative (this file compiles into `app/`,
 * `resources/` is its sibling at the project root) rather than
 * `app.getAppPath()`-based like `main/shared/db/index.ts` uses for migrations —
 * `getAppPath()`'s result depends on exactly how Electron was invoked (it
 * resolved differently for a script run directly from `app/` versus one run
 * from the project root during testing), while a path relative to this
 * file's own on-disk location is invocation-independent. Matches the pattern
 * `preload.ts` already uses for `preload.js`.
 *
 * Main-thread only (needs Electron's `app.isPackaged`/`process.resourcesPath`).
 * Piscina workers never call this themselves — `workerPool.ts` resolves paths
 * here and hands the results to each worker via `workerData` instead, since a
 * plain `worker_threads` Worker isn't one of Electron's instrumented contexts.
 */
export function modelPath(name: string): string {
  const root = app.isPackaged
    ? path.join(process.resourcesPath, 'models')
    : path.join(__dirname, '..', 'resources', 'models')
  return path.join(root, name)
}
