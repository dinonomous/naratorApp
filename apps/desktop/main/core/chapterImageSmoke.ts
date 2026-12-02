import assert from 'node:assert/strict'
import fs from 'node:fs'
import sharp from 'sharp'
import type { BrowserWindow } from 'electron'
import { SMOKE } from './smokeMode'
import { click, drag, point, scrollTo, waitFor, waitUntil } from './smokeDom'
import * as seriesRepo from '~/shared/db/repository/series'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as chapterImagesRepo from '~/shared/db/repository/chapterImages'
import * as scenesRepo from '~/shared/db/repository/scenes'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as facesRepo from '~/shared/db/repository/panelFaces'
import * as bubblesRepo from '~/shared/db/repository/panelBubbles'
import { importFile, tmpFile } from '~/shared/storage'
import { chapterPreviewUrl, chapterRegionUrl, panelUrl } from '~/shared/storage/server'
import { chapterImageCacheIdentity } from '~/shared/media/chapterImageSource'
import { chapterPreviewBands, panelCropCachedFile, panelCropRaw } from '~/shared/media/panelImage'
import type { Chapter, Panel } from '~/shared/db/schema'

const SLUG = 'image-smoke'
const STRIP_WIDTH = 800
const LEGACY_WIDTH = 1200
const CHAPTER_HEIGHT = 9000

/** The text-removed crop (features/cleaning), handed in by main.ts: core/ must not import features/. */
export type CleanedPanelRaw = (panel: Panel) => Promise<unknown>

interface Fixture {
  segmented: Chapter
  legacy: Chapter
  panel: Panel
}

async function solidPng(width: number, height: number, background: string): Promise<string> {
  const file = tmpFile('.png')
  await sharp({ create: { width, height, channels: 3, background } })
    .png()
    .toFile(file)
  return file
}

/** A chapter stored as two strips, a legacy single-image chapter, and one panel with faces and a bubble across the seam. */
async function seedFixture(): Promise<Fixture> {
  assert.ok(SMOKE, 'fixture writes require isolated --smoke userData')
  // Packaged smoke intentionally ships no local model files. Pixel cleaning is
  // covered by its own fixture checks; this verifies the media-server fallback.
  seriesRepo.insertSeries({ slug: SLUG, title: 'Image smoke', removeText: 'off' })
  const segmented = chaptersRepo.insertChapter({ seriesSlug: SLUG, chapterNumber: 1 })
  const strips = []
  for (const [stripIndex, offsetY, height, background] of [
    [0, 0, 8000, '#f00000'],
    [1, 8000, 1000, '#0000f0'],
  ] as const) {
    const asset = await importFile(await solidPng(STRIP_WIDTH, height, background), 'generated')
    strips.push({ stripIndex, offsetY, height, width: STRIP_WIDTH, assetId: asset.id })
  }
  chapterImagesRepo.publishChapterImageSource(segmented.id, {
    width: STRIP_WIDTH,
    height: CHAPTER_HEIGHT,
    revision: 'smoke-strips',
    strips,
  })
  const legacyAsset = await importFile(await solidPng(LEGACY_WIDTH, CHAPTER_HEIGHT, '#00f000'), 'generated')
  const legacy = chaptersRepo.insertChapter({ seriesSlug: SLUG, chapterNumber: 2, rawImageAssetId: legacyAsset.id })
  const scene = scenesRepo.getOrCreateDefaultScene(segmented.id)
  const panel = panelsRepo.insertPanel({
    chapterId: segmented.id,
    sceneId: scene.id,
    panelIndex: 1,
    bboxX1: 0,
    bboxY1: 3900,
    bboxX2: STRIP_WIDTH,
    bboxY2: 8100,
    width: STRIP_WIDTH,
    height: 4200,
    trimBbox: '[20,4050,180,4150]',
  })
  facesRepo.replaceForPanel(panel.id, [
    { x1: 100, y1: 30, x2: 160, y2: 70, best: 'above-preview' },
    { x1: 100, y1: 130, x2: 160, y2: 170, best: 'below-preview' },
    { x1: 100, y1: 4030, x2: 160, y2: 4070, best: 'above-storage' },
    { x1: 100, y1: 4130, x2: 160, y2: 4170, best: 'below-storage' },
  ])
  bubblesRepo.replaceForPanel(panel.id, [{ kind: 'bubble', x1: 20, y1: 4050, x2: 180, y2: 4150, conf: 1 }], 'smoke')
  return { segmented, legacy, panel: panelsRepo.getPanel(panel.id)! }
}

