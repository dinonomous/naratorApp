// Pins atomic segmented imports: a bad/cancelled/rejected replacement must never lose the prior source or its work.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { openMemoryDb } from './memoryDb'
import { configureStorageRoot, ensureDirs } from '../../main/shared/storage/paths'
import { getAsset, importFile } from '../../main/shared/storage'
import * as seriesRepo from '../../main/shared/db/repository/series'
import * as chaptersRepo from '../../main/shared/db/repository/chapters'
import * as chapterImagesRepo from '../../main/shared/db/repository/chapterImages'
import * as scenesRepo from '../../main/shared/db/repository/scenes'
import * as panelsRepo from '../../main/shared/db/repository/panels'
import * as jobsRepo from '../../main/shared/db/repository/jobs'
import * as summariesRepo from '../../main/shared/db/repository/chapterSummaries'
import { importChapterImages, setChapterImageImportGate } from '../../main/shared/media/chapterImageImport'
import { chapterImageIdentity, openChapterImage } from '../../main/shared/media/chapterImageSource'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'narator-chapter-import-'))
configureStorageRoot(() => root)
ensureDirs()
openMemoryDb()

async function image(name: string, width: number, height: number, colour: string): Promise<string> {
  const file = path.join(root, name)
  await sharp({ create: { width, height, channels: 3, background: colour } })
    .png()
    .toFile(file)
  return file
}

async function main() {
  seriesRepo.insertSeries({ slug: 's', title: 'Series' })
  const first = await Promise.all([image('first-a.png', 1000, 20, '#ff0000'), image('first-b.png', 800, 10, '#0000ff')])
  const chapter = await importChapterImages({ seriesSlug: 's', chapterNumber: 1, sourceUrl: 'https://one' }, first)
  const initial = chaptersRepo.getChapter(chapter.id)!
  assert.equal(initial.rawImageAssetId, null)
  assert.equal(initial.rawImageWidth, 800)
  assert.equal(initial.rawImageHeight, 26, 'width normalization is proportional, then source order is preserved')
  const firstStrips = chapterImagesRepo.listChapterImageStrips(chapter.id)
  assert.equal(firstStrips.length, 2)
  assert.deepEqual(
    firstStrips.map((strip) => [strip.stripIndex, strip.offsetY, strip.height]),
    [
      [0, 0, 16],
      [1, 16, 10],
    ],
  )

  const scene = scenesRepo.getOrCreateDefaultScene(chapter.id)
  const panel = panelsRepo.insertPanel({
    chapterId: chapter.id,
    sceneId: scene.id,
    panelIndex: 1,
    bboxX1: 0,
    bboxY1: 0,
    bboxX2: 20,
    bboxY2: 20,
    width: 20,
    height: 20,
  })
  const runningBefore = jobsRepo.createJob({ type: 'chunk', entityType: 'chapter', entityId: String(chapter.id) })
  jobsRepo.markDone(runningBefore.id)
  const bad = path.join(root, 'does-not-exist.png')
  await assert.rejects(importChapterImages({ seriesSlug: 's', chapterNumber: 1, sourceUrl: 'https://bad' }, [bad]))
  assert.equal(
    chapterImageIdentity(chaptersRepo.getChapter(chapter.id)!),
    chapterImageIdentity(initial),
    'failed preparation preserves source',
  )
  assert.ok(panelsRepo.getPanel(panel.id), 'failed preparation preserves downstream work')
  assert.deepEqual(
    chapterImagesRepo.listChapterImageStrips(chapter.id).map((strip) => strip.assetId),
    firstStrips.map((strip) => strip.assetId),
  )

  const rejected = jobsRepo.createJob({ type: 'vision', entityType: 'chapter', entityId: String(chapter.id) })
  jobsRepo.markRunning(rejected.id)
  const second = await image('second.png', 800, 12, '#00ff00')
  await assert.rejects(importChapterImages({ seriesSlug: 's', chapterNumber: 1 }, [second]), /job is running/)
  assert.ok(panelsRepo.getPanel(panel.id), 'a running DB job rejects before dependent data is cleared')
  jobsRepo.markFailed(rejected.id, 'fixture finished')

  setChapterImageImportGate(() => {
    throw new Error('active pipeline fixture')
  })
  await assert.rejects(importChapterImages({ seriesSlug: 's', chapterNumber: 1 }, [second]), /active pipeline fixture/)
  setChapterImageImportGate(() => {})
  // Story memory is per chapter now (plan 31): the old chapter's line must go with its pages, so later
  // chapters never remember a sky that is no longer red.
  summariesRepo.insertChapterSummary({
    chapterId: chapter.id,
    type: summariesRepo.STORY_LINE,
    text: 'the old chapter said the sky was red',
  })
  const replacement = await importChapterImages({ seriesSlug: 's', chapterNumber: 1, sourceUrl: 'https://two' }, [second])
  assert.notEqual(replacement.rawImageRevision, initial.rawImageRevision)
  assert.equal(panelsRepo.listPanelsByChapter(chapter.id).length, 0, 'a committed replacement clears geometry-dependent rows')
  assert.equal(chaptersRepo.getChapter(chapter.id)!.sourceUrl, 'https://two')
  assert.equal(
    summariesRepo.getLatestChapterSummary(chapter.id, summariesRepo.STORY_LINE),
    undefined,
    "the old chapter's memory is cleared",
  )
  assert.ok(
    firstStrips.every((strip) => !getAsset(strip.assetId)),
    'old generated strips are detached only after the commit',
  )
  const source = await openChapterImage(chapter.id)
  const region = await source!.readRegion({ left: 0, top: 0, width: 1, height: 1 })
  source!.close()
  assert.deepEqual([...region!.data], [0, 255, 0], 'restartable source metadata resolves the new managed strip')
  assert.ok(
    jobsRepo.getLatestJob('chapter', String(chapter.id), 'chunk'),
    'replacement leaves a pending replacement job for a formerly completed stage',
  )

  const cancelled = new AbortController()
  cancelled.abort()
  const revision = chapterImageIdentity(chaptersRepo.getChapter(chapter.id)!)
  await assert.rejects(importChapterImages({ seriesSlug: 's', chapterNumber: 1 }, [second], cancelled.signal), /cancelled/)
  assert.equal(chapterImageIdentity(chaptersRepo.getChapter(chapter.id)!), revision, 'cancellation does not publish a partial source')

  const standalone = await importFile(second, 'import')
  assert.ok(getAsset(standalone.id), 'ordinary imported assets are unrelated to chapter strip cleanup')
}

void main()
  .finally(async () => fsp.rm(root, { recursive: true, force: true }))
  .then(() => console.log('chapterImageImport.check.ts: all assertions passed'))
