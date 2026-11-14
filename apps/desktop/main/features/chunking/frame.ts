import { getFramePool, runGpuInference } from '~/ml/workerPool'
import { chunkerConfig } from '~/core/config'
import type { ScoredBox } from '~/shared/media/panelGeometry'
import { openChapterImage } from '~/shared/media/chapterImageSource'
import * as panelsRepo from '~/shared/db/repository/panels'
import { pickFrame } from './framePick'

/**
 * The auto video frame from the frame model (YOLOX-S trained on the hand frames, training/framing,
 * docs/training/framing.md), written to `panels.autoTrimBbox`. Runs as the tail of the chunk stage, and
 * again from the Frames tab's Auto-frame button. A hand frame (`trimBbox`) is never touched, and is never
 * overwritten by this: consumers read the hand frame first (`effectiveTrim`). Resizing a panel's box in the
 * chunk canvas re-runs it on that panel (`panels.updateBbox`).
 *
 * With no model file (a build where it was not delivered), nothing is written and castId's rule
 * (features/cast/framing.ts) fills the frame as before: it computes only where `autoTrimBbox` is null.
 */
export async function frameChapter(
  chapterId: number,
  options: {
    signal?: AbortSignal
    onProgress?: (current: number, total: number, message?: string) => void
    /** Only these panels (a box just resized in the chunk canvas); default every panel of the chapter. */
    panelIds?: number[]
  } = {},
): Promise<{ framed: number; skipped: number }> {
  const only = options.panelIds && new Set(options.panelIds)
  const panels = panelsRepo
    .listPanelsByChapter(chapterId)
    // A text-only panel never becomes a clip (castId gives it the full panel), so it is never framed.
    .filter((p) => p.trimBbox == null && p.textOnly !== true && p.bboxX1 != null && (!only || only.has(p.id)))
  const source = await openChapterImage(chapterId)
  if (!source || panels.length === 0) return { framed: 0, skipped: panels.length }
  const { inputSize, conf, nmsIou } = chunkerConfig.frame
  let framed = 0
  try {
    for (const [i, p] of panels.entries()) {
      options.signal?.throwIfAborted()
      const left = Math.max(0, p.bboxX1!)
      const top = Math.max(0, p.bboxY1!)
      const width = Math.min(source.width, p.bboxX2!) - left
      const height = Math.min(source.height, p.bboxY2!) - top
      if (width <= 0 || height <= 0) continue
      const image = await source.readRegion({ left, top, width, height }, options.signal)
      const boxes = await runGpuInference<ScoredBox[]>(
        getFramePool(),
        { image, inputSize, confThresh: conf, iouThresh: nmsIou },
        options.signal,
      )
      const box = pickFrame(boxes, width, height)
      if (box) {
        panelsRepo.updatePanelAutoTrimBbox(p.id, JSON.stringify(box))
        framed++
      }
      options.onProgress?.(i + 1, panels.length, `framing ${i + 1}/${panels.length}`)
    }
  } finally {
    source.close()
  }
  return { framed, skipped: panels.length - framed }
}
