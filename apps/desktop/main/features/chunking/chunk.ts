import sharp from 'sharp'
import { getYoloPool } from '~/ml/workerPool'
import { chunkerConfig } from '~/core/config'
import { globalNms, findGaps, type Box, type RawBox, type ScoredBox } from '~/shared/media/panelGeometry'
import { decodeImage } from '~/shared/media/rawImage'
import { clearPanelResults } from '~/features/library/chapterMaintenance'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as scenesRepo from '~/shared/db/repository/scenes'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as jobsRepo from '~/shared/db/repository/jobs'
import { resolvePath } from '~/shared/storage'

/**
 * Ultralytics' own default per-window NMS threshold — the
 * `_model(window, conf=cfg.YOLO_CONF, imgsz=cfg.YOLO_IMGSZ)` never overrides
 * `iou`, so it uses this library default. Not in `chunkerConfig` because it's
 * not this app's tuning knob — it belongs to ultralytics' own defaults that
 * we have to reproduce explicitly, since we call the raw ONNX graph.
 */
const ULTRALYTICS_DEFAULT_IOU = 0.7

/** */
async function slidingWindowDetect(
  imagePath: string,
  imgWidth: number,
  imgHeight: number,
  options: { signal?: AbortSignal; onProgress?: (current: number, total: number, message?: string) => void } = {},
): Promise<RawBox[]> {
  const pool = getYoloPool()
  const windowH = chunkerConfig.yoloWindowHeight
  const stride = chunkerConfig.yoloStride
  const edgeMargin = chunkerConfig.edgeClipMargin
  const rawBoxes: RawBox[] = []

  let y = 0
  while (y < imgHeight) {
    if (options.signal?.aborted) throw new Error('cancelled')
    const yEnd = Math.min(y + windowH, imgHeight)
    const winH = yEnd - y
    if (winH < 64) break

    // Pixels scanned, not panels found — the panel count doesn't exist until
    // the sweep is over, and this loop IS the minutes the stage takes.
    options.onProgress?.(y, imgHeight, `scanning ${Math.round((y / imgHeight) * 100)}%`)

    const image = await decodeImage(imagePath, { left: 0, top: y, width: imgWidth, height: winH })
    const survivors: ScoredBox[] = await pool.run({
      image,
      imgsz: chunkerConfig.yoloImgsz,
      confThresh: chunkerConfig.yoloConf,
      iouThresh: ULTRALYTICS_DEFAULT_IOU,
    })

    for (const box of survivors) {
      const y1Global = box.y1 + y
      const y2Global = box.y2 + y
      if (y2Global - y1Global < chunkerConfig.minPanelHeight) continue

      const touchesTop = box.y1 <= edgeMargin
      const touchesBot = box.y2 >= winH - edgeMargin
      const clippedTop = touchesTop && y > 0
      const clippedBot = touchesBot && yEnd < imgHeight

      rawBoxes.push({
        x1: Math.trunc(box.x1),
        y1: Math.trunc(y1Global),
        x2: Math.trunc(box.x2),
        y2: Math.trunc(y2Global),
        conf: box.conf,
        edgeClipped: clippedTop || clippedBot,
      })
    }

    if (yEnd === imgHeight) break
    y += stride
  }

  return rawBoxes
}

/** Per-row grayscale stddev of an image strip — `numpy.std(gray, axis=1)`'s equivalent via sharp raw pixel access. */
async function computeRowStd(imagePath: string, imgWidth: number, yStart: number, yEnd: number): Promise<Float64Array> {
  const stripH = yEnd - yStart
  const { data } = await sharp(imagePath)
    .extract({ left: 0, top: yStart, width: imgWidth, height: stripH })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const rowStd = new Float64Array(stripH)
  for (let y = 0; y < stripH; y++) {
    let sum = 0
    for (let x = 0; x < imgWidth; x++) sum += data[y * imgWidth + x]
    const mean = sum / imgWidth
    let sqSum = 0
    for (let x = 0; x < imgWidth; x++) {
      const d = data[y * imgWidth + x] - mean
      sqSum += d * d
    }
    rowStd[y] = Math.sqrt(sqSum / imgWidth)
  }
  return rowStd
}

/** */
async function gapSplitRegion(imagePath: string, imgWidth: number, yStart: number, yEnd: number): Promise<Box[]> {
  const rowStd = await computeRowStd(imagePath, imgWidth, yStart, yEnd)
  const gaps = findGaps(rowStd, chunkerConfig.gapRowStdThresh, chunkerConfig.minGapHeight)

  if (gaps.length === 0) return [{ x1: 0, y1: yStart, x2: imgWidth, y2: yEnd }]

  const panels: Box[] = []
  let prevEnd = 0
  for (const [gapStart, gapEnd] of gaps) {
    if (gapStart > prevEnd) {
      const y1 = yStart + prevEnd
      const y2 = yStart + gapStart
      if (y2 - y1 >= chunkerConfig.minPanelHeight) panels.push({ x1: 0, y1, x2: imgWidth, y2 })
    }
    prevEnd = gapEnd
  }
  const stripH = yEnd - yStart
  if (stripH > prevEnd) {
    const y1 = yStart + prevEnd
    const y2 = yEnd
    if (y2 - y1 >= chunkerConfig.minPanelHeight) panels.push({ x1: 0, y1, x2: imgWidth, y2 })
  }
  return panels
}

