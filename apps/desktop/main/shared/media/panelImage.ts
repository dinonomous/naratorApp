import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import { randomUUID } from 'crypto'
import * as panelsRepo from '../db/repository/panels'
import { tmpFile } from '../storage'
import { storageDirs } from '../storage/paths'
import { noteCacheFile } from '../storage/cache'
import { rawInput, type RawImage } from './rawImage'
import { openChapterImage, chapterImageCacheIdentity } from './chapterImageSource'
import { CHAPTER_IMAGE_BYTES, type ChapterImageSource, type PixelRect } from './chapterImage'
import type { Panel } from '../db/schema'

/**
 * Panels have no stored image file — `panels.bbox*` + the chapter's raw image
 * are the source of truth, and the crop is cut live here. Every consumer
 * (vision, video clips, thumbnail reference, the gallery over http)
 * goes through this, so a bbox edit is instantly reflected everywhere with no
 * re-crop/invalidate step. The chapter source reconstructs crops across storage strips.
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

/** One panel as PNG bytes. For one-off consumers; a whole-chapter loop wants `openChapter` instead. */
export async function panelCropBuffer(panel: Panel): Promise<Buffer | null> {
  const raw = await panelCropRaw(panel)
  return raw ? sharp(raw.data, rawInput(raw)).png().toBuffer() : null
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
export async function panelCropRaw(panel: Panel, opts: { framed?: boolean; signal?: AbortSignal } = {}): Promise<RawImage | null> {
  const source = await openChapterImage(panel.chapterId)
  if (!source) return null
  try {
    const window = cropWindow(panel, source.width, source.height, opts.framed)
    return window ? await source.readRegion(window, opts.signal) : null
  } finally {
    source.close()
  }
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

/** A chapter session with bounded, asynchronous panel crops. */
export interface ChapterImage {
  panels: Panel[]
  /** Decoded pixels for one panel, or null if its bbox is missing/degenerate. */
  crop(panel: Panel): Promise<RawImage | null>
  /** Same crop as PNG bytes, for the callers that still need an encoded image (LLM/vision input). */
  png(panel: Panel): Promise<Buffer | null>
  close(): void
}

/** Opens metadata only; decoded strips are shared by the region reader's bounded cache. */
export async function openChapter(chapterId: number, signal?: AbortSignal): Promise<ChapterImage | null> {
  const source = await openChapterImage(chapterId)
  if (!source) return null
  const panels = panelsRepo.listPanelsByChapter(chapterId).sort((a, b) => a.panelIndex - b.panelIndex)
  let closed = false
  const cropOf = async (panel: Panel): Promise<RawImage | null> => {
    if (closed) throw new Error('ChapterImage used after close()')
    if (panel.chapterId !== chapterId) throw new Error('Panel belongs to a different chapter image')
    const window = cropWindow(panel, source.width, source.height)
    return window ? source.readRegion(window, signal) : null
  }

  return {
    panels,
    crop: cropOf,
    async png(panel) {
      const raw = await cropOf(panel)
      return raw ? sharp(raw.data, rawInput(raw)).png().toBuffer() : null
    },
    close() {
      closed = true
      source.close()
    },
  }
}

/** Gallery JPEG quality. Display only — every model path uses the PNG crops above. */
const GALLERY_JPEG_QUALITY = 82

/** Bounds simultaneous JPEG encoders in addition to the region reader's crop budget. */
const MAX_CONCURRENT_CROPS = 2
let inFlight = 0
const waiting: (() => void)[] = []

async function withCropSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_CONCURRENT_CROPS) await new Promise<void>((resolve) => waiting.push(resolve))
  else inFlight++
  try {
    return await fn()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else inFlight--
  }
}

/**
 * The panel picture the GALLERY loads, cached on disk as JPEG.
 *
 * Same bytes-live-in-the-raw-image rule as everything else here — this is a
 * derived cache under `storage/cache/`, safe to delete at any time.
 *
 * Keyed by source revision, panel id AND bbox (AND the effective trim, when `framed` is requested), so a
 * corrected box is a different file and no invalidation step is needed (the
 * stale one is simply never asked for again; the cache dir is regenerable and
 * swept by nothing, same as `thumbs/`).
 *
 * `framed: true` is the editor's program monitor asking for the same crop the
 * video render uses — see `panelCropRaw`. With no trimBbox set it resolves to
 * the same window (and thus the same cache file) as the unframed call.
 */
