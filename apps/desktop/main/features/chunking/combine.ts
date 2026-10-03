/**
 * Panel-detector decode + cross-window combine (docs/plans/desktop/13-panel-detector-integration.md).
 * Pure and electron-free: the only import is panelGeometry's geometry, and every threshold arrives in
 * `ChunkCombineConfig`, so this runs under tools/checks and never pulls core/config.ts into a worker.
 *
 * The model was trained to draw ONLY panels whole inside the window, so a box hugging a window's CUT edge is a
 * piece of something taller and is set aside. Panels seen whole in two windows are reduced to ONE box, never a union.
 */
import { iou, type Box, type ScoredBox } from '../../shared/media/panelGeometry'

/**
 * Defaults (core/config.ts chunkerConfig owns the real values): edgeMargin 10, dupIou 0.6, containFrac 0.85,
 * pick 'central', minPanelHeight 100, minGap 300.
 */
export interface ChunkCombineConfig {
  /** A box closer than this (image px) to a CUT window edge is a partial, not a panel. */
  edgeMargin: number
  /** Same panel when IoU >= this ... */
  dupIou: number
  /** ... or when intersection / smaller area >= this (catches a nested sub-box). */
  containFrac: number
  /** Which box of a duplicate cluster survives. */
  pick: 'central' | 'score' | 'weighted'
  minPanelHeight: number
  minGap: number
}

export interface DetectWindow {
  /** The window's rows in the image: [y0, y1). */
  y0: number
  y1: number
  /** True when the window's top / bottom is the image's own edge rather than a cut. */
  imgTopEdge: boolean
  imgBottomEdge: boolean
  /** Window px (decodeYolox output, after per-window NMS). */
  boxes: ScoredBox[]
}

/** A hole that is at least this share blank rows is a gutter, not a missed panel. */
const BLANK_HOLE_FRAC = 0.9
/** A piece overlapping a kept panel by this share of its own height belongs to that panel. */
const PIECE_OVERLAP_FRAC = 0.3

/** YOLOX ValTransform: one scale for both axes, image placed top-left, so there is no pad offset. */
export function yoloxInputScale(winW: number, winH: number, inW: number, inH: number): number {
  return Math.min(inH / winH, inW / winW)
}

/**
 * `[1,N,6]` rows of cx,cy,w,h (input px), obj, cls (both already sigmoided) -> boxes in WINDOW px.
 * score = obj*cls, kept when >= conf; `r` is yoloxInputScale.
 */
export function decodeYolox(output: { data: ArrayLike<number>; dims: number[] }, r: number, conf: number): ScoredBox[] {
  const { data, dims } = output
  const boxes: ScoredBox[] = []
  for (let i = 0; i < dims[1]; i++) {
    const o = i * 6
    const score = data[o + 4] * data[o + 5]
    if (score < conf) continue
    const cx = data[o]
    const cy = data[o + 1]
    const w = data[o + 2]
    const h = data[o + 3]
    boxes.push({ x1: (cx - w / 2) / r, y1: (cy - h / 2) / r, x2: (cx + w / 2) / r, y2: (cy + h / 2) / r, conf: score })
  }
  return boxes
}

const area = (b: Box) => Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1)
const inter = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
const plain = (b: Box): Box => ({ x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 })

type Cand = ScoredBox & {
  /** Distance to the nearest CUT edge of its own window; Infinity when the window has none. */
  dist: number
}

function pickOne(group: Cand[], cfg: ChunkCombineConfig): Box {
  // A strictly smaller box mostly inside a bigger one (and not a near-duplicate of it) is a sub-box the model
  // shouldn't have drawn: it must not win just because it sits farther from an edge. The biggest box always stays.
  const live = group.filter(
    (b) => !group.some((m) => m !== b && area(m) > area(b) && iou(b, m) < cfg.dupIou && inter(b, m) / area(b) >= cfg.containFrac),
  )
  if (cfg.pick === 'weighted') {
    const weight = (b: Cand) => Math.max(b.conf, 1e-6)
    const sum = live.reduce((s, b) => s + weight(b), 0)
    const avg = (f: (b: Cand) => number) => live.reduce((s, b) => s + weight(b) * f(b), 0) / sum
    return { x1: avg((b) => b.x1), y1: avg((b) => b.y1), x2: avg((b) => b.x2), y2: avg((b) => b.y2) }
  }
  const better = (a: Cand, b: Cand) => (cfg.pick === 'central' && a.dist !== b.dist ? a.dist > b.dist : a.conf > b.conf)
  return plain(live.reduce((best, b) => (better(b, best) ? b : best)))
}

/**
 * Plan steps 1-4 and 6. Returns the panels, plus the cut-edge `pieces` that were set aside so the caller can decide
 * the taller-than-a-window fallback (joinPieces) once the refill pass has run.
 */
