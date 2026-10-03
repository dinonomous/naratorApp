import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import * as chaptersRepo from '../db/repository/chapters'
import * as panelsRepo from '../db/repository/panels'
import { resolvePath, tmpFile } from '../storage'
import { storageDirs } from '../storage/paths'
import { cropRaw, decodeImage, rawInput, type RawImage } from './rawImage'
import type { Panel } from '../db/schema'

/**
 * Panels have no stored image file — `panels.bbox*` + the chapter's raw image
 * are the source of truth, and the crop is cut live here. Every consumer
 * (vision, video clips, thumbnail reference, the gallery over http)
 * goes through this, so a bbox edit is instantly reflected everywhere with no
 * re-crop/invalidate step, and one webtoon strip costs one file on disk
 * instead of one plus a PNG per panel.
 */

/** `panels.trimBbox` / `autoTrimBbox` are JSON `[x1,y1,x2,y2]` in the panel crop's own pixel space. */
export function parseTrimBbox(json: string | null): [number, number, number, number] | null {
  if (!json) return null
  try {
    const box = JSON.parse(json)
    return Array.isArray(box) && box.length === 4 ? (box as [number, number, number, number]) : null
  } catch {
    return null
  }
}

/**
 * The video frame: the hand trim when there is one, else the auto frame (`autoTrimBbox`), else null (full
 * panel). A hand trim always wins, and an auto frame never overwrites it.
 */
export function effectiveTrim(panel: Pick<Panel, 'trimBbox' | 'autoTrimBbox'>): [number, number, number, number] | null {
  return parseTrimBbox(panel.trimBbox) ?? parseTrimBbox(panel.autoTrimBbox)
}

/**
 * Panel bbox clamped to the raw image — stored boxes come from YOLO/gap
 * detection (and manual edits) and can overshoot an edge.
 *
 * `framed: true` insets the window further by the panel's effective trim (see `effectiveTrim`)
 * when one is set. With no trim set,
 * `[tx1,ty1,tx2,ty2]` defaults to the full crop, which reduces to exactly
 * today's window — so every existing (unframed) caller is unaffected.
 */
function cropWindow(panel: Panel, imgWidth: number, imgHeight: number, framed = false) {
  const { bboxX1, bboxY1, bboxX2, bboxY2 } = panel
  if (bboxX1 === null || bboxY1 === null || bboxX2 === null || bboxY2 === null) return null

  const trim = framed ? effectiveTrim(panel) : null
  const [tx1, ty1, tx2, ty2] = trim ?? [0, 0, bboxX2 - bboxX1, bboxY2 - bboxY1]

  const left = Math.max(0, bboxX1 + tx1)
  const top = Math.max(0, bboxY1 + ty1)
  const width = Math.min(imgWidth, bboxX1 + tx2) - left
  const height = Math.min(imgHeight, bboxY1 + ty2) - top
  return width > 0 && height > 0 ? { left, top, width, height } : null
}

function rawImagePath(chapterId: number): string | null {
  const assetId = chaptersRepo.getChapter(chapterId)?.rawImageAssetId
  return assetId ? resolvePath(assetId) : null
}

/** One panel as PNG bytes. For one-off consumers; a whole-chapter loop wants `openChapter` instead. */
export async function panelCropBuffer(panel: Panel): Promise<Buffer | null> {
  const path = rawImagePath(panel.chapterId)
  if (!path) return null

  const meta = await sharp(path).metadata()
  const window = cropWindow(panel, meta.width ?? 0, meta.height ?? 0)
  if (!window) return null

  return sharp(path).extract(window).png().toBuffer()
}

/**
 * One panel as decoded pixels, cropped during the decode. What the cast models
 * want; no codec round-trip.
 *
 * `framed: true` is the video stage's crop — the panel's trimBbox instead of
 * its full bbox — so bubbles/dead space don't end up on screen. Every other
 * caller (cast, and the default here) keeps the full panel: narration and
 * face matching need the bubbles, and `panel_faces` coordinates are relative
 * to the full crop.
 */
export async function panelCropRaw(panel: Panel, opts: { framed?: boolean } = {}): Promise<RawImage | null> {
  const path = rawImagePath(panel.chapterId)
  if (!path) return null

  const meta = await sharp(path).metadata()
  const window = cropWindow(panel, meta.width ?? 0, meta.height ?? 0, opts.framed)
  return window ? decodeImage(path, window) : null
}