/** The media server's preview bands, cross-strip region, refusals and panel crops. Returns the refusal statuses. */
async function checkMediaServer({ segmented, panel }: Fixture, cleanedPanelRaw: CleanedPanelRaw): Promise<number[]> {
  const revision = chapterImageCacheIdentity(segmented.id)!
  for (const band of chapterPreviewBands({ width: STRIP_WIDTH, height: CHAPTER_HEIGHT })) {
    const response = await fetch(chapterPreviewUrl(segmented.id, revision, band.top))
    assert.equal(response.status, 200)
    const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata()
    assert.deepEqual([meta.width, meta.height], [600, Math.round(band.height * 0.75)])
  }
  const regionUrl = chapterRegionUrl(segmented.id, revision, { left: 20, top: 7990, width: 40, height: 20 })
  const response = await fetch(regionUrl)
  assert.equal(response.status, 200)
  const pixels = await sharp(Buffer.from(await response.arrayBuffer()))
    .raw()
    .toBuffer()
  assert.deepEqual([...pixels.subarray(0, 3)], [240, 0, 0])
  assert.deepEqual([...pixels.subarray(40 * 10 * 3, 40 * 10 * 3 + 3)], [0, 0, 240])

  const badToken = new URL(regionUrl)
  badToken.searchParams.set('t', 'invalid')
  const statuses = [
    (await fetch(badToken)).status,
    (await fetch(chapterPreviewUrl(segmented.id, 'stale', 0))).status,
    (await fetch(chapterPreviewUrl(segmented.id, revision, 1))).status,
    (await fetch(chapterRegionUrl(segmented.id, revision, { left: 0, top: 0, width: -1, height: 1 }))).status,
    // Clamp first: 800 x 30000 asked of a 9000-high chapter is the whole chapter (21.6 MB), under the 64 MiB budget.
    // The 413 itself is the region reader's (tools/checks/chapterImage.check.ts).
    (await fetch(chapterRegionUrl(segmented.id, revision, { left: 0, top: 0, width: STRIP_WIDTH, height: 30000 }))).status,
  ]
  assert.deepEqual(statuses, [403, 404, 404, 400, 200])

  assert.deepEqual(await cleanedPanelRaw(panel), await panelCropRaw(panel, { framed: true }))
  const monitor = await fetch(panelUrl(panel, { framed: true, clean: 'empty-smoke' }))
  assert.equal(monitor.status, 200)
  // removeText is off, so the monitor falls back to the plain framed crop: exactly that cached file.
  assert.deepEqual(Buffer.from(await monitor.arrayBuffer()), fs.readFileSync((await panelCropCachedFile(panel, { framed: true }))!))
  assert.equal((await fetch(panelUrl(panel))).status, 200)
  return statuses
}