export function combineWindows(
  windows: DetectWindow[],
  imgW: number,
  imgH: number,
  cfg: ChunkCombineConfig,
): { panels: Box[]; pieces: Box[] } {
  const cands: Cand[] = []
  const pieces: Box[] = []
  for (const w of windows) {
    for (const b of w.boxes) {
      const g = { x1: b.x1, y1: b.y1 + w.y0, x2: b.x2, y2: b.y2 + w.y0, conf: b.conf }
      const dist = Math.min(w.imgTopEdge ? Infinity : g.y1 - w.y0, w.imgBottomEdge ? Infinity : w.y1 - g.y2)
      if (dist < cfg.edgeMargin) pieces.push(plain(g))
      else cands.push({ ...g, dist })
    }
  }

  // Duplicate clusters = connected components of "same panel". ponytail: O(n^2) pairs, n is a few hundred per chapter.
  const parent = cands.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  for (let i = 0; i < cands.length; i++) {
    for (let j = i + 1; j < cands.length; j++) {
      const small = Math.min(area(cands[i]), area(cands[j]))
      if (iou(cands[i], cands[j]) >= cfg.dupIou || (small > 0 && inter(cands[i], cands[j]) / small >= cfg.containFrac))
        parent[find(i)] = find(j)
    }
  }
  const groups = new Map<number, Cand[]>()
  cands.forEach((c, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), c]))

  const kept = [...groups.values()].map((g) => pickOne(g, cfg)).sort((a, b) => a.y1 - b.y1)
  // Neighbours that still overlap share the difference at the midpoint.
  for (let i = 0; i + 1 < kept.length; i++) {
    if (kept[i].y2 > kept[i + 1].y1) kept[i].y2 = kept[i + 1].y1 = Math.round((kept[i].y2 + kept[i + 1].y1) / 2)
  }
  const panels = kept
    .map((b) => ({ x1: Math.max(0, b.x1), y1: Math.max(0, b.y1), x2: Math.min(imgW, b.x2), y2: Math.min(imgH, b.y2) }))
    .filter((b) => b.y2 - b.y1 >= cfg.minPanelHeight)
    .sort((a, b) => a.y1 - b.y1)
  return { panels, pieces }
}

/**
 * Stretches [y0,y1] of at least `minGap` rows that no panel covers and that hold content: a hole is skipped when
 * at least 90% of its integer rows (ceil(y0) .. floor(y1)-1) are blank, so a long white gutter costs no inference.
 * A panel taller than the windows can leave one (cut in every window).
 */
export function findHoles(panels: Box[], isBlankRow: (y: number) => boolean, imgH: number, minGap: number): [number, number][] {
  const holes: [number, number][] = []
  let cursor = 0
  const consider = (y0: number, y1: number) => {
    if (y1 - y0 < minGap) return
    let blank = 0
    let rows = 0
    for (let y = Math.ceil(y0); y < Math.floor(y1); y++, rows++) if (isBlankRow(y)) blank++
    if (rows > 0 && blank < BLANK_HOLE_FRAC * rows) holes.push([y0, y1])
  }
  for (const p of [...panels].sort((a, b) => a.y1 - b.y1)) {
    if (p.y1 > cursor) consider(cursor, p.y1)
    cursor = Math.max(cursor, p.y2)
  }
  consider(cursor, imgH)
  return holes
}

/** One window per hole, centred on it; shifted (never shrunk) to fit, so it is shorter only when the image is. */
export function refillWindows(holes: [number, number][], imgH: number, windowH: number): [number, number][] {
  const h = Math.min(windowH, imgH)
  return holes.map(([a, b]) => {
    const y0 = Math.min(Math.max(0, Math.round((a + b) / 2 - h / 2)), imgH - h)
    return [y0, y0 + h]
  })
}

/**
 * The taller-than-a-window fallback (pickPanels' old join): pieces overlapping no kept panel by PIECE_OVERLAP_FRAC
 * of their height are joined end to end where they overlap or touch. The first piece's x range is kept (one box's
 * width, never a union); the result is NOT clamped, the caller clamps like any panel.
 */
export function joinPieces(pieces: Box[], panels: Box[]): Box[] {
  const h = (b: Box) => b.y2 - b.y1
  const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  const joined: Box[] = []
  for (const p of pieces.filter((b) => panels.every((w) => overlap(b, w) < PIECE_OVERLAP_FRAC * h(b))).sort((a, b) => a.y1 - b.y1)) {
    const last = joined.at(-1)
    if (last && p.y1 <= last.y2) last.y2 = Math.max(last.y2, p.y2)
    else joined.push(plain(p))
  }
  return joined
}
