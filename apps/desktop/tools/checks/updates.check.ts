// Pins the two updater decisions a typecheck can't: unsigned macOS must never start a download
// Squirrel.Mac will refuse to apply, and "Restart to update" must never quit mid-run (it would
// kill the running stage and its ffmpeg/TTS work).
import assert from 'node:assert/strict'
import { installRefusal, statusForAvailable } from '../../main/features/updates/status'

assert.deepEqual(statusForAvailable('0.2.0', 'darwin', false), { state: 'manual', version: '0.2.0' })
assert.deepEqual(statusForAvailable('0.2.0', 'darwin', true), { state: 'downloading', version: '0.2.0', percent: 0 })
assert.deepEqual(statusForAvailable('0.2.0', 'win32', false), { state: 'downloading', version: '0.2.0', percent: 0 })

const ready = { state: 'ready', version: '0.2.0' } as const
assert.equal(installRefusal(ready, false), null)
assert.match(installRefusal(ready, true) ?? '', /running/)
assert.ok(installRefusal({ state: 'downloading', version: '0.2.0', percent: 40 }, false), 'nothing to install yet')
assert.ok(installRefusal({ state: 'manual', version: '0.2.0' }, false), 'manual never installs in-app')

console.log('updates.check.ts: all assertions passed')
