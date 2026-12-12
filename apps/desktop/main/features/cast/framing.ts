import { PRESETS } from './framingPresets'

/**
 * Auto video frame for one panel: a scored crop search, no model. PURE and import-free (bar the preset list)
 * so tools/checks/framing.check.ts runs it under plain node; every number arrives in `cfg`
 * (`castConfig.framing`).
 *
 * 1. Content box: strip near-uniform edge rows/columns (white margins, black borders), then panel BORDER
 *    lines inside the outer band, until stable. Nothing left -> the full panel. A border is a THIN near-solid
 *    line that contrasts with what lies just inside it, judged on the pixels outside every bubble: a bubble
 *    drawn across the border must not hide it, and the white inside a bubble is not a border to cut at
 *    (the old "any near-solid row" rule ate its way down through edge bubbles and started frames inside them).
 * 2. Saliency: Sobel magnitude pooled into cells; cells touching a bubble are zeroed (text is high-edge).
 *    A text-only panel (saliency almost all inside bubbles, a flat ground) gets the largest 16:9 window of the
 *    PANEL centred on its bubbles. Not the content box: step 1 strips the white inside a bubble as margin, so the
 *    content box is the lettering, and the hand trims (measured) keep the white and use a 16:9 window.
 * 3. Candidates: every preset ratio x size x position inside the content box. Faces of at least `minFacePx`
 *    must be wholly inside, and a crop may not lie mostly (`maxInBubble`) inside one bubble. Score rewards saliency
 *    kept, a centred face group and the 16:9 preset (the video is 16:9); it penalises half-cut bubbles and blank
 *    area. (A saliency-DENSITY term against the bias towards big crops was tried and lost 0.01-0.03 mean IoU.)
 * 4. Slide: the winner is moved, size unchanged, by the smallest step that stops its edges cutting through a
 *    bubble (the candidate grid is 5% steps, so the penalty alone leaves slivers of bubble at an edge).
 * 5. Ratio break: with `keepMin` above 0, a best crop that keeps less than that share of the content's saliency
 *    gives way to the content box at its own shape. Shipped at 0: a frame is always a preset ratio unless no
 *    candidate can hold the faces.
 */

