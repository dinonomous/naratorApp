// Pins storage seams, resize fidelity, bounded allocations and transactional publication: none are type-level guarantees.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { openMemoryDb } from './memoryDb'
import { configureStorageRoot, ensureDirs } from '../../main/shared/storage/paths'
import { importFile } from '../../main/shared/storage'
import { getChapter, insertChapter } from '../../main/shared/db/repository/chapters'
import {
  deleteChapterImageStrips,
  listChapterImageStrips,
  publishChapterImageSource,
  type PublishedChapterImage,
} from '../../main/shared/db/repository/chapterImages'
import {
  CHAPTER_IMAGE_BYTES,
  chapterImageStats,
  clampChapterRegion,
  openLegacySource,
  openStripSource,
  type ImageStrip,
  type PixelRect,
} from '../../main/shared/media/chapterImage'
import { prepareChapterStrips } from '../../main/shared/media/chapterImagePrepare'
import { chapterImageIdentity, hasChapterImage, openChapterImage } from '../../main/shared/media/chapterImageSource'
import { cropRaw, decodeImage, rawInput, type RawImage } from '../../main/shared/media/rawImage'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'narator-chapter-image-'))
configureStorageRoot(() => root)
ensureDirs()
const { sqlite } = openMemoryDb()

function pixels(width: number, height: number): RawImage {
  const data = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 3
      data[offset] = (x * 17 + y * 3) % 256
      data[offset + 1] = (x * 11 + y * 7) % 256
      data[offset + 2] = (x * 19 + y * 13) % 256
    }
  }
  return { data, width, height, channels: 3 }
}

async function save(file: string, raw: RawImage) {
  await sharp(raw.data, rawInput(raw)).png().toFile(file)
}

