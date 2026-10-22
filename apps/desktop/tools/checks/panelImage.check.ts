// Pins crop coordinates across storage seams and makes source replacement invalidate derived pictures without changing a bbox.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { openMemoryDb } from './memoryDb'
import { configureStorageRoot, ensureDirs } from '../../main/shared/storage/paths'
import { getAsset, importFile, resolvePath } from '../../main/shared/storage'
import { detachAsset, sweepOrphanedAssets } from '../../main/shared/storage/lifecycle'
import { listAssetUsage } from '../../main/shared/db/repository/assetUsage'
import * as chapterImagesRepo from '../../main/shared/db/repository/chapterImages'
import * as chaptersRepo from '../../main/shared/db/repository/chapters'
import * as panelsRepo from '../../main/shared/db/repository/panels'
import * as scenesRepo from '../../main/shared/db/repository/scenes'
import { chapterImageCacheIdentity, openChapterImage } from '../../main/shared/media/chapterImageSource'
import {
  chapterPreviewBands,
  chapterPreviewBandFile,
  chapterRegionBuffer,
  chapterRawSize,
  openChapter,
  panelCropBuffer,
  panelCropCachedFile,
  panelCropFile,
  panelCropRaw,
} from '../../main/shared/media/panelImage'
import { encodeFaceReference } from '../../main/features/cast/faceReference'
import { cropRaw, decodeImage, rawInput, type RawImage } from '../../main/shared/media/rawImage'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'narator-panel-region-'))
configureStorageRoot(() => root)
ensureDirs()
const { sqlite } = openMemoryDb()

function pixels(colour: number): RawImage {
  const data = Buffer.alloc(16 * 20 * 3)
  for (let y = 0; y < 20; y++)
    for (let x = 0; x < 16; x++) {
      const start = (y * 16 + x) * 3
      data[start] = (x * 9 + colour) % 256
      data[start + 1] = (y * 7 + colour) % 256
      data[start + 2] = colour
    }
  return { data, width: 16, height: 20, channels: 3 }
}

async function source(colour: number, revision: string): Promise<chapterImagesRepo.PublishedChapterImage> {
  const raw = pixels(colour)
  const strips = []
  for (const [index, top, height] of [
    [0, 0, 8],
    [1, 8, 12],
  ]) {
    const file = path.join(root, `${revision}-${index}.png`)
    const cut = cropRaw(raw, { left: 0, top, width: 16, height })!
    await sharp(cut.data, rawInput(cut)).png().toFile(file)
    const asset = await importFile(file, 'generated')
    strips.push({ assetId: asset.id, stripIndex: index, width: 16, height, offsetY: top })
  }
  return { width: 16, height: 20, revision, strips }
}