/** */
async function fillUncoveredRegions(
  imagePath: string,
  imgWidth: number,
  imgHeight: number,
  panels: Box[],
): Promise<Box[]> {
  if (panels.length === 0) {
    return gapSplitRegion(imagePath, imgWidth, 0, imgHeight)
  }

  const sorted = [...panels].sort((a, b) => a.y1 - b.y1)
  const uncovered: [number, number][] = []
  let prevY2 = 0
  for (const p of sorted) {
    if (p.y1 > prevY2 + chunkerConfig.minUncoveredHeight) uncovered.push([prevY2, p.y1])
    prevY2 = Math.max(prevY2, p.y2)
  }
  if (imgHeight > prevY2 + chunkerConfig.minUncoveredHeight) uncovered.push([prevY2, imgHeight])

  if (uncovered.length === 0) return panels

  const extraPanels: Box[] = []
  for (const [yStart, yEnd] of uncovered) {
    extraPanels.push(...(await gapSplitRegion(imagePath, imgWidth, yStart, yEnd)))
  }
  return [...panels, ...extraPanels]
}

/** Sliding window → global NMS → gap fallback → reading order. */
export async function detectPanels(
  imagePath: string,
  options: { signal?: AbortSignal; onProgress?: (current: number, total: number, message?: string) => void } = {},
): Promise<{ panels: Box[]; width: number; height: number }> {
  const meta = await sharp(imagePath).metadata()
  const width = meta.width ?? 0
  const height = meta.height ?? 0

  const rawBoxes = await slidingWindowDetect(imagePath, width, height, options)
  let panels = globalNms(rawBoxes, chunkerConfig.yoloIosThresh, chunkerConfig.yoloIouThresh)
  panels = await fillUncoveredRegions(imagePath, width, height, panels)

  if (panels.length === 0) throw new Error('No panels detected.')

  panels.sort((a, b) => a.y1 - b.y1)
  return { panels, width, height }
}

/** Deletes existing panels (+ their results) for a chapter being re-chunked. */
async function clearExistingPanels(chapterId: number): Promise<void> {
  for (const panel of panelsRepo.listPanelsByChapter(chapterId)) {
    await clearPanelResults(panel.id)
    panelsRepo.deletePanel(panel.id)
  }
}

/**
 * The chunk stage — deliberately not part of `STAGE_ORDER`/`runChapterPipeline()`.
 * Detects panels and registers `panels` rows (1-indexed), bboxes only, no crop
 * files: the image bytes
 * are already in the chapter's raw image, cut live by
 * `panelImage.ts::panelCropBuffer` wherever a panel picture is needed.
 */
export async function runChunkStage(
  seriesSlug: string,
  chapterNumber: number,
  options: {
    signal?: AbortSignal
    onProgress?: (current: number, total: number, message?: string) => void
  } = {},
): Promise<{ panelCount: number }> {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) throw new Error(`No such chapter: ${seriesSlug} #${chapterNumber}`)
  if (!chapter.rawImageAssetId) {
    throw new Error(`Chapter has no raw image to chunk: ${seriesSlug} #${chapterNumber}`)
  }
  const rawImagePath = resolvePath(chapter.rawImageAssetId)
  if (!rawImagePath) throw new Error(`Raw image asset missing on disk: ${chapter.rawImageAssetId}`)

  const job = jobsRepo.createJob({ type: 'chunk', entityType: 'chapter', entityId: String(chapter.id) })
  jobsRepo.markRunning(job.id)

  try {
    // Re-chunking invalidates downstream work.
    if (chapter.panelCount > 0) {
      await clearExistingPanels(chapter.id)
    }

    const { panels, width: imgWidth, height: imgHeight } = await detectPanels(rawImagePath, options)
    const scene = scenesRepo.getOrCreateDefaultScene(chapter.id)

    const newPanels = []
    for (let i = 0; i < panels.length; i++) {
      const box = panels[i]
      // Decoded/merged boxes aren't guaranteed to stay within the image —
      // model output can overshoot by a pixel or two near an edge, and
      // gap-detector regions/global_nms merges can too. Clamp at write time so
      // every later live crop starts from an in-bounds box.
      const x1 = Math.max(0, box.x1)
      const y1 = Math.max(0, box.y1)
      const x2 = Math.min(imgWidth, box.x2)
      const y2 = Math.min(imgHeight, box.y2)

      newPanels.push({
        chapterId: chapter.id,
        sceneId: scene.id,
        panelIndex: i + 1,
        bboxX1: x1,
        bboxY1: y1,
        bboxX2: x2,
        bboxY2: y2,
        width: x2 - x1,
        height: y2 - y1,
      })
    }
    panelsRepo.insertPanels(newPanels)
    chaptersRepo.updateChapter(chapter.id, { panelCount: newPanels.length, status: 'chunked' })

    jobsRepo.markDone(job.id)
    return { panelCount: newPanels.length }
  } catch (err) {
    jobsRepo.markFailed(job.id, err instanceof Error ? err.message : String(err))
    throw err
  }
}