async function main() {
  const full = pixels(12, 17003)
  const legacy = path.join(root, 'legacy.png')
  await save(legacy, full)
  const strips: ImageStrip[] = []
  for (let top = 0; top < full.height; top += 8000) {
    const part = cropRaw(full, { left: 0, top, width: full.width, height: Math.min(8000, full.height - top) })!
    const file = path.join(root, `part-${top}.png`)
    await save(file, part)
    strips.push({ path: file, width: part.width, height: part.height, offsetY: top })
  }
  const source = openStripSource({ width: full.width, height: full.height, revision: 'fixture', strips })
  const legacySource = await openLegacySource(legacy, 'legacy-fixture', path.join(root, 'bands'))
  const rects: PixelRect[] = [
    { left: 1, top: 50, width: 6, height: 100 },
    { left: 1, top: 7990, width: 8, height: 40 },
    { left: 0, top: 0, width: 12, height: 17003 },
    { left: -2, top: -3, width: 5, height: 8 },
    { left: 9, top: 17000, width: 8, height: 8 },
    { left: 1.4, top: 7999.6, width: 3.1, height: 4.6 },
  ]
  for (const rect of rects) {
    const box = clampChapterRegion(rect, full.width, full.height)!
    const expected = cropRaw(full, box)!
    assert.deepEqual(await source.readRegion(rect), expected, `strip crop ${JSON.stringify(rect)}`)
    assert.deepEqual(await legacySource.readRegion(rect), expected, `legacy crop ${JSON.stringify(rect)}`)
  }
  for (let top = 0; top < full.height; top += 2000) {
    const rect = { left: 0, top, width: full.width, height: Math.min(4000, full.height - top) }
    assert.deepEqual(await source.readRegion(rect), cropRaw(full, rect), 'chunk windows preserve every seam row')
  }
  assert.equal(await source.readRegion({ left: 12, top: 0, width: 1, height: 3 }), null)
  assert.equal(await source.readRegion({ left: 0, top: 0, width: -1, height: 3 }), null)
  assert.deepEqual(
    await source.readRegion({ left: -1_000_000_000, top: 0, width: 1_000_000_002, height: 1 }),
    cropRaw(full, { left: 0, top: 0, width: 2, height: 1 }),
    'the allocation bound is enforced after clamping the requested rectangle',
  )
  await assert.rejects(source.readRegion({ left: NaN, top: 0, width: 1, height: 3 }), /Invalid.*rectangle/)
  const stop = new AbortController()
  stop.abort()
  await assert.rejects(source.readRegion(rects[0], stop.signal), /cancelled/)
  assert.throws(() => openStripSource({ width: 12, height: 17003, revision: 'bad', strips: [{ ...strips[0], offsetY: 1 }] }), /contiguous/)
  assert.throws(() => openStripSource({ width: 12, height: 17004, revision: 'bad', strips }), /height/)
  const missing = openStripSource({
    width: 12,
    height: 3,
    revision: 'missing',
    strips: [{ path: path.join(root, 'absent.png'), width: 12, height: 3, offsetY: 0 }],
  })
  await assert.rejects(missing.readRegion({ left: 0, top: 0, width: 1, height: 1 }), /missing|Input file/)
  const mismatch = openStripSource({ width: 11, height: 8000, revision: 'mismatch', strips: [{ ...strips[0], width: 11 }] })
  await assert.rejects(mismatch.readRegion({ left: 0, top: 0, width: 1, height: 1 }), /dimensions/)

  const duplicate = openStripSource({ width: 12, height: 17003, revision: 'dedup', strips })
  const before = chapterImageStats().decodes
  await Promise.all(Array.from({ length: 10 }, () => duplicate.readRegion(rects[0])))
  assert.equal(chapterImageStats().decodes - before, 1, 'same strip concurrently decodes once')
  assert.equal(chapterImageStats().peakAssemblies, 2, 'at most two assemblies')
  assert.equal(chapterImageStats().assemblies, 0, 'all slots released')
  const fresh = pixels(12, 8000)
  fresh.data.fill(88)
  await save(strips[0].path, fresh)
  const changed = openStripSource({ width: 12, height: 17003, revision: 'changed', strips })
  assert.equal((await changed.readRegion(rects[0]))!.data[0], 88, 'new revision never serves old cached pixels')
  assert.notEqual((await duplicate.readRegion(rects[0]))!.data[0], 88, 'the immutable old revision stays isolated')
  await save(strips[0].path, cropRaw(full, { left: 0, top: 0, width: 12, height: 8000 })!)

  const rgba = path.join(root, 'alpha.png')
  await sharp(Buffer.from([200, 100, 50, 0, 60, 90, 150, 128]), { raw: { width: 2, height: 1, channels: 4 } })
    .png()
    .toFile(rgba)
  const alphaSource = await openLegacySource(rgba, 'alpha-fixture', path.join(root, 'bands'))
  assert.deepEqual(
    await alphaSource.readRegion({ left: 0, top: 0, width: 2, height: 1 }),
    await decodeImage(rgba),
    'legacy transparency retains removeAlpha semantics',
  )

  const wideFile = path.join(root, 'wide.png')
  const wide = pixels(1200, 12003)
  await save(wideFile, wide)
  const secondFile = path.join(root, 'second.png')
  await save(secondFile, pixels(800, 23))
  const prepared = await prepareChapterStrips([wideFile, secondFile], root)
  assert.equal(prepared.width, 800)
  assert.ok(prepared.strips.every((s) => s.height <= 8000 && s.width === 800))
  const normalized = await sharp(wideFile).resize({ width: 800 }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const normalizedSource = openStripSource(prepared)
  assert.equal((await normalizedSource.readRegion({ left: 0, top: 7990, width: 800, height: 12 }))!.height, 12)
  for (const rect of [
    { left: 0, top: 0, width: 800, height: 2 },
    { left: 0, top: 7990, width: 800, height: 12 },
  ]) {
    assert.deepEqual(
      await normalizedSource.readRegion(rect),
      cropRaw({ data: normalized.data, width: normalized.info.width, height: normalized.info.height, channels: 3 }, rect),
      'resizing before splitting has no interpolation seam',
    )
  }
  const smallPrepared = await prepareChapterStrips([legacy], root)
  assert.equal(smallPrepared.width, 12, 'all narrow sources stay narrow')
  await smallPrepared.cleanup()
  await assert.rejects(prepareChapterStrips([], root), /No chapter/)
  await assert.rejects(prepareChapterStrips([legacy], root, stop.signal), /cancelled/)
  const preparingStop = new AbortController()
  const preparing = prepareChapterStrips([wideFile, secondFile], root, preparingStop.signal)
  preparingStop.abort()
  await assert.rejects(preparing, /cancelled/)
  const directoryBefore = fs.readdirSync(root).filter((name) => name.startsWith('chapter-strips-'))
  await assert.rejects(prepareChapterStrips([path.join(root, 'absent.png')], root), /Input file/)
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.startsWith('chapter-strips-')),
    directoryBefore,
    'failed preparation leaves no scratch source',
  )

  sqlite.exec("INSERT INTO series (slug,title) VALUES ('s','Series')")
  const oldAsset = await importFile(legacy, 'generated')
  const chapter = insertChapter({ seriesSlug: 's', chapterNumber: 1, rawImageAssetId: oldAsset.id })
  assert.ok(hasChapterImage(chapter))
  assert.equal(chapterImageIdentity(chapter), `legacy:${oldAsset.id}`)
  assert.deepEqual(
    await (await openChapterImage(chapter.id))!.readRegion(rects[1]),
    cropRaw(full, clampChapterRegion(rects[1], full.width, full.height)!),
  )
  const published: PublishedChapterImage['strips'] = []
  for (const strip of prepared.strips) {
    const asset = await importFile(strip.path, 'generated')
    published.push({ assetId: asset.id, stripIndex: strip.stripIndex, width: strip.width, height: strip.height, offsetY: strip.offsetY })
  }
  assert.deepEqual(publishChapterImageSource(chapter.id, { ...prepared, strips: published }), [oldAsset.id])
  assert.equal(getChapter(chapter.id)!.rawImageAssetId, null)
  assert.equal(listChapterImageStrips(chapter.id).length, published.length)
  assert.equal(chapterImageIdentity(chapter.id), prepared.revision)
  assert.ok(hasChapterImage(chapter.id))
  const reread = await openChapterImage(chapter.id)
  assert.deepEqual(
    await reread!.readRegion({ left: 0, top: 7990, width: 800, height: 12 }),
    await normalizedSource.readRegion({ left: 0, top: 7990, width: 800, height: 12 }),
  )
  assert.throws(
    () =>
      publishChapterImageSource(chapter.id, {
        ...prepared,
        revision: 'failed',
        strips: published.map((s, i) => ({ ...s, assetId: i === 1 ? 'missing-asset' : s.assetId })),
      }),
    /FOREIGN KEY/,
  )
  assert.equal(chapterImageIdentity(chapter.id), prepared.revision, 'failed publication preserves existing revision')
  assert.equal(listChapterImageStrips(chapter.id).length, published.length, 'failed publication restores previous strips')
  assert.throws(() => publishChapterImageSource(chapter.id, { ...prepared, strips: published }), /new source revision/)
  assert.deepEqual(
    deleteChapterImageStrips(chapter.id),
    published.map((s) => s.assetId),
  )
  await prepared.cleanup()

  const largeStrips: ImageStrip[] = []
  for (let i = 0; i < 5; i++) {
    const file = path.join(root, `large-${i}.png`)
    await sharp({ create: { width: 800, height: 8000, channels: 3, background: { r: i * 10, g: 0, b: 0 } } })
      .png()
      .toFile(file)
    largeStrips.push({ path: file, width: 800, height: 8000, offsetY: i * 8000 })
  }
  const large = openStripSource({ width: 800, height: 40000, revision: 'budget', strips: largeStrips })
  await assert.rejects(large.readRegion({ left: 0, top: 0, width: 800, height: 40000 }), /64 MiB/)
  assert.equal(chapterImageStats().assemblies, 0)
  for (const strip of largeStrips) {
    await large.readRegion({ left: 0, top: strip.offsetY, width: 1, height: 1 })
    assert.ok(chapterImageStats().cachedBytes <= CHAPTER_IMAGE_BYTES, 'retained decoded strips respect the cache budget')
  }
  const queuedStop = new AbortController()
  const tasks = [
    large.readRegion({ left: 0, top: 1, width: 800, height: 8000 }),
    large.readRegion({ left: 0, top: 1, width: 800, height: 8000 }),
  ]
  const cancelled = large.readRegion(rects[0], queuedStop.signal)
  queuedStop.abort()
  await assert.rejects(cancelled, /cancelled/)
  await Promise.all(tasks)
  assert.equal(chapterImageStats().assemblies, 0, 'queued cancellation never leaks a slot')
  source.close()
  await assert.rejects(source.readRegion(rects[0]), /closed/)
  sqlite.close()
  console.log('chapterImage.check.ts: all assertions passed')
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await fsp.rm(root, { recursive: true, force: true })
  })
