// Runs the UNPACKED packaged app with --smoke (main/core/smoke.ts) and exits with its code.
// Shared by `pnpm smoke` and build.yml, so local and CI run the same check.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const dist = join(import.meta.dirname, '..', '..', 'dist')
const candidates =
  {
    // Linux names the binary after package.json `name`; mac and win after `productName`.
    linux: [join(dist, 'linux-unpacked', 'my-nextron-app')],
    darwin: [
      join(dist, 'mac-arm64', 'Narator.app', 'Contents', 'MacOS', 'Narator'),
      join(dist, 'mac', 'Narator.app', 'Contents', 'MacOS', 'Narator'),
    ],
    win32: [join(dist, 'win-unpacked', 'Narator.exe')],
  }[process.platform] ?? []

const exe = candidates.find(existsSync)
if (!exe) {
  console.error(`smoke: no unpacked app found; looked for:\n  ${candidates.join('\n  ')}`)
  process.exit(1)
}

// Electron 44 segfaults on native Wayland on some Linux desktops; X11 (or xvfb in CI) is safe.
const args = ['--smoke', ...(process.platform === 'linux' ? ['--ozone-platform=x11'] : [])]
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE // would turn the app into plain node (the fuse blocks it when packaged anyway)

const r = spawnSync(exe, args, { env, encoding: 'utf8', timeout: 120_000 })
const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('NARATOR_SMOKE '))
if (line) console.log(JSON.stringify(JSON.parse(line.slice('NARATOR_SMOKE '.length)), null, 2))
else console.error(`smoke: no result line (exit ${r.status}, signal ${r.signal})\n${r.stdout}\n${r.stderr}`)
process.exit(line && r.status === 0 ? 0 : 1)
