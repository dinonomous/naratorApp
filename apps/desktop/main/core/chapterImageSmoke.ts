import assert from 'node:assert/strict'
import fs from 'node:fs'
import sharp from 'sharp'
import type { BrowserWindow } from 'electron'
import { SMOKE } from './smokeMode'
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
import { cleanedPanelRaw } from '~/features/cleaning/clean'

/** Real packaged HTTP/IPC/renderer checks, restricted to smokeMode's throwaway data. */
export async function chapterImageSmoke(win: BrowserWindow) {
  assert.ok(SMOKE, 'fixture writes require isolated --smoke userData')
  // Packaged smoke intentionally ships no local model files. Pixel cleaning is
  // covered by its own fixture checks; this verifies the media-server fallback.
  seriesRepo.insertSeries({ slug: 'image-smoke', title: 'Image smoke', removeText: 'off' })
  const segmented = chaptersRepo.insertChapter({ seriesSlug: 'image-smoke', chapterNumber: 1 })
  const strips = []
  for (const [stripIndex, offsetY, height, background] of [
    [0, 0, 8000, '#f00000'],
    [1, 8000, 1000, '#0000f0'],
  ] as const) {
    const file = tmpFile('.png')
    await sharp({ create: { width: 800, height, channels: 3, background } })
      .png()
      .toFile(file)
    const asset = await importFile(file, 'generated')
    strips.push({ stripIndex, offsetY, height, width: 800, assetId: asset.id })
  }
  chapterImagesRepo.publishChapterImageSource(segmented.id, { width: 800, height: 9000, revision: 'smoke-strips', strips })
  const legacyFile = tmpFile('.png')
  await sharp({ create: { width: 1200, height: 9000, channels: 3, background: '#00f000' } })
    .png()
    .toFile(legacyFile)
  const legacyAsset = await importFile(legacyFile, 'generated')
  const legacy = chaptersRepo.insertChapter({ seriesSlug: 'image-smoke', chapterNumber: 2, rawImageAssetId: legacyAsset.id })
  const scene = scenesRepo.getOrCreateDefaultScene(segmented.id)
  const panel = panelsRepo.insertPanel({
    chapterId: segmented.id,
    sceneId: scene.id,
    panelIndex: 1,
    bboxX1: 0,
    bboxY1: 3900,
    bboxX2: 800,
    bboxY2: 8100,
    width: 800,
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
  const currentPanel = panelsRepo.getPanel(panel.id)!
  const revision = chapterImageCacheIdentity(segmented.id)!
  const statuses: number[] = []
  for (const band of chapterPreviewBands({ width: 800, height: 9000 })) {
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
  statuses.push((await fetch(badToken)).status)
  statuses.push((await fetch(chapterPreviewUrl(segmented.id, 'stale', 0))).status)
  statuses.push((await fetch(chapterPreviewUrl(segmented.id, revision, 1))).status)
  statuses.push((await fetch(chapterRegionUrl(segmented.id, revision, { left: 0, top: 0, width: -1, height: 1 }))).status)
  // Clamp first: 800 x 30000 asked of a 9000-high chapter is the whole chapter (21.6 MB), under the 64 MiB budget.
  // The 413 itself is the region reader's (tools/checks/chapterImage.check.ts).
  statuses.push((await fetch(chapterRegionUrl(segmented.id, revision, { left: 0, top: 0, width: 800, height: 30000 }))).status)
  assert.deepEqual(statuses, [403, 404, 404, 400, 200])
  const cleaned = await cleanedPanelRaw(currentPanel)
  assert.deepEqual(cleaned, await panelCropRaw(currentPanel, { framed: true }))
  const monitor = await fetch(panelUrl(currentPanel, { framed: true, clean: 'empty-smoke' }))
  assert.equal(monitor.status, 200)
  // removeText is off, so the monitor falls back to the plain framed crop: exactly that cached file.
  assert.deepEqual(Buffer.from(await monitor.arrayBuffer()), fs.readFileSync((await panelCropCachedFile(currentPanel, { framed: true }))!))
  const gallery = await fetch(panelUrl(currentPanel))
  assert.equal(gallery.status, 200)

  win.setSize(1200, 900)
  const drawn = []
  for (const chapter of [segmented, legacy]) {
    const width = chapter.id === legacy.id ? 1200 : 800
    await win.loadURL(`app://./library/chapter?slug=image-smoke&chapter=${chapter.chapterNumber}&stage=chunk`)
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
    const start = await point(win, 200, 3950, width)
    const end = await point(win, 400, 4050, width)
    await drag(win, start, end)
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
  await win.loadURL('app://./library/editor?slug=image-smoke&chapter=1')
  await waitFor(win, 'document.querySelector("[data-chapter-image]")?.clientHeight > 0', 'editor canvas')
  for (const [label, y] of [
    ['above-preview', 3950],
    ['below-preview', 4050],
    ['above-storage', 7950],
    ['below-storage', 8050],
  ] as const) {
    await scrollTo(win, y, 800)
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
  return { httpStatuses: statuses, previewBands: 3, crossStorageRegion: 'exact', cleanedMonitor: 'exact', drawn, facePopups: 4 }
}

async function waitUntil(test: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    if (await test()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out: ${label}`)
}

async function waitFor(win: BrowserWindow, expression: string, label: string) {
  try {
    await waitUntil(async () => Boolean(await win.webContents.executeJavaScript(expression)), label)
  } catch (error) {
    const text = await win.webContents.executeJavaScript('document.body?.innerText?.slice(0, 600) ?? ""').catch(() => '')
    throw new Error(`${error instanceof Error ? error.message : String(error)}; page: ${text}`)
  }
}

async function scrollTo(win: BrowserWindow, y: number, width: number) {
  await win.webContents.executeJavaScript(`(() => {
    const scroll = document.querySelector('[data-chapter-scroll]');
    const page = document.querySelector('[data-chapter-image]');
    scroll.scrollTop = ${y} * page.getBoundingClientRect().width / ${width} - scroll.clientHeight / 2;
  })()`)
  await new Promise((resolve) => setTimeout(resolve, 100))
}

function point(win: BrowserWindow, x: number, y: number, width: number): Promise<{ x: number; y: number }> {
  return win.webContents.executeJavaScript(`(() => {
    const r = document.querySelector('[data-chapter-image]').getBoundingClientRect();
    return {x: Math.round(r.left + ${x} * r.width / ${width}), y: Math.round(r.top + ${y} * r.width / ${width})};
  })()`)
}

function click(win: BrowserWindow, p: { x: number; y: number }) {
  return win.webContents.executeJavaScript(`(() => {
    const target = document.elementFromPoint(${p.x}, ${p.y});
    target?.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: ${p.x}, clientY: ${p.y}, button: 0 }));
  })()`)
}

async function drag(win: BrowserWindow, a: { x: number; y: number }, b: { x: number; y: number }) {
  const move = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }
  const fire = (type: string, point: { x: number; y: number }, buttons: number) =>
    win.webContents.executeJavaScript(`(() => {
    const target = document.querySelector('[data-chapter-image]');
    target.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {
      bubbles: true, clientX: ${point.x}, clientY: ${point.y}, button: 0, buttons: ${buttons}, pointerId: 1, pointerType: 'mouse', isPrimary: true,
    }));
  })()`)
  await fire('pointerdown', a, 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await fire('pointermove', move, 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await fire('pointermove', b, 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await fire('pointerup', b, 0)
}
