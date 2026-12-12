// Plan 36: animated panels. A chapter with a GIF pulls (frame one in the strips, the GIF kept as an asset), a panel
// over the GIF's rows yields its frames, vision gets the later frames behind the panel's own image, and the frame
// timing the render and the editor share is right.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { openMemoryDb } from './memoryDb'
import { configureStorageRoot, ensureDirs } from '../../main/shared/storage/paths'
import { getAsset } from '../../main/shared/storage'
import { sweepOrphanedAssets } from '../../main/shared/storage/lifecycle'
import { listAssetUsage } from '../../main/shared/db/repository/assetUsage'
import * as seriesRepo from '../../main/shared/db/repository/series'
import * as chapterImagesRepo from '../../main/shared/db/repository/chapterImages'
import * as scenesRepo from '../../main/shared/db/repository/scenes'
import * as panelsRepo from '../../main/shared/db/repository/panels'
import { importChapterImages } from '../../main/shared/media/chapterImageImport'
import { panelAnimationFrames, panelCropRaw } from '../../main/shared/media/panelImage'
import {
  animationsForPanel,
  combineLoops,
  frameAt,
  frameDelayMs,
  loopTimeline,
  pickKeyFrames,
  representativeFrame,
  thinFrames,
} from '../../main/shared/media/panelAnimation'
import { buildBatchParts, buildSheetBatchParts } from '../../main/features/vision/panelVision'

// ---- pure half ----
const gif = { top: 100, height: 200 }
assert.deepEqual(animationsForPanel({ bboxY1: 90, bboxY2: 310 }, [gif]), [gif], 'a panel holding the GIF is animated')
assert.deepEqual(animationsForPanel({ bboxY1: 0, bboxY2: 2000 }, [gif]), [gif], 'a small GIF inside a tall panel counts')
assert.deepEqual(animationsForPanel({ bboxY1: 280, bboxY2: 600 }, [gif]), [], 'a panel grazing the GIF edge stays still')
assert.deepEqual(animationsForPanel({ bboxY1: null, bboxY2: null }, [gif]), [])
const second = { top: 290, height: 400 }
assert.deepEqual(animationsForPanel({ bboxY1: 100, bboxY2: 700 }, [gif, second]), [gif, second], 'a panel plays every GIF it holds')

// Two loops on one timeline: a frame per change in either, over the longer loop (the shorter restarts inside it).
assert.deepEqual(
  combineLoops([
    [100, 100],
    [60, 90],
  ]),
  {
    indices: [
      [0, 0],
      [0, 1],
      [1, 1],
      [1, 0],
    ],
    delaysMs: [60, 40, 50, 50],
  },
)
assert.deepEqual(combineLoops([[40, 40, 40]]).indices, [[0], [1], [2]], 'one animation passes through unchanged')
assert.equal(combineLoops([Array(300).fill(10)]).delaysMs.length, 120, 'capped like thinFrames')
assert.deepEqual(combineLoops([]), { indices: [], delaysMs: [] })

assert.equal(frameDelayMs(0), 100)
assert.equal(frameDelayMs(10), 100)
assert.equal(frameDelayMs(40), 40)
assert.deepEqual(frameAt(0, [100, 50, 200]), 0)
assert.deepEqual(frameAt(120, [100, 50, 200]), 1)
assert.deepEqual(frameAt(349, [100, 50, 200]), 2)
assert.deepEqual(frameAt(350 + 120, [100, 50, 200]), 1, 'the animation loops')
assert.deepEqual(frameAt(5, []), 0)

const thinned = thinFrames(Array(300).fill(40), 120)
assert.equal(thinned.length, 120)
assert.equal(
  thinned.reduce((s, f) => s + f.delayMs, 0),
  300 * 40,
  'thinning keeps the loop length',
)
assert.deepEqual(thinFrames([10, 20]), [
  { index: 0, delayMs: 10 },
  { index: 1, delayMs: 20 },
])

// The render's concat list and the editor's frameAt must show the same frame at every moment.
const delays = [100, 50, 200]
const timeline = loopTimeline(delays, 1.0)
assert.ok(Math.abs(timeline.reduce((s, e) => s + e.durationS, 0) - 1.0) < 1e-9, 'the list covers the clip exactly')
for (let ms = 0, start = 0, i = 0; ms < 1000; ms += 7) {
  while (start + timeline[i].durationS * 1000 <= ms) start += timeline[i++].durationS * 1000
  assert.equal(timeline[i].frame, frameAt(ms, delays), `frame at ${ms} ms`)
}
assert.deepEqual(loopTimeline([], 2), [])

// Frames 0..9: 0-4 alike, 5-9 alike but different, 7 an outlier. Picks never repeat what is already shown.
const value = (i: number) => (i < 5 ? 0 : 10) + (i === 7 ? 3 : 0)
const dist = (a: number, b: number) => Math.abs(value(a) - value(b))
assert.deepEqual(pickKeyFrames(10, 4, dist), [0, 5, 7], 'no pick spent on a copy of a frame already chosen')
assert.deepEqual(pickKeyFrames(10, 2, dist, 9), [0, 9], 'picks start from the seed (the still vision already has)')
assert.deepEqual(
  pickKeyFrames(1, 4, () => 1),
  [0],
)
assert.equal(representativeFrame(10, dist), 7, 'the still is the frame most unlike frame 0')
assert.equal(
  representativeFrame(3, () => 0),
  0,
  'a GIF with no change keeps frame 0',
)

