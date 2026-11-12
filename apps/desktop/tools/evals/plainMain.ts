/**
 * Lets an eval load main/ modules that reach `core/config`, `core/logger` and `~/…` imports (storyMemory.ts,
 * for one) under plain node. Import this FIRST. It adds to electronStub: electron-log wants `app.isReady()`,
 * and `~/x` is resolved to `<compiled root>/main/x` (the compiled tree mirrors the source tree; tsc resolves
 * the same alias through `paths` in tsconfig.json).
 */
import './electronStub'
import Module from 'node:module'
import path from 'node:path'

// eslint-disable-next-line @typescript-eslint/no-require-imports
Object.assign(require('electron').app, { isReady: () => true, on: () => {}, once: () => {}, whenReady: () => Promise.resolve() })

const mainDir = path.resolve(__dirname, '../../main')
const M = Module as unknown as { _resolveFilename: (request: string, ...rest: unknown[]) => string }
const resolve = M._resolveFilename
M._resolveFilename = function (request: string, ...rest: unknown[]) {
  return resolve.call(this, request.startsWith('~/') ? path.join(mainDir, request.slice(2)) : request, ...rest)
}
