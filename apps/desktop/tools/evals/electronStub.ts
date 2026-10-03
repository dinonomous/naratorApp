/**
 * Lets an eval `import { castConfig } from '../../main/core/config'` under plain node: config.ts reads
 * `app.isPackaged` / `app.getPath` / `app.getAppPath` at load. Import this FIRST (CommonJS runs imports in
 * order). getAppPath points nowhere, so config.ts's dotenv call finds no .env and loads no secrets.
 */
import Module from 'node:module'
import os from 'node:os'

const stub = { app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => '/nonexistent' } }
const load = (Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown })._load
;(Module as unknown as { _load: unknown })._load = function (request: string, ...rest: unknown[]) {
  return request === 'electron' ? stub : load.call(this, request, ...rest)
}
