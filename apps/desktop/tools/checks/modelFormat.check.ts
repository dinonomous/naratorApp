import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decryptModel, encryptModel, modelAad, unwrapKey, wrapKey } from '../../main/ml/modelFormat'

// Pins the .enc format (docs/LICENSING.md §5.2): round trip, and that GCM
// actually rejects a flipped byte / wrong key / wrong AAD / bad magic instead
// of silently loading a corrupt or swapped model.
async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'modelFormat-check-'))
  const srcPath = join(dir, 'model.bin')
  const encPath = join(dir, 'model.enc')

  const plaintext = randomBytes(3 * 1024 * 1024 + 7) // a few MB, deliberately not block-aligned
  writeFileSync(srcPath, plaintext)

  const key = randomBytes(32)
  const aad = modelAad('panel-detector', '2026.10.1')

  await encryptModel(srcPath, encPath, key, aad)
  const header = readFileSync(encPath).subarray(0, 32)
  assert.equal(header.subarray(0, 4).toString('latin1'), 'NRM1', 'magic')

  const roundTripped = await decryptModel(encPath, key, aad)
  assert.ok(roundTripped.equals(plaintext), 'round trip must return the original bytes')

  // Flipped ciphertext byte -> GCM tag check fails in final().
  const flipped = readFileSync(encPath)
  flipped[40] ^= 0xff
  const flippedPath = join(dir, 'flipped.enc')
  writeFileSync(flippedPath, flipped)
  await assert.rejects(() => decryptModel(flippedPath, key, aad), 'a flipped ciphertext byte must throw')

  // Wrong key.
  await assert.rejects(() => decryptModel(encPath, randomBytes(32), aad), 'a wrong key must throw')

  // Wrong AAD.
  await assert.rejects(
    () => decryptModel(encPath, key, modelAad('panel-detector', '2026.10.2')),
    'a wrong AAD must throw',
  )

  // Bad magic.
  const badMagic = readFileSync(encPath);
  badMagic.write('XXXX', 0, 'latin1')
  const badMagicPath = join(dir, 'badMagic.enc')
  writeFileSync(badMagicPath, badMagic)
  await assert.rejects(() => decryptModel(badMagicPath, key, aad), /not an NRM1 model/)

  // wrapKey/unwrapKey: AES-256-GCM under a master key, base64 of iv‖ct‖tag.
  const master = randomBytes(32)
  const wrapped = await wrapKey(key, master)
  const unwrapped = await unwrapKey(wrapped, master)
  assert.ok(unwrapped.equals(key), 'wrapKey/unwrapKey must round trip')

  const wrongMaster = randomBytes(32)
  await assert.rejects(() => unwrapKey(wrapped, wrongMaster), 'a wrong master key must throw')

  await rm(dir, { recursive: true, force: true })
  console.log('modelFormat.check.ts: all assertions passed')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
