import assert from 'node:assert/strict'
import { codexApproved, findStopHook, stopHookAdvice, withStopHook, withoutStopHook, type HookSettings } from '../../main/mcp/stopHook'

// The Stop hook goes into a harness's OWN settings file, next to the user's other hooks: add and remove ours, never theirs.
const theirs: HookSettings = {
  permissions: { allow: ['mcp__narrator'] },
  hooks: {
    PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command' }] }],
    Stop: [{ hooks: [{ type: 'command' }] }],
  },
}

const added = withStopHook(theirs)
assert.deepEqual(findStopHook(added), [1, 0], 'its own group after theirs: Codex keys approval by these indices')
assert.deepEqual(added.permissions, theirs.permissions, 'other settings untouched')
assert.deepEqual(added.hooks!.PostToolUse, theirs.hooks!.PostToolUse)
assert.equal(withStopHook(added), added, 'adding twice changes nothing')
assert.deepEqual(findStopHook(withStopHook({})), [0, 0], 'a file with no hooks at all')

assert.deepEqual(withoutStopHook(added), theirs, 'removing leaves exactly what the user had')
assert.deepEqual(withoutStopHook(withStopHook({})), { hooks: {} }, 'no empty Stop group left behind')
assert.equal(findStopHook(theirs), null)

// Codex's approval record, as it appears in config.toml (format seen on this machine, 2026-10-28).
const file = '/home/u/.codex/hooks.json'
const toml = `[hooks.state."/home/u/.codex/hooks.json:stop:1:0"]\ntrusted_hash = "sha256:abc"\n`
assert.equal(codexApproved(toml, file, [1, 0]), true)
assert.equal(codexApproved(toml, file, [0, 0]), false, 'approval is per handler position')
assert.equal(
  codexApproved('[hooks.state."C:\\\\Users\\\\u\\\\.codex\\\\hooks.json:stop:0:0"]', 'C:\\Users\\u\\.codex\\hooks.json', [0, 0]),
  true,
  'a Windows path is backslash-escaped in TOML',
)

assert.equal(stopHookAdvice('codex', 'on'), null)
assert.match(stopHookAdvice('codex', 'needs-approval')!, /\/hooks/)
assert.match(stopHookAdvice('claude-code', 'off')!, /Reconnect on Claude Code/)

console.log('stopHook.check.ts: all assertions passed')
