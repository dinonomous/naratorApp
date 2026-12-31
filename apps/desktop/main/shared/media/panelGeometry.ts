/**
 * Pure geometry/decode logic for the YOLO panel-detection chunk stage — no
 * I/O, no Electron import, safe to share between main-thread orchestration
 * (main/features/chunking/chunk.ts) and the piscina worker thread
 * (main/ml/workers/yolo.worker.ts). Every threshold is an explicit parameter
 * rather than read from main/core/config.ts here, specifically so this file never
 * pulls the Electron-dependent config module into a worker thread.
 */

export interface Box {
  x1: number
  y1: number
  x2: number
  y2: number
}

/** The smallest panel box or video frame, px on each side: anything smaller is a slip, not a choice. The editors read it too. */
export const MIN_BOX_SIZE = 20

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
 * Greedy confidence-sorted NMS, replicating the per-window NMS (default
 * `iou=0.7`) that ultralytics' high-level `model(window, ...)` API applies
 * internally. We call the raw ONNX graph, so this pass has to be explicit or
 * duplicate and overlapping boxes within a single window leak through.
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
 * Cross-window combine: one detection per panel, never a union of several — a
 * union takes the widest box's width, which is how panels ended up wider than
 * their frame.
 *
 * A window that holds a panel whole draws all of it; a window that cuts it can
 * only draw it shorter. So among overlapping boxes the tallest wins (not the
 * most confident — a truncated box won that way by 0.01). Pieces clipped by a
 * window edge only count where no window saw the panel whole (a panel taller
 * than a window), and there they are joined end to end.
 */
/**
 * Mid-scan: the panels `pickPanels` already has final, given every box so far and the top of the next window.
 * A later window's boxes all start at or below `nextTop`, so a panel ending above it can't be outvoted, joined or
 * trimmed by them. The one dependency between neighbours (two overlapping panels split the overlap, leaving
 * `y2 === next.y1`) is why the panel must also end strictly above where the next panel begins: that next panel may
 * still be replaced. The chunk stage frames these while the scan goes on (tools/checks/settledPanels.check.ts).
 */
export function settledPanels(boxes: RawBox[], nextTop: number): Box[] {
  const panels = pickPanels(boxes)
  return panels.filter((p, i) => p.y2 <= nextTop && (i + 1 === panels.length || p.y2 < panels[i + 1].y1))
}

/** A clipped piece must reach this far past a whole box before it extends that panel instead of being dropped as overshoot. */
const PIECE_EXTEND_PX = 40

export function pickPanels(boxes: RawBox[]): Box[] {
  const h = (b: Box) => b.y2 - b.y1
  const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  const overlapsInX = (a: Box, b: Box) => {
    const narrower = Math.min(a.x2 - a.x1, b.x2 - b.x1)
    return narrower > 0 && Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1) >= 0.5 * narrower
  }

  const whole = boxes.filter((b) => !b.edgeClipped).map((b) => ({ box: { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 }, source: b }))
  const pieces: Box[] = []
  // A clipped piece overlapping a whole box is usually another window's cut view of the same panel. If it reaches
  // well past that whole box, the whole box was short: extend it (keeping the whole box's x) instead of dropping
  // the piece. A piece that only overshoots it by a few pixels stays dropped (tools/checks/pickPanels.check.ts).
  for (const p of boxes.filter((b) => b.edgeClipped)) {
    let host: (typeof whole)[number] | null = null
    let best = 0
    for (const w of whole) {
      if (!overlapsInX(p, w.box)) continue
      const shared = overlap(p, w.box)
      if (shared >= 0.3 * h(p) && shared > best) {
        host = w
        best = shared
      }
    }
    if (!host) {
      pieces.push({ x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2 })
      continue
    }
    const extension = Math.max(host.box.y1 - p.y1, p.y2 - host.box.y2)
    if (extension <= PIECE_EXTEND_PX) continue
    const strips: Array<[number, number]> = []
    if (p.y1 < host.box.y1) strips.push([p.y1, host.box.y1])
    if (p.y2 > host.box.y2) strips.push([host.box.y2, p.y2])
    // Never grow a panel into another box: a false clipped piece spanning two panels must not swallow the neighbour.
    const blocked = boxes.some((other) => {
      if (other === p || other === host.source) return false
      if (Math.min(other.x2, p.x2) <= Math.max(other.x1, p.x1)) return false
      return strips.some(([y1, y2]) => Math.max(0, Math.min(other.y2, y2) - Math.max(other.y1, y1)) > 10)
    })
    if (!blocked) {
      host.box.y1 = Math.min(host.box.y1, p.y1)
      host.box.y2 = Math.max(host.box.y2, p.y2)
    }
  }

  const joined: Box[] = []
  for (const p of pieces.sort((a, b) => a.y1 - b.y1)) {
    // Search every open column: side-by-side tall panels interleave their pieces in y order.
    const host = joined.find((j) => p.y1 <= j.y2 && overlapsInX(p, j))
    // Touching pieces (two windows cut a tall panel at the same boundary) join too, not only overlapping ones.
    if (host) host.y2 = Math.max(host.y2, p.y2)
    else joined.push({ x1: p.x1, y1: p.y1, x2: p.x2, y2: p.y2 })
  }

  const kept: Box[] = []
  for (const b of [...whole.map((w) => w.box), ...joined].sort((a, b) => h(b) - h(a))) {
    if (kept.every((k) => !overlapsInX(b, k) || overlap(b, k) < 0.5 * Math.min(h(b), h(k))))
      kept.push({ x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 })
  }
  kept.sort((a, b) => a.y1 - b.y1)
  // Same-column panels that still overlap share the difference; side-by-side panels may sit between them in y order.
  for (let i = 0; i < kept.length; i++) {
    for (let j = i + 1; j < kept.length; j++) {
      if (!overlapsInX(kept[i], kept[j]) || kept[i].y2 <= kept[j].y1) continue
      kept[i].y2 = kept[j].y1 = Math.round((kept[i].y2 + kept[j].y1) / 2)
    }
  }
  return kept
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
export function normalizedBoxToPanelBox(panelBox: Box, box2d: number[], opts: { margin?: number; minPx?: number } = {}): Box | null {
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

/**
 * A box in a panel crop's own pixels after the crop moved (both crops in chapter-image pixels): the same pixels in the
 * new crop's frame, clamped to it. Null when less than `minKept` of its area is still inside. Hand labels survive a
 * box fix this way instead of being deleted.
 */
export function moveCropBox(box: Box, from: Box, to: Box, minKept: number): Box | null {
  const dx = to.x1 - from.x1
  const dy = to.y1 - from.y1
  const w = to.x2 - to.x1
  const h = to.y2 - to.y1
  const moved = {
    x1: Math.max(0, Math.min(w, box.x1 - dx)),
    y1: Math.max(0, Math.min(h, box.y1 - dy)),
    x2: Math.max(0, Math.min(w, box.x2 - dx)),
    y2: Math.max(0, Math.min(h, box.y2 - dy)),
  }
  const area = (b: Box) => Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1)
  const before = area(box)
  return before > 0 && area(moved) / before >= minKept ? moved : null
}
