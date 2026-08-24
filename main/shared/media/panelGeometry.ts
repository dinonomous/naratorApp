/**
 * Pure geometry/decode logic for the YOLO panel-detection chunk stage — no
 * I/O, no Electron import, safe to share between main-thread orchestration
 * (main/features/chunking/chunk.ts) and the piscina worker thread
 * (main/ml/workers/yolo.worker.ts). Every threshold is an explicit parameter
 * rather than read from main/core/config.ts here, specifically so this file never
 * pulls the Electron-dependent config module into a worker thread.
 *
 * Ported from TheNarrator's `app/chunker/panel_detector.py` — see that file
 * for the algorithms this mirrors (`global_nms` in particular is ported
 * near-verbatim, including its somewhat non-obvious break/continue pattern).
 */

export interface Box {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface ScoredBox extends Box {
  conf: number
}

export interface RawBox extends ScoredBox {
  /** True if this box touched the edge of a sliding window it was clipped by. */
  edgeClipped: boolean
}

export interface Letterbox {
  scale: number
  padLeft: number
  padTop: number
}

/** Ultralytics' default letterbox: scale-to-fit + pad, matching main/ml/workers/yolo.worker.ts's preprocessing exactly. */
export function computeLetterbox(
  srcWidth: number,
  srcHeight: number,
  targetSize: number,
): Letterbox & { newWidth: number; newHeight: number } {
  const scale = Math.min(targetSize / srcWidth, targetSize / srcHeight)
  const newWidth = Math.round(srcWidth * scale)
  const newHeight = Math.round(srcHeight * scale)
  const padW = targetSize - newWidth
  const padH = targetSize - newHeight
  return { scale, newWidth, newHeight, padLeft: Math.floor(padW / 2), padTop: Math.floor(padH / 2) }
}

/**
 * Grows a box by `margin` on each side, clamped to `[0,0,width,height]`.
 *
 * Face detectors hug eyes/nose/mouth, but hair silhouette and colour carry most
 * of the identity signal in this art style — a tight crop throws away the part
 * the encoder is best at.
 */
export function expandBox(b: Box, margin: number, width: number, height: number): Box {
  const dx = (b.x2 - b.x1) * margin
  const dy = (b.y2 - b.y1) * margin
  return {
    x1: Math.max(0, b.x1 - dx),
    y1: Math.max(0, b.y1 - dy),
    x2: Math.min(width, b.x2 + dx),
    y2: Math.min(height, b.y2 + dy),
  }
}

function boxArea(b: Box): number {
  return (b.x2 - b.x1) * (b.y2 - b.y1)
}

export function iou(a: Box, b: Box): number {
  const ix1 = Math.max(a.x1, b.x1)
  const iy1 = Math.max(a.y1, b.y1)
  const ix2 = Math.min(a.x2, b.x2)
  const iy2 = Math.min(a.y2, b.y2)
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1)
  if (inter === 0) return 0
  const union = boxArea(a) + boxArea(b) - inter
  return union > 0 ? inter / union : 0
}

/** Intersection-over-smaller — used (unlike IoU) to catch a small box fully inside a big one. */
export function ios(a: Box, b: Box): number {
  const ix1 = Math.max(a.x1, b.x1)
  const iy1 = Math.max(a.y1, b.y1)
  const ix2 = Math.min(a.x2, b.x2)
  const iy2 = Math.min(a.y2, b.y2)
  const inter = Math.max(0, ix2 - ix1) * Math.max(0, iy2 - iy1)
  if (inter === 0) return 0
  const smaller = Math.min(boxArea(a), boxArea(b))
  return smaller > 0 ? inter / smaller : 0
}

/**
 * Decodes a raw ultralytics ONNX detection-head output (`[1, 5, N]` — 4 box
 * coords + 1 confidence per anchor, already in the letterboxed input's pixel
 * space, no further anchor decoding needed) into boxes in the *original*
 * (pre-letterbox) pixel space, filtered by confidence.
 */
export function decodeYoloOutput(
  output: { data: ArrayLike<number>; dims: number[] },
  letterbox: Letterbox,
  confThresh: number,
): ScoredBox[] {
  const n = output.dims[2]
  const data = output.data
  const boxes: ScoredBox[] = []
  for (let i = 0; i < n; i++) {
    const conf = data[4 * n + i]
    if (conf <= confThresh) continue
    const cx = data[0 * n + i]
    const cy = data[1 * n + i]
    const w = data[2 * n + i]
    const h = data[3 * n + i]
    boxes.push({
      x1: (cx - w / 2 - letterbox.padLeft) / letterbox.scale,
      y1: (cy - h / 2 - letterbox.padTop) / letterbox.scale,
      x2: (cx + w / 2 - letterbox.padLeft) / letterbox.scale,
      y2: (cy + h / 2 - letterbox.padTop) / letterbox.scale,
      conf,
    })
  }
  return boxes
}

/**
 * Greedy confidence-sorted NMS — replicates ultralytics' own internal
 * per-window NMS (default `iou=0.7`), which the Python code gets for free
 * from calling the high-level `model(window, ...)` API. Since this port talks
 * to the raw ONNX graph directly, this pass has to be explicit, or duplicate/
 * overlapping boxes within a single window leak through untouched (see the
 * Phase 0 finding in the migration plan).
 */
export function standardNms<T extends ScoredBox>(boxes: T[], iouThresh: number): T[] {
  const sorted = [...boxes].sort((a, b) => b.conf - a.conf)
  const kept: T[] = []
  for (const box of sorted) {
    if (kept.every((k) => iou(box, k) <= iouThresh)) kept.push(box)
  }
  return kept
}