export interface FrameBox {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface FramingConfig {
  marginStd: number
  frameBand: number
  lineFrac: number
  lineTol: number
  /** A border line is at most this fraction of the panel WIDTH thick (and at least 3px is always allowed). */
  lineThick: number
  cell: number
  minScale: number
  sizeSteps: number
  posStep: number
  wContent: number
  /** Bonus for the 16:9 preset. */
  w169: number
  /** Masked / unmasked saliency below this = a text-only panel. 0 disables. */
  textOnlyFrac: number
  /** A candidate with more than this share of its area inside one bubble is rejected. 1 disables. */
  maxInBubble: number
  wFace: number
  wBubble: number
  wBlank: number
  blankThresh: number
  /** Ratio break: the best crop must keep this share of the saliency, else the content box. 0 = always a preset ratio. */
  keepMin: number
  /** Faces whose shorter side is under this may be cut. */
  minFacePx: number
}

export interface FramingInput {
  width: number
  height: number
  /** Row-major luma, width*height. */
  gray: Uint8Array
  faces: FrameBox[]
  /** Kind 'bubble' only; the caller drops text_free. */
  bubbles: FrameBox[]
}

/** [x1, y1, x2, y2] in panel-crop pixels. */
export type Frame = [number, number, number, number]

/**
 * Luma exactly as PIL's convert('L') (the Python reference): 16-bit fixed point ITU-R 601,
 * (R*19595 + G*38470 + B*7471 + 0x8000) >> 16. Differs from a plain (299R+587G+114B+500)/1000 on ~0.05% of colours.
 */
export function toGray(img: { data: Uint8Array; width: number; height: number; channels: number }): Uint8Array {
  const { data, channels: C } = img
  const out = new Uint8Array(img.width * img.height)
  if (C < 3) {
    for (let i = 0; i < out.length; i++) out[i] = data[i * C]
    return out
  }
  for (let i = 0, p = 0; i < out.length; i++, p += C) out[i] = (data[p] * 19595 + data[p + 1] * 38470 + data[p + 2] * 7471 + 0x8000) >> 16
  return out
}

function rowStd(g: Uint8Array, W: number, y: number, l: number, r: number): number {
  let s = 0
  let s2 = 0
  for (let i = y * W + l, e = y * W + r; i < e; i++) {
    const v = g[i]
    s += v
    s2 += v * v
  }
  const n = r - l
  const m = s / n
  return Math.sqrt(Math.max(0, s2 / n - m * m))
}

function colStd(g: Uint8Array, W: number, x: number, t: number, b: number): number {
  let s = 0
  let s2 = 0
  for (let y = t; y < b; y++) {
    const v = g[y * W + x]
    s += v
    s2 += v * v
  }
  const n = b - t
  const m = s / n
  return Math.sqrt(Math.max(0, s2 / n - m * m))
}

const hist = new Int32Array(256)

/**
 * The grey level of a near-solid line (`lineFrac` of the samples within +-`lineTol` of their median), or -1 when
 * the samples are not one. Samples for which `skip` is true are left out; with under a fifth left there is no verdict.
 */
function lineLevel(g: Uint8Array, start: number, stride: number, n: number, cfg: FramingConfig, skip?: Uint8Array): number {
  hist.fill(0)
  let used = 0
  for (let k = 0, i = start; k < n; k++, i += stride) {
    if (skip?.[k]) continue
    hist[g[i]]++
    used++
  }
  if (used * 5 < n) return -1
  let acc = 0
  let med = 0
  while (med < 255 && (acc += hist[med]) < used / 2) med++
  let near = 0
  for (let v = Math.max(0, med - cfg.lineTol); v <= Math.min(255, med + cfg.lineTol); v++) near += hist[v]
  return near >= cfg.lineFrac * used ? med : -1
}

/**
 * How far to cut in from one side to get past a panel border. `level(k)` is the line level of the k-th row/column
 * counted inwards (k in [0, band]). A border is a run of same-level lines no thicker than `maxThick` whose inner
 * neighbour is something else: art, or a solid of another colour. Returns the count to cut (0 = no border).
 */
function borderDepth(level: (k: number) => number, band: number, maxThick: number, tol: number): number {
  let cut = 0
  for (let k = 0; k < band;) {
    const first = level(k)
    if (first < 0) {
      k++
      continue
    }
    let end = k + 1
    let next = level(end)
    while (end < band && next >= 0 && Math.abs(next - first) <= tol) next = level(++end)
    // `next` is the level just inside the run; a run still going at the band's end has no known inner side.
    if (end < band && end - k <= maxThick) cut = end
    k = end
  }
  return cut
}

/**
 * [left, top, right, bottom) with margins and panel borders removed, or null when nothing is left.
 * `bubbles` (panel pixels) are looked past when hunting for a border, never cut at.
 */
export function contentBox(
  g: Uint8Array,
  W: number,
  H: number,
  cfg: FramingConfig,
  bubbles: FrameBox[] = [],
): [number, number, number, number] | null {
  // Per row / per column: which samples lie inside a bubble.
  const inBubbleX = (y: number) => {
    const skip = new Uint8Array(W)
    for (const b of bubbles) if (y >= b.y1 && y < b.y2) skip.fill(1, Math.max(0, b.x1), Math.min(W, b.x2))
    return skip
  }
  const inBubbleY = (x: number) => {
    const skip = new Uint8Array(H)
    for (const b of bubbles) if (x >= b.x1 && x < b.x2) skip.fill(1, Math.max(0, b.y1), Math.min(H, b.y2))
    return skip
  }
  const maxThick = Math.max(3, Math.round(W * cfg.lineThick))

  let l = 0
  let t = 0
  let r = W
  let b = H
  for (;;) {
    const before = `${l},${t},${r},${b}`
    // a. near-uniform edge rows/columns; stripping one axis changes the other's statistics, so go round until still.
    let moved = true
    while (moved) {
      moved = false
      while (t < b && rowStd(g, W, t, l, r) < cfg.marginStd) {
        t++
        moved = true
      }
      while (b > t && rowStd(g, W, b - 1, l, r) < cfg.marginStd) {
        b--
        moved = true
      }
      while (l < r && colStd(g, W, l, t, b) < cfg.marginStd) {
        l++
        moved = true
      }
      while (r > l && colStd(g, W, r - 1, t, b) < cfg.marginStd) {
        r--
        moved = true
      }
    }
    if (l >= r || t >= b) return null
    // b. panel borders inside the outer band: cut to just inside the innermost one on each side.
    const h = b - t
    const w = r - l
    const bandY = Math.min(h - 1, Math.max(1, Math.round(h * cfg.frameBand)))
    const bandX = Math.min(w - 1, Math.max(1, Math.round(w * cfg.frameBand)))
    const row = (y: number) => lineLevel(g, y * W + l, 1, w, cfg, bubbles.length ? inBubbleX(y).subarray(l, r) : undefined)
    const col = (x: number) => lineLevel(g, t * W + x, W, h, cfg, bubbles.length ? inBubbleY(x).subarray(t, b) : undefined)
    const nt = t + borderDepth((k) => row(t + k), bandY, maxThick, cfg.lineTol)
    const nb = b - borderDepth((k) => row(b - 1 - k), bandY, maxThick, cfg.lineTol)
    const nl = l + borderDepth((k) => col(l + k), bandX, maxThick, cfg.lineTol)
    const nr = r - borderDepth((k) => col(r - 1 - k), bandX, maxThick, cfg.lineTol)
    if (nt >= nb || nl >= nr) return null
    ;[l, t, r, b] = [nl, nt, nr, nb]
    if (`${l},${t},${r},${b}` === before) return [l, t, r, b]
  }
}

/** Sum of an integral image (stride nx+1) over cells [i1,i2) x [j1,j2). */
function rect(I: Float64Array, nx: number, i1: number, j1: number, i2: number, j2: number): number {
  const s = nx + 1
  return I[j2 * s + i2] - I[j1 * s + i2] - I[j2 * s + i1] + I[j1 * s + i1]
}

export function overlap(a: FrameBox, b: FrameBox): number {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1)
  return w > 0 && h > 0 ? w * h : 0
}