/** Draws a panel across the preview seam in both chapters; its stored box must keep the chapter's own pixel space. */
async function checkDrawnPanels(win: BrowserWindow, { segmented, legacy }: Fixture) {
  win.setSize(1200, 900)
  const drawn = []
  for (const chapter of [segmented, legacy]) {
    const width = chapter.id === legacy.id ? LEGACY_WIDTH : STRIP_WIDTH
    await win.loadURL(`app://./library/chapter?slug=${SLUG}&chapter=${chapter.chapterNumber}&stage=chunk`)
    await waitFor(win, `document.querySelector('[data-chapter-image="${chapter.id}"]')?.clientHeight > 0`, 'chapter canvas')
    await win.webContents.executeJavaScript(`document.querySelector('button[title="Panel (B)"]').click()`)
    await waitFor(win, `document.querySelector('button[title="Panel (B)"]')?.getAttribute('aria-pressed') === 'true'`, 'draw mode')
    await scrollTo(win, 4000, width)
    await waitFor(
      win,
      `Array.from(document.querySelectorAll('[data-preview-band-top] img')).every(i => i.complete && i.naturalWidth > 0)`,
      'visible band images',
    )
    const before = panelsRepo.listPanelsByChapter(chapter.id).length
    await drag(win, await point(win, 200, 3950, width), await point(win, 400, 4050, width))
    try {
      await waitUntil(() => panelsRepo.listPanelsByChapter(chapter.id).length === before + 1, 'drawn panel persistence')
    } catch (error) {
      const detail = await win.webContents.executeJavaScript(`(() => ({
        drawMode: document.querySelector('button[title="Panel (B)"]')?.getAttribute('aria-pressed'),
        preview: document.querySelector('[data-chapter-image]')?.getBoundingClientRect().toJSON(),
        text: document.body.innerText.slice(-500),
      }))()`)
      throw new Error(`${error instanceof Error ? error.message : String(error)}; ${JSON.stringify(detail)}`)
    }
    const box = panelsRepo.listPanelsByChapter(chapter.id).find((p) => p.bboxX1! > 190)!
    assert.ok(
      Math.abs(box.bboxY1! - 3950) < 4 && Math.abs(box.bboxY2! - 4050) < 4,
      'global bbox must cross preview seam without rescaling legacy coordinates',
    )
    drawn.push({ chapter: chapter.chapterNumber, width, y1: box.bboxY1, y2: box.bboxY2 })
  }
  return drawn
}

/** Each face label opens a popup whose image comes from the right region, on both sides of the preview and strip seams. */
async function checkFacePopups(win: BrowserWindow, { segmented }: Fixture) {
  await win.loadURL(`app://./library/editor?slug=${SLUG}&chapter=1`)
  await waitFor(win, 'document.querySelector("[data-chapter-image]")?.clientHeight > 0', 'editor canvas')
  for (const [label, y] of [
    ['above-preview', 3950],
    ['below-preview', 4050],
    ['above-storage', 7950],
    ['below-storage', 8050],
  ] as const) {
    await scrollTo(win, y, STRIP_WIDTH)
    const position = await win.webContents.executeJavaScript(`(() => {
      const label = Array.from(document.querySelectorAll('span[title]')).find(e => e.textContent === ${JSON.stringify(`(${label})`)});
      if (!label) throw new Error('missing face label');
      const r = label.parentElement.parentElement.getBoundingClientRect();
      return {x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2)};
    })()`)
    await click(win, position)
    await waitFor(win, `document.querySelector('img[alt="Detected face preview"]')?.naturalWidth === 60`, label)
    const src = await win.webContents.executeJavaScript(`document.querySelector('img[alt="Detected face preview"]').src`)
    assert.equal(new URL(src).pathname, `/region/${segmented.id}`)
    assert.equal(Number(new URL(src).searchParams.get('y')), y - 20)
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' })
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await waitFor(win, `!document.querySelector('img[alt="Detected face preview"]')`, 'close popup')
  }
}

/** Real packaged HTTP/IPC/renderer checks, restricted to smokeMode's throwaway data. */
export async function chapterImageSmoke(win: BrowserWindow, cleanedPanelRaw: CleanedPanelRaw) {
  const fixture = await seedFixture()
  const httpStatuses = await checkMediaServer(fixture, cleanedPanelRaw)
  const drawn = await checkDrawnPanels(win, fixture)
  await checkFacePopups(win, fixture)
  return { httpStatuses, previewBands: 3, crossStorageRegion: 'exact', cleanedMonitor: 'exact', drawn, facePopups: 4 }
}