async function main() {
  sqlite.exec("INSERT INTO series (slug,title) VALUES ('s','Series')")
  const chapter = chaptersRepo.insertChapter({ seriesSlug: 's', chapterNumber: 1 })
  const initial = await source(10, 'original')
  chapterImagesRepo.publishChapterImageSource(chapter.id, initial)
  const scene = scenesRepo.getOrCreateDefaultScene(chapter.id)
  panelsRepo.insertPanels([
    {
      chapterId: chapter.id,
      sceneId: scene.id,
      panelIndex: 1,
      bboxX1: 2,
      bboxY1: 5,
      bboxX2: 14,
      bboxY2: 15,
      width: 12,
      height: 10,
      trimBbox: '[1,2,9,9]',
    },
  ])
  const panel = panelsRepo.listPanelsByChapter(chapter.id)[0]
  const full = pixels(10)
  const expected = cropRaw(full, { left: 2, top: 5, width: 12, height: 10 })!
  const framed = cropRaw(full, { left: 3, top: 7, width: 8, height: 7 })!
  assert.deepEqual(await chapterRawSize(chapter.id), { width: 16, height: 20 })
  assert.deepEqual(await panelCropRaw(panel), expected, 'full panel crosses a storage seam')
  assert.deepEqual(await panelCropRaw(panel, { framed: true }), framed, 'trim stays in full panel coordinates')
  const buffer = await panelCropBuffer(panel)
  assert.deepEqual(await decodeImage(buffer!), expected, 'vision PNG has exactly the full-panel pixels')
  const file = await panelCropFile(panel)
  assert.deepEqual(await decodeImage(file!), expected, 'scratch PNG contains the same pixels')
  const session = await openChapter(chapter.id)
  assert.deepEqual(
    session!.panels.map((p) => p.id),
    [panel.id],
  )
  assert.deepEqual(await session!.crop(panel), expected)
  assert.deepEqual(await decodeImage((await session!.png(panel))!), expected)
  session!.close()
  await assert.rejects(session!.crop(panel), /after close/)
  const cancelled = new AbortController()
  cancelled.abort()
  await assert.rejects(panelCropRaw(panel, { signal: cancelled.signal }), /cancelled/)
  assert.equal(await panelCropRaw({ ...panel, bboxX1: null }), null)
  assert.equal(await panelCropRaw({ ...panel, bboxX1: 20, bboxX2: 22 }), null)
  assert.deepEqual(
    await panelCropRaw({ ...panel, bboxX1: -2, bboxY1: -3, bboxX2: 4, bboxY2: 5 }),
    cropRaw(full, { left: 0, top: 0, width: 4, height: 5 }),
  )
  assert.deepEqual(await panelCropRaw({ ...panel, trimBbox: null, autoTrimBbox: '[1,2,9,9]' }, { framed: true }), framed)

  const imageSource = await openChapterImage(chapter.id)
  const face = await imageSource!.readRegion({ left: 3, top: 7, width: 6, height: 6 })
  imageSource!.close()
  const reference = await encodeFaceReference(face!)
  const referenceMeta = await sharp(reference).metadata()
  assert.deepEqual([referenceMeta.width, referenceMeta.height], [512, 512])
  const expectedFace = cropRaw(full, { left: 3, top: 7, width: 6, height: 6 })!
  const oldReference = await sharp(expectedFace.data, rawInput(expectedFace)).resize(512, 512, { fit: 'cover' }).jpeg().toBuffer()
  assert.deepEqual(reference, oldReference, 'seam-crossing enrollment retains the existing reference transformation')

  const jpg = await panelCropCachedFile(panel)
  assert.deepEqual(await fsp.readFile(jpg!), await sharp(expected.data, rawInput(expected)).jpeg({ quality: 82 }).toBuffer())
  assert.equal(await panelCropCachedFile(panel), jpg, 'repeat request reuses the same gallery file')
  const framedJpg = await panelCropCachedFile(panel, { framed: true })
  assert.notEqual(framedJpg, jpg)
  assert.deepEqual(await fsp.readFile(framedJpg!), await sharp(framed.data, rawInput(framed)).jpeg({ quality: 82 }).toBuffer())
  assert.ok(
    initial.strips.every((strip) => listAssetUsage().get(strip.assetId)?.[0].chapterId === chapter.id),
    'all strip assets appear as chapter image usage',
  )
  assert.equal((await sweepOrphanedAssets()).deleted, 0, 'strip references protect their generated assets')
  const identity = chapterImageCacheIdentity(chapter.id)
  assert.deepEqual(chapterPreviewBands({ width: 800, height: 8001 }), [
    { top: 0, height: 4000 },
    { top: 4000, height: 4000 },
    { top: 8000, height: 1 },
  ])
  assert.ok(chapterPreviewBands({ width: 10000, height: 8000 }).every((band) => 10000 * band.height * 3 <= 64 * 1024 * 1024))
  const previewFile = await chapterPreviewBandFile(chapter.id, 0, identity!)
  assert.deepEqual(
    await fsp.readFile(previewFile!),
    await sharp(full.data, rawInput(full)).resize({ width: 600, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer(),
    'preview reconstructs pixels across the storage seam',
  )
  const previewMeta = await sharp(previewFile!).metadata()
  assert.deepEqual([previewMeta.width, previewMeta.height], [16, 20], 'preview never enlarges narrow sources')
  assert.equal(await chapterPreviewBandFile(chapter.id, 1, identity!), null, 'only declared band offsets are served')
  assert.equal(await chapterPreviewBandFile(chapter.id, 0, 'wrong-revision'), null)
  const region = await chapterRegionBuffer(chapter.id, { left: -2, top: 7, width: 8, height: 8 }, identity!)
  assert.deepEqual(
    await decodeImage(region!),
    cropRaw(full, { left: 0, top: 7, width: 6, height: 8 }),
    'region popup clamps edges without changing seam pixels',
  )
  assert.equal(await chapterRegionBuffer(chapter.id, { left: 0, top: 0, width: 4, height: 4 }, 'wrong-revision'), null)
  const replacement = await source(110, 'replacement')
  const racingPanel = { ...panel, bboxX1: 1, bboxX2: 13 }
  const racingPicture = panelCropCachedFile(racingPanel)
  await fsp.unlink(previewFile!)
  const racingPreview = chapterPreviewBandFile(chapter.id, 0, identity!)
  const oldAssets = chapterImagesRepo.publishChapterImageSource(chapter.id, replacement)
  const racingPath = await racingPicture
  assert.equal(await racingPreview, previewFile)
  assert.deepEqual(
    await fsp.readFile(previewFile!),
    await sharp(full.data, rawInput(full)).resize({ width: 600, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer(),
    'queued preview keeps its captured source pixels and cache identity',
  )
  const racingExpected = cropRaw(full, { left: 1, top: 5, width: 12, height: 10 })!
  assert.ok(racingPath!.includes(identity!), 'an in-flight request keeps its captured source revision')
  assert.deepEqual(
    await fsp.readFile(racingPath!),
    await sharp(racingExpected.data, rawInput(racingExpected)).jpeg({ quality: 82 }).toBuffer(),
    'a source replacement while crop work awaits never stores new pixels under the old revision',
  )
  for (const assetId of oldAssets) await detachAsset(assetId)
  assert.notEqual(chapterImageCacheIdentity(chapter.id), identity, 'same-bbox cleaning and gallery source keys change together')
  assert.equal(await chapterPreviewBandFile(chapter.id, 0, identity!), null, 'old immutable preview revision is refused')
  const newPreview = await chapterPreviewBandFile(chapter.id, 0, chapterImageCacheIdentity(chapter.id)!)
  assert.notEqual(newPreview, previewFile)
  assert.notDeepEqual(await fsp.readFile(newPreview!), await fsp.readFile(previewFile!))
  const newJpg = await panelCropCachedFile(panel)
  assert.notEqual(newJpg, jpg)
  assert.notDeepEqual(await fsp.readFile(newJpg!), await fsp.readFile(jpg!), 'source replacement regenerates actual JPEG pixels')
  const concurrent = await Promise.all(
    Array.from({ length: 6 }, () => panelCropCachedFile({ ...panel, trimBbox: '[0,0,4,4]' }, { framed: true })),
  )
  assert.ok(
    concurrent.every((value) => value === concurrent[0]),
    'concurrent cache writers use unique atomic files',
  )
  assert.deepEqual(await chapterRawSize(chapter.id), { width: 16, height: 20 })

  const replacementPaths = replacement.strips.map((strip) => resolvePath(strip.assetId)!)
  assert.throws(() => chaptersRepo.deleteChapter(chapter.id), /FOREIGN KEY/, 'strip and panel refs prevent out-of-order chapter deletion')
  panelsRepo.deletePanel(panel.id)
  scenesRepo.deleteByChapter(chapter.id)
  const detached = chapterImagesRepo.deleteChapterImageStrips(chapter.id)
  chaptersRepo.deleteChapter(chapter.id)
  for (const assetId of detached) await detachAsset(assetId)
  assert.ok(detached.every((assetId) => !getAsset(assetId)))
  assert.ok(
    replacementPaths.every((value) => !fs.existsSync(value)),
    'detach-before-delete removes generated strip files',
  )
  assert.equal(await openChapterImage(chapter.id), null)
  const wideChapter = chaptersRepo.insertChapter({ seriesSlug: 's', chapterNumber: 2 })
  const wideFile = path.join(root, 'wide.png')
  await sharp({ create: { width: 800, height: 4100, channels: 3, background: '#123456' } })
    .png()
    .toFile(wideFile)
  const wideAsset = await importFile(wideFile, 'generated')
  chaptersRepo.updateChapter(wideChapter.id, { rawImageAssetId: wideAsset.id })
  const wideRevision = chapterImageCacheIdentity(wideChapter.id)!
  const widePreview = await chapterPreviewBandFile(wideChapter.id, 0, wideRevision)
  const wideMeta = await sharp(widePreview!).metadata()
  assert.deepEqual([wideMeta.width, wideMeta.height], [600, 3000], 'legacy previews downscale proportionally to at most 600px')
  const lastPreview = await chapterPreviewBandFile(wideChapter.id, 4000, wideRevision)
  const lastMeta = await sharp(lastPreview!).metadata()
  assert.deepEqual([lastMeta.width, lastMeta.height], [600, 75], 'last preview band keeps all remaining artwork')
  const previewCancelled = new AbortController()
  previewCancelled.abort()
  await assert.rejects(
    chapterRegionBuffer(wideChapter.id, { left: 0, top: 0, width: 10, height: 10 }, wideRevision, previewCancelled.signal),
    /cancelled/,
  )
  const oversizedChapter = chaptersRepo.insertChapter({ seriesSlug: 's', chapterNumber: 3 })
  const oversizedFile = path.join(root, 'oversized.png')
  await sharp({ create: { width: 800, height: 30000, channels: 3, background: '#123456' } })
    .png()
    .toFile(oversizedFile)
  const oversizedAsset = await importFile(oversizedFile, 'generated')
  chaptersRepo.updateChapter(oversizedChapter.id, { rawImageAssetId: oversizedAsset.id })
  await assert.rejects(
    chapterRegionBuffer(
      oversizedChapter.id,
      { left: 0, top: 0, width: 800, height: 30000 },
      chapterImageCacheIdentity(oversizedChapter.id)!,
    ),
    /64 MiB/,
  )
  sqlite.close()
  console.log('panelImage.check.ts: all assertions passed')
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await fsp.rm(root, { recursive: true, force: true })
  })