export const area = (b: FrameBox) => (b.x2 - b.x1) * (b.y2 - b.y1)

/** The largest 16:9 window of the panel, centred on the bubbles, clamped to the panel. */
function textWindow({ width: W, height: H, bubbles }: FramingInput): Frame {
  const wide = (H * 16) / 9 <= W
  const w = wide ? Math.floor((H * 16) / 9) : W
  const h = wide ? H : Math.floor((W * 9) / 16)
  const cx = (Math.min(...bubbles.map((b) => b.x1)) + Math.max(...bubbles.map((b) => b.x2))) / 2
  const cy = (Math.min(...bubbles.map((b) => b.y1)) + Math.max(...bubbles.map((b) => b.y2))) / 2
  const x1 = Math.round(Math.min(W - w, Math.max(0, cx - w / 2)))
  const y1 = Math.round(Math.min(H - h, Math.max(0, cy - h / 2)))
  return [x1, y1, x1 + w, y1 + h]
}

/** A crop the scan scored (higher = better), in the same units as `FramingConfig`'s weights. */
export interface ScoredFrame {
  frame: Frame
  score: number
}

export interface FrameDebug {
  textRatio?: number
  /** Ask for the best `n` crops that differ (IoU under `distinct`); they arrive in `candidates`, best first, the winner slid like `frame`'s result. */
  collect?: { n: number; distinct: number }
  candidates?: ScoredFrame[]
}

/** The top-n scored crops that are visually different from each other, best first. */
function distinctTop(all: ScoredFrame[], n: number, distinct: number): ScoredFrame[] {
  const out: ScoredFrame[] = []
  for (const c of [...all].sort((a, b) => b.score - a.score)) {
    const [x1, y1, x2, y2] = c.frame
    const box = { x1, y1, x2, y2 }
    const close = out.some(({ frame: [a, b, c2, d] }) => {
      const o = overlap(box, { x1: a, y1: b, x2: c2, y2: d })
      return o / (area(box) + (c2 - a) * (d - b) - o) >= distinct
    })
    if (!close) out.push(c)
    if (out.length === n) break
  }
  return out
}

