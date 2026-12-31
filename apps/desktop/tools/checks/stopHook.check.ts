import assert from 'node:assert/strict'
import { createStopBudget } from '../../main/mcp/stopBudget'
import {
  HOOK_INPUT,
  codexApproved,
  findStopHook,
  ownsAny,
  startedJob,
  stopHookAdvice,
  stopHookOutdated,
  transcriptOwns,
  withStopHook,
  withoutStopHook,
  type HookSettings,
} from '../../main/mcp/stopHook'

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

// The hook runs in every session of the harness, so it passes the stopping session's transcript and stop_check blocks
// only the session that owns the run (2026-12-02: an unrelated training session was told to answer a ch60 run).
const ours = added.hooks!.Stop![1].hooks![0]
assert.deepEqual(ours.input, HOOK_INPUT, 'the hook passes the transcript path')
assert.equal(stopHookOutdated(added), false)
const old: HookSettings = {
  hooks: { Stop: [{ hooks: [{ type: 'command' }, { type: 'mcp_tool', server: 'narrator', tool: 'stop_check' }] }] },
}
assert.equal(stopHookOutdated(old), true, 'a hook from before HOOK_INPUT is outdated')
const upgraded = withStopHook(old)
assert.deepEqual(findStopHook(upgraded), [0, 1], 'upgraded in place: Codex approval indices unchanged')
assert.equal(stopHookOutdated(upgraded), false)
assert.deepEqual(upgraded.hooks!.Stop![0].hooks![0], { type: 'command' }, 'their hook in the same group untouched')
assert.match(stopHookAdvice('codex', 'outdated')!, /Reconnect on Codex.*\/hooks/)

const runId = '9bf1d276-fdb2-4ea9-a9fb-18ba59c6414a'
assert.equal(ownsAny(`{"runId":"${runId}"}`, [runId]), true, 'the session that started the run')
assert.equal(ownsAny('{"tool":"Bash"}', [runId]), false, 'any other session stops normally')
assert.equal(transcriptOwns(undefined, [runId]), false, 'old hook, no transcript: never block')
assert.equal(transcriptOwns('/etc/passwd', ['root']), false, 'only the harnesses’ own transcript folders are read')
assert.equal(transcriptOwns('relative/path.jsonl', [runId]), false)

// A series job holds the session that started or resumed it, matched by slug in the tool call (Claude Code JSON, Codex escaped arguments).
const cc = '{"type":"tool_use","name":"mcp__narrator__start_series_job","input":{"slug":"mafia-nanny","from":84}}'
const codex = '{"name":"start_series_job","arguments":"{\\"slug\\":\\"mafia-nanny\\",\\"from\\":84}"}'
assert.equal(startedJob(cc, 'mafia-nanny'), true)
assert.equal(startedJob(codex, 'mafia-nanny'), true, 'Codex escapes the quotes of its arguments string')
assert.equal(startedJob(cc.replace('start_', 'resume_'), 'mafia-nanny'), true)
assert.equal(startedJob(cc, 'other-series'), false, 'another series')
assert.equal(startedJob('{"name":"get_series_job","input":{"slug":"mafia-nanny"}}', 'mafia-nanny'), false, 'reading a job does not own it')
assert.equal(startedJob('start_series_job is a tool; slug mafia-nanny', 'mafia-nanny'), false, 'a mention is not a call')

// Stop-hook block budget is per session: one session's attempts never use up another's, and an accepted answer resets it.
const budget = createStopBudget(3)
assert.equal(budget.allow('session-a'), true)
assert.equal(budget.allow('session-b'), true)
assert.equal(budget.allow('session-a'), true)
assert.equal(budget.allow('session-b'), true)
assert.equal(budget.allow('session-a'), true)
assert.equal(budget.allow('session-a'), false, 'fourth stop for one session lets it stop')
assert.equal(budget.allow('session-b'), true, 'other session still has its own budget')
budget.progress()
assert.equal(budget.allow('session-a'), true, 'progress resets the budget')

console.log('stopHook.check.ts: all assertions passed')
