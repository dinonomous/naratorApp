// A truncated cached PNG must be treated as a cache miss, not block the clean stage forever.
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { readCleanCache } from '../../main/features/cleaning/cleanCache'

async function main() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'clean-cache-'))
  try {
    const file = path.join(dir, 'panel.png')
    await writeFile(file, '')
    assert.equal(await readCleanCache(file), null)
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
      .png()
      .toFile(file)
    const image = await readCleanCache(file)
    assert.equal(image?.width, 2)
    assert.equal(image?.height, 2)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

void main()