// ---- vision prompt ----
const item = { panelId: 3, sentWidth: 10, sentHeight: 10, dataUrl: 'data:first', laterFrames: ['data:f2', 'data:f3'] }
const parts = buildBatchParts([item], null, false)
const urls = parts.flatMap((p) => (p.type === 'image_url' ? [p.image_url.url] : []))
assert.deepEqual(urls, ['data:first', 'data:f2', 'data:f3'], 'later frames follow the first, in order')
const note = parts.findIndex((p) => p.type === 'text' && p.text.includes('ANIMATED'))
assert.ok(note > 0 && parts[note + 1].type === 'image_url', 'the animation note sits right before the later frames')
assert.ok(
  !buildBatchParts([{ ...item, laterFrames: undefined }], null, false).some((p) => p.type === 'text' && p.text.includes('ANIMATED')),
)
const sheet = buildSheetBatchParts([item], 'data:sheet', [{ label: 'P1', panelId: 3 }], false)
assert.deepEqual(
  sheet.flatMap((p) => (p.type === 'image_url' ? [p.image_url.url] : [])),
  ['data:sheet', 'data:f2', 'data:f3'],
  'sheet mode sends the later frames after the sheet',
)

// ---- import + frames, on real files and an in-memory DB ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'narator-panel-anim-'))
configureStorageRoot(() => root)
ensureDirs()
openMemoryDb()

async function main() {
  seriesRepo.insertSeries({ slug: 's', title: 'Series' })
  const still = path.join(root, 'still.png')
  await sharp({ create: { width: 400, height: 100, channels: 3, background: '#ffffff' } })
    .png()
    .toFile(still)
  const colours = ['#ff0000', '#00ff00', '#0000ff']
  const frames = await Promise.all(
    colours.map((c) =>
      sharp({ create: { width: 400, height: 50, channels: 3, background: c } })
        .png()
        .toBuffer(),
    ),
  )
  const anim = path.join(root, 'panel_0002.gif')
  await sharp(frames, { join: { animated: true } })
    .gif({ delay: [50, 0, 200], loop: 0 })
    .toFile(anim)

  const chapter = await importChapterImages({ seriesSlug: 's', chapterNumber: 1 }, [still, anim])
  assert.equal(chapter.rawImageHeight, 150, 'the GIF adds its first frame to the strip')
  const rows = chapterImagesRepo.listChapterAnimations(chapter.id)
  assert.equal(rows.length, 1)
  assert.deepEqual([rows[0].top, rows[0].height, rows[0].frameCount, rows[0].durationMs, rows[0].stillFrame], [100, 50, 3, 350, 1])
  assert.ok(getAsset(rows[0].assetId), 'the original GIF is kept as an asset')
  assert.equal(listAssetUsage().get(rows[0].assetId)?.[0].chapterId, chapter.id, 'the asset manager sees who uses it')
  assert.equal((await sweepOrphanedAssets()).deleted, 0, 'the sweep keeps the GIF')

  const scene = scenesRepo.getOrCreateDefaultScene(chapter.id)
  const box = (y1: number, y2: number, panelIndex: number) =>
    panelsRepo.insertPanel({
      chapterId: chapter.id,
      sceneId: scene.id,
      panelIndex,
      bboxX1: 0,
      bboxY1: y1,
      bboxX2: 400,
      bboxY2: y2,
      width: 400,
      height: y2 - y1,
    })
  const stillPanel = box(0, 90, 1)
  const animPanel = box(80, 150, 2)
  assert.equal(await panelAnimationFrames(stillPanel), null, 'a still panel has no frames')
  const got = await panelAnimationFrames(animPanel)
  assert.ok(got)
  assert.deepEqual(got.delaysMs, [50, 100, 200])
  const first = await got.frame(0)
  const crop = (await panelCropRaw(animPanel))!
  assert.deepEqual([first.width, first.height], [crop.width, crop.height])
  const px = (img: { data: Buffer; width: number; channels: number }, x: number, y: number) => [
    ...img.data.subarray((y * img.width + x) * img.channels, (y * img.width + x) * img.channels + 3),
  ]
  assert.deepEqual(px(first, 5, 5), [255, 255, 255], 'rows above the GIF stay the still')
  assert.deepEqual(px(crop, 200, 30), [0, 255, 0], 'the strips hold the GIF frame most unlike its first (green)')
  assert.deepEqual(px(first, 200, 30), [255, 0, 0], 'frame 0 of the loop is the GIF first frame')
  assert.deepEqual(px(await got.frame(1), 200, 30), [0, 255, 0])
  assert.deepEqual(px(await got.frame(2), 200, 30), [0, 0, 255], 'frame 2 is the third GIF frame')

  // Re-pull without the GIF: the row and its asset go.
  const replaced = await importChapterImages({ seriesSlug: 's', chapterNumber: 1 }, [still])
  assert.equal(chapterImagesRepo.listChapterAnimations(replaced.id).length, 0)
  assert.equal(getAsset(rows[0].assetId), undefined, 'the old GIF is detached after the re-pull')
  console.log('panelAnimation.check: ok')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
