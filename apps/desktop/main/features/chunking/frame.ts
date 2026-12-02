import { runFrameInference } from '~/ml/workerPool'
import { chunkerConfig } from '~/core/config'
import type { ScoredBox } from '~/shared/media/panelGeometry'
import { openChapterImage } from '~/shared/media/chapterImageSource'
import type { ChapterImageSource } from '~/shared/media/chapterImage'
import * as panelsRepo from '~/shared/db/repository/panels'
import { pickFrame } from './framePick'

/*
 * The auto video frame from the frame model (YOLOX-S trained on the hand frames, training/framing,
 * docs/training/framing.md), written to `panels.autoTrimBbox`. A fresh chunk frames each panel as soon as its box is
 * settled, during the scan (chunk.ts); `frameChapter` runs again from the Frames tab's Auto-frame button, and on a
 * box resized in the chunk canvas. A hand frame (`trimBbox`) is never touched: consumers read it first (`effectiveTrim`).
 *
 * With no model file (a build where it was not delivered), nothing is written and castId's rule
 * (features/cast/framing.ts) fills the frame as before: it computes only where `autoTrimBbox` is null.
 */

/** Per-pass timings `frameBox` adds to, so a caller can log where a chapter's framing time went. */
export interface FrameTimings {
  readMs: number
  modelMs: number
}

/**
 * The frame model's frame for ONE panel box (chapter-image px), as the crop-relative `[x1,y1,x2,y2]` that
 * `panels.autoTrimBbox` stores, or null when the box is empty or the model found nothing usable. Throws when the
 * model can't run (not delivered). Depends only on the box and the image, which is what lets the chunk stage frame
 * a panel the moment its box is settled, while the scan goes on.
 */
export async function frameBox(
  source: ChapterImageSource,
  box: { x1: number; y1: number; x2: number; y2: number },
  signal?: AbortSignal,
  timings?: FrameTimings,
): Promise<[number, number, number, number] | null> {
  signal?.throwIfAborted()
  const { inputSize, conf, nmsIou } = chunkerConfig.frame
  const left = Math.max(0, box.x1)
  const top = Math.max(0, box.y1)
  const width = Math.min(source.width, box.x2) - left
  const height = Math.min(source.height, box.y2) - top
  if (width <= 0 || height <= 0) return null
  const t0 = performance.now()
  const image = await source.readRegion({ left, top, width, height }, signal)
  const t1 = performance.now()
  const boxes = await runFrameInference<ScoredBox[]>({ image, inputSize, confThresh: conf, iouThresh: nmsIou }, signal)
  if (timings) {
    timings.readMs += t1 - t0
    timings.modelMs += performance.now() - t1
  }
  return pickFrame(boxes, width, height)
}

/** One log line per framing run: where the time went (crop read vs the model's pass: resize + ONNX + transfer). */
export function logFrameTimings(what: string, framed: number, total: number, startedMs: number, t: FrameTimings): void {
  const n = Math.max(1, total)
  console.log(
    `[frame] ${what}: ${framed}/${total} panels in ${Math.round(performance.now() - startedMs)} ms ` +
      `(per panel: read ${Math.round(t.readMs / n)} ms, model ${Math.round(t.modelMs / n)} ms)`,
  )
}

type Frame = [number, number, number, number]
type PanelBox = { x1: number; y1: number; x2: number; y2: number }

/**
 * The chunk stage's framing, overlapped with its scan. `settle(boxes)` queues panels whose box is final
 * (`settledPanels`) while the scan carries on: the scan is on the GPU and the frame model on the CPU, so they don't
 * wait on each other. One panel at a time, so at most one crop is held. `finish(panels)` frames whatever the scan
 * left and returns each final panel's frame. A queued box is used only on an exact match, so a box that changed
 * after all costs a wasted pass, never a wrong frame. Never throws for the model: with none (or a failed pass) the
 * frames are null and castId's rule fills them, as before the model existed.
 * ponytail: on a machine where the panel model falls back to CPU (no usable WebGPU), the scan and the frame model
 * each run `cpuThreads` threads at once; split the budget between them if that shows up as a slower chunk there.
 */
export function startChunkFraming(source: ChapterImageSource, signal?: AbortSignal) {
  const started = performance.now()
  const timings: FrameTimings = { readMs: 0, modelMs: 0 }
  const queued = new Map<string, Promise<Frame | null>>()
  let tail: Promise<unknown> = Promise.resolve()
  let failed: unknown
  let stopped = false
  const key = (b: PanelBox) => `${b.x1},${b.y1},${b.x2},${b.y2}`
  const frame = (b: PanelBox): Promise<Frame | null> => {
    const k = key(b)
    let job = queued.get(k)
    if (!job) {
      job = tail
        .then(() => (failed || stopped ? null : frameBox(source, b, signal, timings)))
        .catch((err) => {
          failed ??= err
          return null
        })
      tail = job
      queued.set(k, job)
    }
    return job
  }
  return {
    settle(boxes: PanelBox[]): void {
      for (const b of boxes) void frame(b)
    },
    async finish(panels: PanelBox[], label: string): Promise<(Frame | null)[]> {
      const early = panels.filter((b) => queued.has(key(b))).length
      const frames = await Promise.all(panels.map(frame))
      if (failed) {
        signal?.throwIfAborted()
        console.warn(`[chunk] frame model skipped, castId's rule will frame: ${failed instanceof Error ? failed.message : String(failed)}`)
      }
      const framed = frames.filter(Boolean).length
      logFrameTimings(`${label}, ${early} framed during the scan`, framed, panels.length, started, timings)
      return frames
    },
    /** Skips what is still queued (a scan that failed mid-way) and waits out the pass in flight, so nothing reads the source after it closes. */
    async drain(): Promise<void> {
      stopped = true
      await tail.catch(() => undefined)
    },
  }
}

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
  let framed = 0
  const timings: FrameTimings = { readMs: 0, modelMs: 0 }
  const started = performance.now()
  try {
    for (const [i, p] of panels.entries()) {
      const box = await frameBox(source, { x1: p.bboxX1!, y1: p.bboxY1!, x2: p.bboxX2!, y2: p.bboxY2! }, options.signal, timings)
      if (box) {
        panelsRepo.updatePanelAutoTrimBbox(p.id, JSON.stringify(box))
        framed++
      }
      options.onProgress?.(i + 1, panels.length, `framing ${i + 1}/${panels.length}`)
    }
  } finally {
    source.close()
  }
  logFrameTimings(`chapter ${chapterId}`, framed, panels.length, started, timings)
  return { framed, skipped: panels.length - framed }
}
