import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from 'jsonc-parser'
import { opencodeHasServer, opencodePatchServer, opencodeRemoveServer } from '../../main/mcp/harnesses/opencodeConfig'

// Connect patches the entry `opencode mcp add` wrote and Disconnect removes only ours: comments and other servers stay put.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'narrator-opencode-check-'))
const file = path.join(dir, 'opencode.jsonc')
const original = `{
  // keep this comment
  "experimental": { "mcp_apps": true },
  "mcp": {
    "servers": {
      "other": { "type": "remote", "url": "https://example.test/mcp" },
      "narrator": {
        "type": "remote",
        "url": "http://127.0.0.1:47123/mcp",
        "headers": { "Authorization": "Bearer t", "X-Narrator-Client": "opencode" },
      },
    },
  },
}
`
fs.writeFileSync(file, original)
assert.equal(opencodeHasServer(dir), true)

fs.chmodSync(file, 0o664)
opencodePatchServer(dir)
const patched = fs.readFileSync(file, 'utf8')
assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'token file is readable only by the user')
assert.match(patched, /\/\/ keep this comment/, 'comment preserved')
type ConfigShape = { mcp: { servers: Record<string, Record<string, unknown> | undefined> } }
const parsed = parse(patched) as ConfigShape
assert.equal(parsed.mcp.servers.narrator?.oauth, false)
assert.equal(parsed.mcp.servers.narrator?.codemode, false)
assert.equal(parsed.mcp.servers.narrator?.url, 'http://127.0.0.1:47123/mcp')
assert.equal(parsed.mcp.servers.other?.url, 'https://example.test/mcp')
const patchedTwice = (opencodePatchServer(dir), fs.readFileSync(file, 'utf8'))
assert.equal(patchedTwice, patched, 'patching twice changes nothing')

opencodeRemoveServer(dir)
const removed = fs.readFileSync(file, 'utf8')
assert.match(removed, /\/\/ keep this comment/)
assert.doesNotMatch(removed, /narrator/)
const afterRemove = parse(removed) as ConfigShape
assert.equal(afterRemove.mcp.servers.other?.url, 'https://example.test/mcp', 'other server untouched')
assert.equal(opencodeHasServer(dir), false)

// A config the CLI created contains nothing else: removing narrator removes the empty mcp object too.
const onlyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'narrator-opencode-only-'))
const onlyFile = path.join(onlyDir, 'opencode.json')
fs.writeFileSync(onlyFile, JSON.stringify({ experimental: { mcp_apps: true }, mcp: { servers: { narrator: { type: 'remote' } } } }))
opencodeRemoveServer(onlyDir)
assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(fs.readFileSync(onlyFile, 'utf8')), 'mcp'), false)
fs.rmSync(onlyDir, { recursive: true, force: true })
opencodeRemoveServer(dir) // already gone: no-op

// Plain opencode.json (the CLI creates this when no jsonc exists) works the same way.
const plainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'narrator-opencode-plain-'))
fs.writeFileSync(
  path.join(plainDir, 'opencode.json'),
  JSON.stringify({ mcp: { servers: { narrator: { type: 'remote', url: 'http://127.0.0.1:47123/mcp' } } } }),
)
assert.equal(opencodeHasServer(plainDir), true)
opencodePatchServer(plainDir)
assert.equal(JSON.parse(fs.readFileSync(path.join(plainDir, 'opencode.json'), 'utf8')).mcp.servers.narrator.codemode, false)
opencodeRemoveServer(plainDir)
assert.equal(opencodeHasServer(plainDir), false)

// Missing config: status is off, remove is harmless, patch reports the CLI didn't write the entry.
const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'narrator-opencode-empty-'))
assert.equal(opencodeHasServer(emptyDir), false)
opencodeRemoveServer(emptyDir)
assert.throws(() => opencodePatchServer(emptyDir), /did not write/)

fs.rmSync(dir, { recursive: true, force: true })
fs.rmSync(plainDir, { recursive: true, force: true })
fs.rmSync(emptyDir, { recursive: true, force: true })
console.log('opencodeConfig.check.ts: all assertions passed')