/**
 * `debug.textRatio` receives masked / unmasked saliency, the number `textOnlyFrac` is compared with.
 * `debug.collect` also returns the runners-up (plan 37 B2: a model picks among them); a panel the rule answers without
 * a scan (text-only window, no usable content) leaves `candidates` unset: there is nothing to choose between.
 */
export function frame(input: FramingInput, cfg: FramingConfig, debug?: FrameDebug): Frame {
  const { width: W, height: H, gray: g } = input
  const full: Frame = [0, 0, W, H]
  const cb = contentBox(g, W, H, cfg, input.bubbles)
  if (!cb) return full
  const [cl, ct, cr, cbt] = cb
  const content: Frame = [cl, ct, cr, cbt]
  const cw = cr - cl
  const ch = cbt - ct

  // Boxes are clipped to the content box: a margin-expanded face poking over a stripped border must not
  // make every candidate "cut" it. Whether a face is a subject (big) is judged on the box as detected.
  const clip = (b: FrameBox): FrameBox => ({
    x1: Math.max(b.x1, cl),
    y1: Math.max(b.y1, ct),
    x2: Math.min(b.x2, cr),
    y2: Math.min(b.y2, cbt),
  })
  const faces = input.faces
    .filter((f) => Math.min(f.x2 - f.x1, f.y2 - f.y1) >= cfg.minFacePx)
    .map(clip)
    .filter((f) => area(f) > 0)
  const bubbles = input.bubbles.map(clip).filter((b) => area(b) > 0)

  // 2. Saliency per cell: mean Sobel |gx|+|gy| (L1: no sqrt in the hot loop). The 1px ring of the content box is
  // skipped so the stripped border's edge never reads as content.
  const cell = cfg.cell
  const nx = Math.ceil(cw / cell)
  const ny = Math.ceil(ch / cell)
  const sums = new Float64Array(nx * ny)
  const xCell = new Int32Array(cw)
  for (let x = 0; x < cw; x++) xCell[x] = Math.floor(x / cell)
  for (let y = ct + 1; y < cbt - 1; y++) {
    const rowBase = Math.floor((y - ct) / cell) * nx
    const o = y * W
    for (let x = cl + 1; x < cr - 1; x++) {
      const i = o + x
      const a = g[i - W - 1]
      const b = g[i - W]
      const c = g[i - W + 1]
      const d = g[i - 1]
      const f = g[i + 1]
      const p = g[i + W - 1]
      const q = g[i + W]
      const s = g[i + W + 1]
      const gx = c + 2 * f + s - (a + 2 * d + p)
      const gy = p + 2 * q + s - (a + 2 * b + c)
      sums[rowBase + xCell[x - cl]] += (gx < 0 ? -gx : gx) + (gy < 0 ? -gy : gy)
    }
  }
  // Integral images over the cell grid make every candidate's score O(1) in its size.
  const stride = nx + 1
  const sal = new Float64Array(stride * (ny + 1))
  const salRaw = new Float64Array(stride * (ny + 1))
  const blank = new Float64Array(stride * (ny + 1))
  for (let j = 0; j < ny; j++) {
    const y1 = ct + j * cell
    const y2 = Math.min(cbt, y1 + cell)
    for (let i = 0; i < nx; i++) {
      const x1 = cl + i * cell
      const x2 = Math.min(cr, x1 + cell)
      const mean = sums[j * nx + i] / ((x2 - x1) * (y2 - y1))
      const cellBox = { x1, y1, x2, y2 }
      const masked = bubbles.some((bb) => overlap(cellBox, bb) > 0)
      // Blank is judged on the raw value: a bubble full of text is busy, an empty one is blank.
      const k = (j + 1) * stride + i + 1
      sal[k] = (masked ? 0 : mean) + sal[k - 1] + sal[k - stride] - sal[k - stride - 1]
      salRaw[k] = mean + salRaw[k - 1] + salRaw[k - stride] - salRaw[k - stride - 1]
      blank[k] = (mean < cfg.blankThresh ? 1 : 0) + blank[k - 1] + blank[k - stride] - blank[k - stride - 1]
    }
  }
  const total = rect(sal, nx, 0, 0, nx, ny)
  const rawTotal = rect(salRaw, nx, 0, 0, nx, ny)
  if (debug) debug.textRatio = rawTotal > 0 ? total / rawTotal : 1
  if (input.bubbles.length > 0 && total < cfg.textOnlyFrac * rawTotal) return textWindow(input)
  if (total <= 0) return content

  // Subject faces' centroid, area-weighted; independent of the crop.
  let fa = 0
  let fcx = 0
  let fcy = 0
  for (const f of faces) {
    const a = area(f)
    fa += a
    fcx += ((f.x1 + f.x2) / 2) * a
    fcy += ((f.y1 + f.y2) / 2) * a
  }
  fcx /= fa
  fcy /= fa

  // 3. Candidates.
  const K = Math.max(1, Math.round(1 / cfg.posStep))
  let best: Frame | null = null
  let bestScore = -Infinity
  let bestKeep = 0
  const all: ScoredFrame[] = []
  for (const { key, ratio } of PRESETS) {
    const bw = Math.min(cw, ch * ratio)
    const bh = bw / ratio
    for (let s = 0; s < cfg.sizeSteps; s++) {
      const scale = cfg.sizeSteps === 1 ? 1 : 1 - ((1 - cfg.minScale) * s) / (cfg.sizeSteps - 1)
      const w = Math.max(1, Math.min(cw, Math.round(bw * scale)))
      const h = Math.max(1, Math.min(ch, Math.round(bh * scale)))
      const rx = cw - w
      const ry = ch - h
      const kx = rx >= 1 ? K : 0
      const ky = ry >= 1 ? K : 0
      for (let jy = 0; jy <= ky; jy++) {
        const y1 = ct + Math.round(ky ? (ry * jy) / ky : ry / 2)
        const y2 = y1 + h
        const j1 = Math.min(ny - 1, Math.max(0, Math.round((y1 - ct) / cell)))
        const j2 = Math.min(ny, Math.max(j1 + 1, Math.round((y2 - ct) / cell)))
        for (let jx = 0; jx <= kx; jx++) {
          const x1 = cl + Math.round(kx ? (rx * jx) / kx : rx / 2)
          const x2 = x1 + w
          if (faces.some((f) => f.x1 < x1 || f.x2 > x2 || f.y1 < y1 || f.y2 > y2)) continue
          const i1 = Math.min(nx - 1, Math.max(0, Math.round((x1 - cl) / cell)))
          const i2 = Math.min(nx, Math.max(i1 + 1, Math.round((x2 - cl) / cell)))
          const kept = rect(sal, nx, i1, j1, i2, j2)
          const keep = kept / total
          const blankFrac = rect(blank, nx, i1, j1, i2, j2) / ((i2 - i1) * (j2 - j1))
          const crop = { x1, y1, x2, y2 }
          let bubblePenalty = 0
          let lettering = false
          for (const bb of bubbles) {
            const ov = overlap(crop, bb)
            if (ov > cfg.maxInBubble * w * h) lettering = true
            const inside = ov / area(bb)
            bubblePenalty += Math.min(inside, 1 - inside) * 2
          }
          if (lettering) continue
          const faceTerm = fa > 0 ? 1 - Math.min(1, Math.hypot(fcx - (x1 + x2) / 2, fcy - (y1 + y2) / 2) / Math.hypot(w / 2, h / 2)) : 0
          const score =
            cfg.wContent * keep +
            (key === '16:9' ? cfg.w169 : 0) +
            cfg.wFace * faceTerm -
            cfg.wBubble * bubblePenalty -
            cfg.wBlank * blankFrac
          if (debug?.collect) all.push({ frame: [x1, y1, x2, y2], score })
          if (score > bestScore) {
            bestScore = score
            bestKeep = keep
            best = [x1, y1, x2, y2]
          }
        }
      }
    }
  }
  if (debug?.collect)
    debug.candidates = distinctTop(all, debug.collect.n, debug.collect.distinct).map((c) => ({
      ...c,
      frame: slideOffBubbles(c.frame, bubbles, faces, content),
    }))
  // 5. No preset holds the faces, or the ratio break (off when keepMin is 0): the content box at its own shape.
  if (!best || bestKeep < cfg.keepMin) return contentOffBubbles(content, input.bubbles, faces)
  // 4. Slide off the bubbles the winner's edges cut through.
  return slideOffBubbles(best, bubbles, faces, content)
}

