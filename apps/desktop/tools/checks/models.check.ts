/**
 * Pins the model store's pure logic (main/features/models/layout.ts): version
 * comparison is numeric dot-by-dot (not string compare — "2026.9.1" must sort
 * BELOW "2026.10.1"), the on-disk path layout, and which version folders a
 * manifest makes stale. None of that shows up in a typecheck — a wrong prune
 * rule deletes a download that's mid-resume, and a wrong compare treats a
 * downgrade as an upgrade.
 */
import assert from 'node:assert/strict'
import { compareVersions, foldersToPrune, isSafeSegment, modelDir, modelFilePath, modelUrlTarget } from '../../main/features/models/layout'

// compareVersions: numeric, not lexical.
assert.equal(compareVersions('2026.9.1', '2026.10.1') < 0, true, 'a smaller minor must sort below a bigger one numerically')
assert.equal(compareVersions('2026.10.1', '2026.9.1') > 0, true)
assert.equal(compareVersions('1.2.0', '1.2.0'), 0, 'equal versions compare equal')
assert.equal(compareVersions('1.2', '1.2.0'), 0, 'a missing trailing component reads as 0')
assert.equal(compareVersions('1.10.0', '1.9.9') > 0, true, 'the classic string-compare trap: "10" < "9" lexically, not numerically')

// modelDir / modelFilePath layout.
assert.equal(modelDir('/root/models', 'panel-detector', '2026.10.1'), '/root/models/panel-detector/2026.10.1')
assert.equal(
  modelFilePath('/root/models', 'panel-detector', '2026.10.1', 'best.onnx', true),
  '/root/models/panel-detector/2026.10.1/best.onnx.enc',
  'an encrypted row gets the .enc suffix',
)
assert.equal(
  modelFilePath('/root/models', 'kokoro', '1.0', 'kokoro-v1.0.onnx', false),
  '/root/models/kokoro/1.0/kokoro-v1.0.onnx',
  'a plain row keeps its bare filename',
)

// Manifest path segments must stay inside the models folder.
for (const good of ['panel-detector', 'facebubble', 'face-embed', 'kokoro', 'kokoro-voices', '2026.10.2', '1.0', 'best.onnx']) {
  assert.equal(isSafeSegment(good), true, `${good} must stay valid`)
}
for (const bad of [
  '',
  '.',
  '..',
  '../escape',
  'a/b',
  'a\\b',
  '/abs',
  'name\0x',
  'name\nx',
  '.hidden',
  'CON',
  'nul',
  'COM1',
  'LPT9',
  'trailing.',
]) {
  assert.equal(isSafeSegment(bad), false, `${JSON.stringify(bad)} must be rejected`)
}
assert.throws(() => modelDir('/root/models', '../escape', '1.0'), /invalid model name/)
assert.throws(() => modelDir('/root/models', 'panel-detector', '../../escape'), /invalid model version/)
assert.throws(() => modelFilePath('/root/models', 'panel-detector', '1.0', '../escape', false), /invalid model file/)
assert.throws(() => modelFilePath('/root/models', 'panel-detector', '1.0', '/etc/passwd', true), /invalid model file/)

// Only the exact API origin gets authenticated apiFetch routing.
const api = 'https://narrator-api.dineshwar.me'
assert.deepEqual(modelUrlTarget(`${api}/v1/models/kokoro/file.onnx`, api), {
  kind: 'api',
  path: '/v1/models/kokoro/file.onnx',
})
assert.deepEqual(modelUrlTarget(`${api}/v1/models/file?x=1`, api), { kind: 'api', path: '/v1/models/file?x=1' })
const malicious = 'https://narrator-api.dineshwar.me.attacker.example/x'
assert.deepEqual(modelUrlTarget(malicious, api), { kind: 'external', url: malicious })
assert.deepEqual(modelUrlTarget('https://github.com/org/model/releases/file.onnx', api), {
  kind: 'external',
  url: 'https://github.com/org/model/releases/file.onnx',
})
assert.equal(modelUrlTarget('http://localhost:8787/v1/models/x', 'http://localhost:8787').kind, 'api')
assert.equal(modelUrlTarget('http://localhost.evil.test:8787/x', 'http://localhost:8787').kind, 'external')
assert.throws(() => modelUrlTarget('not a url', api), /invalid model URL/)
assert.throws(() => modelUrlTarget('file:///etc/passwd', api), /unsupported model URL protocol/)

// foldersToPrune: only a folder absent from the manifest is returned, and a
// version still named there (even if it's not the file's CURRENT version, in
// this test's case) is left alone — its .part survives for a resume.
const existing = [
  { name: 'panel-detector', version: '2026.9.1' }, // superseded — should prune
  { name: 'panel-detector', version: '2026.10.1' }, // current — keep
  { name: 'face-detector', version: '2026.9.1' }, // still current — keep
  { name: 'ghost-model', version: '1.0' }, // deactivated entirely — should prune
]
const manifest = [
  { name: 'panel-detector', version: '2026.10.1' },
  { name: 'face-detector', version: '2026.9.1' },
]
const stale = foldersToPrune(existing, manifest)
assert.deepEqual(stale.map((d) => `${d.name}@${d.version}`).sort(), ['ghost-model@1.0', 'panel-detector@2026.9.1'].sort())
assert.equal(foldersToPrune([], manifest).length, 0, 'nothing on disk -> nothing to prune')
assert.equal(foldersToPrune(existing, existing).length, 0, 'everything on disk still named -> nothing to prune')

console.log('models.check.ts: all assertions passed')
