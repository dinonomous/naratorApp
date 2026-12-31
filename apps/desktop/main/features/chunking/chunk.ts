import sharp from 'sharp'
import { getYoloPool, runGpuInference } from '~/ml/workerPool'
import { chunkerConfig } from '~/core/config'
import { pickPanels, settledPanels, type Box, type RawBox, type ScoredBox } from '~/shared/media/panelGeometry'
import { decodeImage } from '~/shared/media/rawImage'
import type { ChapterImageSource } from '~/shared/media/chapterImage'
import { openChapterImage } from '~/shared/media/chapterImageSource'
import { clearPanelResults } from '~/features/library/chapterMaintenance'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as scenesRepo from '~/shared/db/repository/scenes'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as jobsRepo from '~/shared/db/repository/jobs'
import { startChunkFraming } from './frame'
import { scanGapText } from './gapTextScan'

/**
 * Ultralytics' own default per-window NMS threshold — the
 * `_model(window, conf=cfg.YOLO_CONF, imgsz=cfg.YOLO_IMGSZ)` never overrides
 * `iou`, so it uses this library default. Not in `chunkerConfig` because it's
 * not this app's tuning knob — it belongs to ultralytics' own defaults that
 * we have to reproduce explicitly, since we call the raw ONNX graph.
 */
const ULTRALYTICS_DEFAULT_IOU = 0.7

type DetectOptions = {
  signal?: AbortSignal
  onProgress?: (current: number, total: number, message?: string) => void
  /** After each window but the last: every box so far, and where the next window starts (see `settledPanels`). */
  onWindow?: (boxes: RawBox[], nextTop: number) => void
}

async function slidingWindowDetect(
  imagePath: string | ChapterImageSource,
  imgWidth: number,
  imgHeight: number,
  options: DetectOptions = {},
): Promise<RawBox[]> {
  const pool = getYoloPool()
  const windowH = chunkerConfig.yoloWindowHeight
  const stride = chunkerConfig.yoloStride
  const edgeMargin = chunkerConfig.edgeClipMargin
  const rawBoxes: RawBox[] = []

  let y = 0
  while (y < imgHeight) {
    options.signal?.throwIfAborted()
    const yEnd = Math.min(y + windowH, imgHeight)
    const winH = yEnd - y
    if (winH < 64) break

    // Pixels scanned, not panels found — the panel count doesn't exist until
    // the sweep is over, and this loop IS the minutes the stage takes.
    options.onProgress?.(y, imgHeight, `scanning ${Math.round((y / imgHeight) * 100)}%`)

    const rect = { left: 0, top: y, width: imgWidth, height: winH }
    const image = typeof imagePath === 'string' ? await decodeImage(imagePath, rect) : await imagePath.readRegion(rect, options.signal)
    if (!image) throw new Error('Empty chapter image detection window')
    // Through the GPU queue like every other WebGPU pool: two sessions encoding at once in one process
    // segfault inside onnxruntime (a chunk run beside another chapter's OCR did, 2026-10-16).
    const survivors = await runGpuInference<ScoredBox[]>(
      pool,
      {
        image,
        inputSize: chunkerConfig.yoloInputSize,
        confThresh: chunkerConfig.yoloConf,
        iouThresh: ULTRALYTICS_DEFAULT_IOU,
      },
      options.signal,
    )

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
    options.onWindow?.(rawBoxes, y)
  }

  return rawBoxes
}

/**
 * Sliding window → one detection per panel → reading order. Nothing is invented
 * where the model saw no panel: the old row-stddev gap fallback turned gradients,
 * transition art and credits into panels (7 of 8 deleted by hand on a reviewed chapter).
 */
async function detectPanels(
  imagePath: string | ChapterImageSource,
  options: DetectOptions = {},
): Promise<{ panels: Box[]; width: number; height: number }> {
  const meta = typeof imagePath === 'string' ? await sharp(imagePath, { limitInputPixels: false }).metadata() : imagePath
  const width = meta.width ?? 0
  const height = meta.height ?? 0

  const panels = pickPanels(await slidingWindowDetect(imagePath, width, height, options))
  if (panels.length === 0) throw new Error('No panels detected.')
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
  const source = await openChapterImage(chapter.id)
  if (!source) {
    throw new Error(`Chapter has no raw image to chunk: ${seriesSlug} #${chapterNumber}`)
  }

  const job = jobsRepo.createJob({ type: 'chunk', entityType: 'chapter', entityId: String(chapter.id) })
  jobsRepo.markRunning(job.id)

  // Decoded/merged boxes aren't guaranteed to stay within the image — model output can overshoot by a pixel or
  // two near an edge. Clamped before framing AND at write time, so every later live crop starts from an in-bounds
  // box and the frames queued during the scan match the boxes stored.
  const clamp = (b: Box): Box => ({
    x1: Math.max(0, b.x1),
    y1: Math.max(0, b.y1),
    x2: Math.min(source.width, b.x2),
    y2: Math.min(source.height, b.y2),
  })
  // The video frame of every new panel, from the frame model, overlapped with the scan (frame.ts startChunkFraming).
  const framing = startChunkFraming(source, options.signal)

  try {
    const detected = await detectPanels(source, {
      ...options,
      onWindow: (boxes, nextTop) => framing.settle(settledPanels(boxes, nextTop).map(clamp)),
    })
    options.signal?.throwIfAborted()
    const panels = detected.panels.map(clamp)
    const frames = await framing.finish(panels, `${seriesSlug} #${chapterNumber}`)
    options.signal?.throwIfAborted()
    const gapBoxes = await scanGapText(source, panels, options.signal, (current, total, message) =>
      options.onProgress?.(current, total, message),
    )
    // Only a successful detection may discard the previous panels and results.
    if (chapter.panelCount > 0) {
      await clearExistingPanels(chapter.id)
    }

    const scene = scenesRepo.getOrCreateDefaultScene(chapter.id)
    const entries = [
      ...panels.map((p, i) => ({
        ...p,
        autoBbox: JSON.stringify([p.x1, p.y1, p.x2, p.y2]) as string | null,
        frame: frames[i],
        textOnly: null as boolean | null,
      })),
      ...gapBoxes.map((p) => ({ ...p, autoBbox: null as string | null, frame: null, textOnly: true as boolean | null })),
    ].sort((a, b) => a.y1 - b.y1 || a.x1 - b.x1)

    const newPanels = entries.map((p, i) => ({
      chapterId: chapter.id,
      sceneId: scene.id,
      panelIndex: i + 1,
      bboxX1: p.x1,
      bboxY1: p.y1,
      bboxX2: p.x2,
      bboxY2: p.y2,
      width: p.x2 - p.x1,
      height: p.y2 - p.y1,
      autoBbox: p.autoBbox,
      // null = not framed (no model): castId's rule fills it.
      autoTrimBbox: p.frame ? JSON.stringify(p.frame) : null,
      textOnly: p.textOnly,
    }))
    panelsRepo.insertPanels(newPanels)
    chaptersRepo.updateChapter(chapter.id, { panelCount: newPanels.length, status: 'chunked' })

    jobsRepo.markDone(job.id)
    console.info(
      `[chunk] ${seriesSlug} #${chapterNumber}: ${panels.length} panels${gapBoxes.length ? ` + ${gapBoxes.length} text-only` : ''}`,
    )
    return { panelCount: newPanels.length }
  } catch (err) {
    jobsRepo.markFailed(job.id, err instanceof Error ? err.message : String(err))
    throw err
  } finally {
    await framing.drain()
    source.close()
  }
}
