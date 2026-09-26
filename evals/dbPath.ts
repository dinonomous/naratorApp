/**
 * Where Electron keeps `app.db`, without importing electron.
 *
 * `app.getPath('userData')` is productName-or-name based, so the directory name
 * is derived from package.json rather than spelled out here — renaming the app
 * would otherwise silently point every eval at a database that does not exist.
 * The " (development)" suffix is Electron's own convention for an unpackaged run.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export function defaultDbPath(): string {
  const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))
  const appName: string = pkg.productName ?? pkg.name
  const candidates = [
    path.join(os.homedir(), '.config', `${appName} (development)`, 'app.db'),
    path.join(os.homedir(), '.config', appName, 'app.db'),
  ]
  return candidates.find((c) => fs.existsSync(c)) ?? candidates[candidates.length - 1]
}