/**
 * The content box as a frame. Its top and bottom can land inside an edge bubble (the white above a bubble's
 * lettering is stripped as margin), so an edge that runs through a bubble is moved to leave that bubble out,
 * or, where that would cut a subject face, to take the whole bubble in.
 */
function contentOffBubbles(content: Frame, bubbles: FrameBox[], faces: FrameBox[]): Frame {
  const [x1, , x2] = content
  let [, y1, , y2] = content
  const across = (b: FrameBox) => b.x1 < x2 && b.x2 > x1
  const top = bubbles.filter((b) => across(b) && b.y1 < y1 && y1 < b.y2)
  if (top.length) {
    const below = Math.max(...top.map((b) => b.y2))
    y1 = below < y2 && !faces.some((f) => f.y1 < below) ? below : Math.max(0, Math.min(...top.map((b) => b.y1)))
  }
  const bottom = bubbles.filter((b) => across(b) && b.y1 < y2 && y2 < b.y2)
  if (bottom.length) {
    const above = Math.min(...bottom.map((b) => b.y1))
    y2 = above > y1 && !faces.some((f) => f.y2 > above) ? above : Math.max(...bottom.map((b) => b.y2))
  }
  return [x1, y1, x2, y2]
}

/**
 * Moves the frame, size unchanged, along each axis by the smallest step that leaves fewer bubbles cut by its
 * edges on that axis: far enough to leave a bubble out, or to take all of it in. Never out of the content box,
 * never off a subject face, never more than half the frame's own length.
 */