/**
 * Same crop as a scratch file, for the consumers that need a real path (the
 * ffmpeg). Scratch, not cache — the caller deletes it when done,
 * and `cleanupTmp()` catches whatever a crash leaves behind.
 */
export async function panelCropFile(panel: Panel): Promise<string | null> {
  const buf = await panelCropBuffer(panel)
  if (!buf) return null
  const path = tmpFile('.png')
  await fsp.writeFile(path, buf)
  return path
}

/** Every panel of one chapter, cut from a single decode. */
export interface ChapterImage {
  panels: Panel[]
  /** Decoded pixels for one panel, or null if its bbox is missing/degenerate. */
  crop(panel: Panel): RawImage | null
  /** Same crop as PNG bytes, for the callers that still need an encoded image (LLM/vision input). */
  png(panel: Panel): Promise<Buffer | null>
  close(): void
}

/**
 * Opens a chapter's raw strip once for a pass over all of its panels.
 *
 * `panelCropBuffer` re-reads and re-decodes the whole strip per call, and a
 * webtoon chapter is one very tall PNG — decoding it stops only when it reaches
 * the panel, so cost grows with how far down the panel sits. Measured on a
 * 720x104885 chapter: 31ms for the third panel, 362ms for the last, ~23s to
 * walk all 92. One decode plus 92 memcpys is 0.9s.
 *
 * ponytail: the price is holding the decoded strip in memory — width x height x
 * 3, which was 226MB for that chapter. Bounded by one chapter and freed by
 * `close()`, so callers must scope it to a single pass (`try/finally`). If
 * chapters ever get long enough for that to hurt, the upgrade is a banded
 * decode over panels in y-order, not a return to per-panel decoding.
 */
export async function openChapter(chapterId: number): Promise<ChapterImage | null> {
  const path = rawImagePath(chapterId)
  if (!path) return null

  let image: RawImage | null = await decodeImage(path)
  const panels = panelsRepo.listPanelsByChapter(chapterId).sort((a, b) => a.panelIndex - b.panelIndex)

  const cropOf = (panel: Panel): RawImage | null => {
    if (!image) throw new Error('ChapterImage used after close()')
    const window = cropWindow(panel, image.width, image.height)
    return window ? cropRaw(image, window) : null
  }

  return {
    panels,
    crop: cropOf,
    async png(panel) {
      const raw = cropOf(panel)
      return raw ? sharp(raw.data, rawInput(raw)).png().toBuffer() : null
    },
    close() {
      image = null
    },
  }
}

/** Gallery JPEG quality. Display only — every model path uses the PNG crops above. */
const GALLERY_JPEG_QUALITY = 82

/**
 * At most this many strip decodes at once.
 *
 * A chapter page asks for every visible panel at the same time, and each miss
 * decodes the WHOLE raw strip (see openChapter's numbers). Unbounded, 20 of
 * those run at once, each holding hundreds of MB and all of them fighting the
 * TTS pool for cores — which is exactly the 5-10s first paint. Two at a time is
 * barely slower per image and stops the pile-up.
 */
const MAX_CONCURRENT_CROPS = 2
let inFlight = 0
const waiting: (() => void)[] = []

async function withCropSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_CONCURRENT_CROPS) await new Promise<void>((resolve) => waiting.push(resolve))
  inFlight++
  try {
    return await fn()
  } finally {
    inFlight--
    waiting.shift()?.()
  }
}

/**
 * The panel picture the GALLERY loads, cached on disk as JPEG.
 *
 * Same bytes-live-in-the-raw-image rule as everything else here — this is a
 * derived cache under `storage/cache/`, safe to delete at any time — but the
 * live crop is far too expensive to repeat per page view: it re-decodes a
 * ~100k-pixel-tall PNG every request, and the browser asks for dozens at once.
 *
 * Keyed by panel id AND bbox (AND trimBbox, when `framed` is requested), so a
 * corrected box is a different file and no invalidation step is needed (the
 * stale one is simply never asked for again; the cache dir is regenerable and
 * swept by nothing, same as `thumbs/`).
 *
 * `framed: true` is the editor's program monitor asking for the same crop the
 * video render uses — see `panelCropRaw`. With no trimBbox set it resolves to
 * the same window (and thus the same cache file) as the unframed call.
 */