/**
 * Cross-window dedup + merge, ported from `panel_detector.py::global_nms`.
 * Two passes: (1) for heavily-overlapping pairs (IoS ≥ `iosThresh`), prefer
 * keeping the non-edge-clipped box (or the larger/higher-confidence one when
 * clip status ties) — dedupes the same real panel detected from adjacent
 * windows; (2) among survivors, sorted by confidence, greedily union any box
 * whose IoU with the accumulating box exceeds `iouThresh` — merges an
 * edge-clipped fragment back into the full panel it belongs to.
 */
export function globalNms(boxes: RawBox[], iosThresh: number, iouThresh: number): Box[] {
  if (boxes.length === 0) return []

  const sorted = [...boxes].sort((a, b) => {
    if (a.edgeClipped !== b.edgeClipped) return a.edgeClipped ? 1 : -1
    return boxArea(b) - boxArea(a)
  })

  const suppressed = new Array(sorted.length).fill(false)
  for (let i = 0; i < sorted.length; i++) {
    if (suppressed[i]) continue
    for (let j = i + 1; j < sorted.length; j++) {
      if (suppressed[j]) continue
      if (ios(sorted[i], sorted[j]) < iosThresh) continue

      const aClipped = sorted[i].edgeClipped
      const bClipped = sorted[j].edgeClipped
      if (aClipped && !bClipped) {
        suppressed[i] = true
        break
      } else if (bClipped && !aClipped) {
        suppressed[j] = true
      } else if (aClipped && bClipped) {
        if (boxArea(sorted[i]) < boxArea(sorted[j])) {
          suppressed[i] = true
          break
        } else {
          suppressed[j] = true
        }
      } else if (sorted[i].conf < sorted[j].conf) {
        suppressed[i] = true
        break
      } else {
        suppressed[j] = true
      }
    }
  }

  const surviving = sorted.filter((_, idx) => !suppressed[idx]).sort((a, b) => b.conf - a.conf)
  const used = new Array(surviving.length).fill(false)
  const merged: Box[] = []
  for (let i = 0; i < surviving.length; i++) {
    if (used[i]) continue
    let gx1 = surviving[i].x1
    let gy1 = surviving[i].y1
    let gx2 = surviving[i].x2
    let gy2 = surviving[i].y2
    for (let j = i + 1; j < surviving.length; j++) {
      if (used[j]) continue
      if (iou({ x1: gx1, y1: gy1, x2: gx2, y2: gy2 }, surviving[j]) > iouThresh) {
        gx1 = Math.min(gx1, surviving[j].x1)
        gy1 = Math.min(gy1, surviving[j].y1)
        gx2 = Math.max(gx2, surviving[j].x2)
        gy2 = Math.max(gy2, surviving[j].y2)
        used[j] = true
      }
    }
    merged.push({ x1: gx1, y1: gy1, x2: gx2, y2: gy2 })
    used[i] = true
  }
  return merged
}

/** Ported from `gap_detector.py::find_gaps` — gutter runs in a per-row stddev signal. */
export function findGaps(rowStd: ArrayLike<number>, rowStdThresh: number, minGapHeight: number): [number, number][] {
  const gaps: [number, number][] = []
  let inGap = false
  let gapStart = 0
  for (let y = 0; y < rowStd.length; y++) {
    const isGutter = rowStd[y] < rowStdThresh
    if (isGutter && !inGap) {
      gapStart = y
      inGap = true
    } else if (!isGutter && inGap) {
      const gapLen = y - gapStart
      if (gapLen >= minGapHeight) gaps.push([gapStart, y])
      inGap = false
    }
  }
  if (inGap) {
    const gapLen = rowStd.length - gapStart
    if (gapLen >= minGapHeight) gaps.push([gapStart, rowStd.length])
  }
  return gaps
}

/**
 * Maps a Gemini `box_2d` — [ymin, xmin, ymax, xmax] normalized to 0-1000 over
 * the image the model was shown — back into the chapter's raw-image coordinate
 * space. Panels have no stored image file (the panel's own box + the raw image
 * ARE the panel), so a box the model drew on a panel crop needs the panel's
 * offset added back before anything can crop it.
 *
 * `margin` pads the result: Gemini's head boxes hug the hairline, and a
 * reference face reads better with a little air around it.
 *
 * Returns null for a degenerate, inverted, out-of-range, or too-small box —
 * rejecting is always the right call here, since the crop becomes a permanent
 * reference image for that character.
 */
export function normalizedBoxToPanelBox(
  panelBox: Box,
  box2d: number[],
  opts: { margin?: number; minPx?: number } = {},
): Box | null {
  const { margin = 0, minPx = 0 } = opts
  if (box2d.length !== 4 || box2d.some((n) => !Number.isFinite(n) || n < 0 || n > 1000)) return null

  const [ymin, xmin, ymax, xmax] = box2d
  if (ymax <= ymin || xmax <= xmin) return null

  const panelW = panelBox.x2 - panelBox.x1
  const panelH = panelBox.y2 - panelBox.y1
  if (panelW <= 0 || panelH <= 0) return null

  const w = ((xmax - xmin) / 1000) * panelW
  const h = ((ymax - ymin) / 1000) * panelH
  if (w < minPx || h < minPx) return null

  const mx = w * margin
  const my = h * margin
  return {
    x1: Math.max(panelBox.x1, panelBox.x1 + (xmin / 1000) * panelW - mx),
    y1: Math.max(panelBox.y1, panelBox.y1 + (ymin / 1000) * panelH - my),
    x2: Math.min(panelBox.x2, panelBox.x1 + (xmax / 1000) * panelW + mx),
    y2: Math.min(panelBox.y2, panelBox.y1 + (ymax / 1000) * panelH + my),
  }
}