function slideOffBubbles(frame: Frame, bubbles: FrameBox[], faces: FrameBox[], content: Frame): Frame {
  let [x1, y1, x2, y2] = frame
  for (const axis of ['y', 'x'] as const) {
    const lo = axis === 'y' ? 'y1' : 'x1'
    const hi = axis === 'y' ? 'y2' : 'x2'
    const [a, b] = axis === 'y' ? [y1, y2] : [x1, x2]
    const [min, max] = axis === 'y' ? [content[1], content[3]] : [content[0], content[2]]
    const at = (d: number): FrameBox => (axis === 'y' ? { x1, y1: y1 + d, x2, y2: y2 + d } : { x1: x1 + d, y1, x2: x2 + d, y2 })
    // A bubble is cut when it overlaps the frame and one of the frame's two edges on this axis runs through it.
    const cuts = (d: number) => {
      const f = at(d)
      return bubbles.filter((bb) => overlap(f, bb) > 0 && ((bb[lo] < f[lo] && f[lo] < bb[hi]) || (bb[lo] < f[hi] && f[hi] < bb[hi]))).length
    }
    const now = cuts(0)
    if (now === 0) continue
    let bestD = 0
    let bestCuts = now
    for (const bb of bubbles) {
      // Leave it out past the near edge / take it in at the near edge, then the same for the far edge.
      for (const d of [bb[hi] - a, bb[lo] - a, bb[lo] - b, bb[hi] - b]) {
        if (d === 0 || Math.abs(d) > (b - a) / 2 || a + d < min || b + d > max) continue
        const f = at(d)
        if (faces.some((fc) => fc.x1 < f.x1 || fc.x2 > f.x2 || fc.y1 < f.y1 || fc.y2 > f.y2)) continue
        const c = cuts(d)
        if (c < bestCuts || (c === bestCuts && bestD !== 0 && Math.abs(d) < Math.abs(bestD))) {
          bestCuts = c
          bestD = d
        }
      }
    }
    if (axis === 'y') {
      y1 += bestD
      y2 += bestD
    } else {
      x1 += bestD
      x2 += bestD
    }
  }
  return [x1, y1, x2, y2]
}
