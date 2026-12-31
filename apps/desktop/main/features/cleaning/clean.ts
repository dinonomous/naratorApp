import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import sharp from 'sharp'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelBubblesRepo from '~/shared/db/repository/panelBubbles'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as seriesRepo from '~/shared/db/repository/series'
import * as panelRotationsRepo from '~/shared/db/repository/panelRotations'
import { effectiveTrim, panelCropRaw } from '~/shared/media/panelImage'
import { chapterImageCacheIdentity } from '~/shared/media/chapterImageSource'
import { rawInput, rotateRawImage, type RawImage } from '~/shared/media/rawImage'
import { storageDirs } from '~/shared/storage/paths'
import { noteCacheFile } from '~/shared/storage/cache'
import type { Panel, Series } from '~/shared/db/schema'
import { CLEANING } from './cleaning.config'
import { getCleaningPool, runGpuInference } from '~/ml/workerPool'
import { createCleanRequests } from './cleanRequests'
import { readCleanCache } from './cleanCache'

/**
 * The panel's video FRAME with its lettering removed. For the video only: vision, castId and the
 * thumbnail keep the original crop, because the narrator has to read the text.
 *
 * Only the frame is cleaned (the hand trim, else castId's auto frame, else the whole panel): what
 * the frame cuts away never reaches the video, so inpainting it would be wasted. Text-only panels
 * are not cleaned at all, since they never become clips.
 *
 * How: the cleaning worker finds the text with the OCR detector, keeps what castId's bubble and
 * free-text boxes cover plus anything else it is confident about, never a face, and paints it out
 * with LaMa. One path: a flat white bubble and lettering over art go through the same model.
 *
 * Cached as a PNG per (bbox, frame, detector, algorithm version). Same derived-cache rules as
 * panelCropCachedFile: a changed input is a new file name, nothing is invalidated, the folder is
 * regenerable.
 */

export type CleanMode = 'empty'

export interface CleanedPanelResult {
  image: RawImage | null
  /** True only when the cleaned frame had to be made this request (a cache miss). */
  restored: boolean
}

type Cleanable = Pick<Panel, 'keepText' | 'bubblesModel' | 'textOnly'>

/** What this panel gets, or null for the original: series off, opted out in the editor, text-only, or no bubbles detected yet. */
export function cleanMode(panel: Cleanable, series: Pick<Series, 'removeText'> | undefined): CleanMode | null {
  if (panel.keepText || panel.textOnly || !panel.bubblesModel) return null
  return series?.removeText === 'empty' ? 'empty' : null
}

/** Changes whenever the cleaned pixels would — the editor's panel URL carries it as a cache-buster. */
export function cleanKey(panel: Cleanable, series: Pick<Series, 'removeText'> | undefined): string {
  const mode = cleanMode(panel, series)
  return mode ? `${mode}-${panel.bubblesModel}-v${CLEANING.version}` : ''
}

function seriesOf(panel: Panel): Series | undefined {
  const slug = chaptersRepo.getChapter(panel.chapterId)?.seriesSlug
  return slug ? seriesRepo.getSeries(slug) : undefined
}

/** The video's pixels for this panel: its frame, cleaned when the series asks for it, otherwise exactly panelCropRaw({ framed }). */
export async function cleanedPanelRaw(panel: Panel, signal?: AbortSignal): Promise<RawImage | null> {
  return (await cleanedPanelRawWithStatus(panel, signal)).image
}

/** The same, saying whether cleaning actually ran (the clean stage and the render count cache misses). */
export async function cleanedPanelRawWithStatus(panel: Panel, signal?: AbortSignal): Promise<CleanedPanelResult> {
  return (await cleanedFrame(panel, signal)) ?? { image: await panelCropRaw(panel, { framed: true, signal }), restored: false }
}

/**
 * The editor monitor's JPEG of the cleaned frame, or null when there is none to show: the panel
 * isn't cleaned, or the request is for the unframed panel (the media server then serves the plain
 * crop). Injected into shared/storage/server.ts.
 */
export async function cleanedPanelCachedFile(panel: Panel, opts: { framed?: boolean } = {}): Promise<string | null> {
  const key = cleanKey(panel, seriesOf(panel))
  if (!key || !opts.framed) return null
  const revision = chapterImageCacheIdentity(panel.chapterId)
  const turns = panelRotationsRepo.getForPanel(panel.id)
  const jpgPath = cachePath(panel, key, '.jpg', revision, turns)
  if (fs.existsSync(jpgPath)) {
    void noteCacheFile(jpgPath, 'clean-panel')
    return jpgPath
  }

  const img = await cleanedPanelRaw(panel)
  if (!img) return null
  const turned = turns ? rotateRawImage(img, turns) : img
  assertUnchanged(panel, revision)
  await writeAtomic(jpgPath, (tmp) => sharp(turned.data, rawInput(turned)).jpeg({ quality: 90 }).toFile(tmp))
  void noteCacheFile(jpgPath, 'clean-panel')
  return jpgPath
}