export async function panelCropCachedFile(panel: Panel, opts: { framed?: boolean } = {}): Promise<string | null> {
  const trim = opts.framed ? effectiveTrim(panel) : null
  const box = `${panel.bboxX1}-${panel.bboxY1}-${panel.bboxX2}-${panel.bboxY2}${trim ? `_f${trim.join('-')}` : ''}`
  const cachePath = path.join(storageDirs().cache, 'panels', `${panel.id}_${box}.jpg`)
  if (fs.existsSync(cachePath)) return cachePath

  return withCropSlot(async () => {
    // Another request may have written it while this one queued.
    if (fs.existsSync(cachePath)) return cachePath

    const imagePath = rawImagePath(panel.chapterId)
    if (!imagePath) return null
    const meta = await sharp(imagePath, { limitInputPixels: false }).metadata()
    const window = cropWindow(panel, meta.width ?? 0, meta.height ?? 0, opts.framed)
    if (!window) return null

    await fsp.mkdir(path.dirname(cachePath), { recursive: true })
    const tmpPath = `${cachePath}.${process.pid}.part`
    await sharp(imagePath, { limitInputPixels: false })
      .extract(window)
      .jpeg({ quality: GALLERY_JPEG_QUALITY })
      .toFile(tmpPath)
    await fsp.rename(tmpPath, cachePath)
    return cachePath
  })
}

/**
 * A downscaled copy of a chapter's raw strip, for the bbox canvas.
 *
 * The canvas draws boxes over the whole chapter at ~400px wide, but was handed
 * the original: a 720x104885 PNG is ~300MB of pixels for the renderer to decode
 * before anything appears. Capping the long side turns that into a JPEG the
 * browser decodes in a moment.
 *
 * Panel bboxes are NOT rescaled — they stay in raw-image coordinates, and the
 * canvas is told the true size separately (`chapters.get`'s rawWidth/rawHeight),
 * so what it writes back on a drag is still in the space every consumer reads.
 */
/**
 * Width only — a webtoon strip is ~720 x 100,000, so capping the LONG side
 * would leave a 55px-wide ribbon. The canvas is ~400px wide on screen, and the
 * drag precision the user actually gets is set by that, not by the source: at
 * 600 the preview is still sharper than the pane it is drawn in, and it is a
 * third of the pixels to decode.
 */
const PREVIEW_MAX_WIDTH = 600
/**
 * libvips refuses a JPEG dimension past 65500, and a webtoon chapter is a single
 * strip 100k+ pixels tall: 800x131863 scaled to 600 wide is still 98897 tall,
 * so sharp threw, the route 404'd, and the canvas silently fell back to the
 * 65MB raw PNG — which Chromium then refused to decode. Capping HEIGHT as well
 * (fit: inside keeps the aspect ratio) is what makes the encode legal; the
 * tallest chapters just come out narrower than PREVIEW_MAX_WIDTH. Geometry is
 * unaffected either way — bboxes stay in raw coordinates and natSize comes from
 * chapterRawSize(), never from the preview's own pixels.
 */
const PREVIEW_MAX_HEIGHT = 65500

export async function chapterPreviewFile(chapterId: number): Promise<string | null> {
  const imagePath = rawImagePath(chapterId)
  if (!imagePath) return null

  const assetId = chaptersRepo.getChapter(chapterId)?.rawImageAssetId
  const cachePath = path.join(storageDirs().cache, 'previews', `${assetId}.jpg`)
  if (fs.existsSync(cachePath)) return cachePath

  return withCropSlot(async () => {
    if (fs.existsSync(cachePath)) return cachePath
    await fsp.mkdir(path.dirname(cachePath), { recursive: true })
    const tmpPath = `${cachePath}.${process.pid}.part`
    await sharp(imagePath, { limitInputPixels: false })
      .resize({
        width: PREVIEW_MAX_WIDTH,
        height: PREVIEW_MAX_HEIGHT,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .jpeg({ quality: GALLERY_JPEG_QUALITY })
      .toFile(tmpPath)
    await fsp.rename(tmpPath, cachePath)
    return cachePath
  })
}

/** True pixel size of a chapter's raw image — the space every stored bbox is in. */
export async function chapterRawSize(chapterId: number): Promise<{ width: number; height: number } | null> {
  const imagePath = rawImagePath(chapterId)
  if (!imagePath) return null
  const meta = await sharp(imagePath, { limitInputPixels: false }).metadata()
  return meta.width && meta.height ? { width: meta.width, height: meta.height } : null
}