export async function panelCropCachedFile(panel: Panel, opts: { framed?: boolean } = {}): Promise<string | null> {
  const source = await openChapterImage(panel.chapterId)
  if (!source) return null
  try {
    const revision = chapterImageCacheIdentity(source)!
    const trim = opts.framed ? effectiveTrim(panel) : null
    const box = `${panel.bboxX1}-${panel.bboxY1}-${panel.bboxX2}-${panel.bboxY2}${trim ? `_f${trim.join('-')}` : ''}`
    const cachePath = path.join(storageDirs().cache, 'panels', `${panel.id}_${revision}_${box}.jpg`)
    if (fs.existsSync(cachePath)) {
      void noteCacheFile(cachePath, 'panel-crop')
      return cachePath
    }

    return await withCropSlot(async () => {
      // Another request may have written it while this one queued.
      if (fs.existsSync(cachePath)) {
        void noteCacheFile(cachePath, 'panel-crop')
        return cachePath
      }
      const window = cropWindow(panel, source.width, source.height, opts.framed)
      if (!window) return null
      const image = await source.readRegion(window)
      if (!image) return null

      await fsp.mkdir(path.dirname(cachePath), { recursive: true })
      const tmpPath = `${cachePath}.${randomUUID()}.part`
      try {
        await sharp(image.data, rawInput(image)).jpeg({ quality: GALLERY_JPEG_QUALITY }).toFile(tmpPath)
        await fsp.rename(tmpPath, cachePath)
      } finally {
        await fsp.rm(tmpPath, { force: true })
      }
      void noteCacheFile(cachePath, 'panel-crop')
      return cachePath
    })
  } finally {
    source.close()
  }
}

const PREVIEW_MAX_WIDTH = 600

export function chapterPreviewBands(source: Pick<ChapterImageSource, 'width' | 'height'>): Array<{ top: number; height: number }> {
  const bandHeight = Math.min(4000, Math.floor(CHAPTER_IMAGE_BYTES / (source.width * 3)))
  if (
    !Number.isSafeInteger(source.width) ||
    source.width <= 0 ||
    !Number.isSafeInteger(source.height) ||
    source.height <= 0 ||
    bandHeight < 1
  ) {
    throw new Error('Invalid chapter preview dimensions')
  }
  const bands = []
  for (let top = 0; top < source.height; top += bandHeight) bands.push({ top, height: Math.min(bandHeight, source.height - top) })
  return bands
}

export async function chapterPreviewBandFile(
  chapterId: number,
  top: number,
  expectedRevision: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const source = await openChapterImage(chapterId)
  if (!source) return null
  try {
    const revision = chapterImageCacheIdentity(source)!
    if (revision !== expectedRevision) return null
    const band = chapterPreviewBands(source).find((b) => b.top === top)
    if (!band) return null
    const cachePath = path.join(storageDirs().cache, 'preview-bands', `${revision}_${band.top}_${band.height}.jpg`)
    if (fs.existsSync(cachePath)) {
      void noteCacheFile(cachePath, 'preview')
      return cachePath
    }
    return await withCropSlot(async () => {
      if (fs.existsSync(cachePath)) {
        void noteCacheFile(cachePath, 'preview')
        return cachePath
      }
      const raw = await source.readRegion({ left: 0, top: band.top, width: source.width, height: band.height }, signal)
      if (!raw) return null
      await fsp.mkdir(path.dirname(cachePath), { recursive: true })
      const partial = `${cachePath}.${randomUUID()}.part`
      try {
        await sharp(raw.data, rawInput(raw))
          .resize({ width: PREVIEW_MAX_WIDTH, withoutEnlargement: true })
          .jpeg({ quality: GALLERY_JPEG_QUALITY })
          .toFile(partial)
        signal?.throwIfAborted()
        await fsp.rename(partial, cachePath)
      } finally {
        await fsp.rm(partial, { force: true })
      }
      void noteCacheFile(cachePath, 'preview')
      return cachePath
    })
  } finally {
    source.close()
  }
}

export async function chapterRegionBuffer(
  chapterId: number,
  rect: PixelRect,
  expectedRevision: string,
  signal?: AbortSignal,
): Promise<Buffer | null> {
  const source = await openChapterImage(chapterId)
  if (!source) return null
  try {
    if (chapterImageCacheIdentity(source) !== expectedRevision) return null
    const image = await source.readRegion(rect, signal)
    return image ? sharp(image.data, rawInput(image)).png().toBuffer() : null
  } finally {
    source.close()
  }
}

/** True pixel size of a chapter's raw image — the space every stored bbox is in. */
export async function chapterRawSize(chapterId: number): Promise<{ width: number; height: number } | null> {
  const source = await openChapterImage(chapterId)
  if (!source) return null
  try {
    return { width: source.width, height: source.height }
  } finally {
    source.close()
  }
}