/** The cleaned frame from the cache, or made now. Null when this panel is not cleaned or cannot be cropped. */
const cleanRequests = createCleanRequests<{ image: RawImage; restored: boolean } | null>()

async function cleanedFrame(panel: Panel, signal?: AbortSignal): Promise<{ image: RawImage; restored: boolean } | null> {
  const key = cleanKey(panel, seriesOf(panel))
  if (!key) return null
  const revision = chapterImageCacheIdentity(panel.chapterId)
  const pngPath = cachePath(panel, key, '.png', revision)
  return cleanRequests(pngPath, (sharedSignal) => makeCleanedFrame(panel, revision, pngPath, sharedSignal), signal)
}

async function makeCleanedFrame(
  panel: Panel,
  revision: ReturnType<typeof chapterImageCacheIdentity>,
  pngPath: string,
  signal: AbortSignal,
): Promise<{ image: RawImage; restored: boolean } | null> {
  signal.throwIfAborted()
  if (fs.existsSync(pngPath)) {
    const image = await readCleanCache(pngPath)
    if (image) {
      void noteCacheFile(pngPath, 'clean-panel')
      assertUnchanged(panel, revision)
      return { image, restored: false }
    }
  }

  const img = await panelCropRaw(panel, { framed: true, signal })
  if (!img) return null
  assertUnchanged(panel, revision)
  // castId's boxes are in full-panel pixels; the worker is handed the frame.
  const inFrame = boxesInFrame(panel, img)
  const boxes = panelBubblesRepo.listByPanelIds([panel.id]).get(panel.id) ?? []
  const cleaned = await runGpuInference<Uint8Array>(
    getCleaningPool(),
    {
      image: img,
      bubbles: inFrame(boxes.filter((b) => b.kind === 'bubble')),
      freeText: inFrame(boxes.filter((b) => b.kind === 'text_free')),
      faces: inFrame(panelFacesRepo.listByPanel(panel.id)),
    },
    signal,
  )
  // Back from the worker as a structured-cloned Uint8Array; RawImage consumers copy out of a Buffer.
  img.data = Buffer.from(cleaned.buffer, cleaned.byteOffset, cleaned.byteLength)

  signal.throwIfAborted()
  assertUnchanged(panel, revision)
  await writeAtomic(pngPath, (tmp) => sharp(img.data, rawInput(img)).png().toFile(tmp))
  void noteCacheFile(pngPath, 'clean-panel')
  return { image: img, restored: true }
}

interface Box {
  x1: number
  y1: number
  x2: number
  y2: number
}

/** Moves full-panel boxes into the frame's pixel space, cut to the frame; boxes wholly outside it are dropped. */
function boxesInFrame(panel: Panel, frame: RawImage): (boxes: Box[]) => Box[] {
  const trim = effectiveTrim(panel)
  // The full crop starts at the bbox clamped to the strip; so does the frame, plus the trim.
  const left = trim && panel.bboxX1 !== null ? Math.max(0, panel.bboxX1 + trim[0]) - Math.max(0, panel.bboxX1) : 0
  const top = trim && panel.bboxY1 !== null ? Math.max(0, panel.bboxY1 + trim[1]) - Math.max(0, panel.bboxY1) : 0
  return (boxes) =>
    boxes
      .map((b) => ({
        x1: Math.max(0, b.x1 - left),
        y1: Math.max(0, b.y1 - top),
        x2: Math.min(frame.width, b.x2 - left),
        y2: Math.min(frame.height, b.y2 - top),
      }))
      .filter((b) => b.x2 > b.x1 && b.y2 > b.y1)
}

/** A re-pulled chapter image mid-clean would cache pixels under the wrong name. */
function assertUnchanged(panel: Panel, revision: string | null): void {
  if (chapterImageCacheIdentity(panel.chapterId) !== revision) throw new Error('Chapter image changed while cleaning; retry the request')
}

function cachePath(panel: Panel, key: string, suffix: string, revision: string | null, turns = 0): string {
  if (!revision) throw new Error(`Chapter ${panel.chapterId} has no raw image`)
  const box = `${panel.bboxX1}-${panel.bboxY1}-${panel.bboxX2}-${panel.bboxY2}`
  const frame = effectiveTrim(panel)?.join('-') ?? 'full'
  const rot = turns ? `_r${turns}` : ''
  return path.join(storageDirs().cache, 'clean', `${panel.id}_${revision}_${box}_f${frame}${rot}_${key.replace(/[^\w.-]/g, '_')}${suffix}`)
}

async function writeAtomic(target: string, write: (tmp: string) => Promise<unknown>): Promise<void> {
  await fsp.mkdir(path.dirname(target), { recursive: true })
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2)}.part` // two monitor requests may race
  await write(tmp)
  await fsp.rename(tmp, target)
}
