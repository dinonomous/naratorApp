/**
 * Pins the start-at-login outcome mapping (features/library/loginItemOutcome.ts):
 * pending approval on macOS keeps the item registered, real failures do not,
 * old macOS without status falls back to openAtLogin, and Windows verifies
 * both openAtLogin and executableWillLaunchAtLogin.
 */
import assert from 'node:assert/strict'
import { loginItemOutcome } from '../../main/features/library/loginItemOutcome'
import { quoteDesktopExecArg } from '../../main/features/library/desktopEntry'

assert.deepEqual(loginItemOutcome({ platform: 'darwin', status: 'enabled', openAtLogin: true }), { state: 'ok', message: null })

const pending = loginItemOutcome({ platform: 'darwin', status: 'requires-approval', openAtLogin: true })
assert.equal(pending.state, 'pending', 'pending approval keeps the item registered')
assert.match(pending.message!, /Approve Narrator in System Settings/)

for (const status of ['not-registered', 'not-found']) {
  const failed = loginItemOutcome({ platform: 'darwin', status, openAtLogin: false })
  assert.equal(failed.state, 'failed', `${status} is a real failure`)
  assert.match(failed.message!, /did not register/)
}

assert.deepEqual(
  loginItemOutcome({ platform: 'darwin', status: undefined, openAtLogin: true }),
  { state: 'ok', message: null },
  'old macOS without status trusts openAtLogin',
)
assert.equal(loginItemOutcome({ platform: 'darwin', status: undefined, openAtLogin: false }).state, 'failed')

assert.equal(loginItemOutcome({ platform: 'win32', openAtLogin: true, executableWillLaunchAtLogin: true }).state, 'ok')
assert.equal(loginItemOutcome({ platform: 'win32', openAtLogin: true, executableWillLaunchAtLogin: false }).state, 'failed')
assert.equal(loginItemOutcome({ platform: 'win32', openAtLogin: false, executableWillLaunchAtLogin: true }).state, 'failed')
assert.equal(loginItemOutcome({ platform: 'win32', openAtLogin: true }).state, 'ok', 'unknown launch flag is not a failure')

// Desktop Entry Exec quoting: % is a field code (%%), and the file's string layer doubles every
// backslash the Exec quoting produced (so $, " and ` end up with two, a literal \ with four).
assert.equal(quoteDesktopExecArg('/opt/Narator/narator'), '"/opt/Narator/narator"')
assert.equal(quoteDesktopExecArg('/home/me/Narator%20App.AppImage'), '"/home/me/Narator%%20App.AppImage"')
assert.equal(quoteDesktopExecArg('/home/me/$HOME/App`name'), '"/home/me/\\\\$HOME/App\\\\`name"')
assert.equal(quoteDesktopExecArg('/home/me/Narator $App.AppImage'), '"/home/me/Narator \\\\$App.AppImage"')
assert.equal(quoteDesktopExecArg('/home/me/a"b\\c'), '"/home/me/a\\\\"b\\\\\\\\c"')

console.log('background login check passed')
