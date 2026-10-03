import { PRESETS } from './framingPresets'

/**
 * Auto video frame for one panel: a scored crop search, no model. PURE and import-free (bar the preset list)
 * so tools/checks/framing.check.ts runs it under plain node; every number arrives in `cfg`
 * (`castConfig.framing`).
 *
 * 1. Content box: strip near-uniform edge rows/columns (white margins, black borders), then panel frame
 *    LINES inside the outer band, until stable. Nothing left -> the full panel.
 * 2. Saliency: Sobel magnitude pooled into cells; cells touching a bubble are zeroed (text is high-edge).
 *    A text-only panel (saliency almost all inside bubbles, a flat ground) gets the largest 16:9 window of the
 *    PANEL centred on its bubbles. Not the content box: step 1 strips the white inside a bubble as margin, so the
 *    content box is the lettering, and the hand trims (measured) keep the white and use a 16:9 window.
 * 3. Candidates: every preset ratio x size x position inside the content box. Faces of at least `minFacePx`
 *    must be wholly inside, and a crop may not lie mostly (`maxInBubble`) inside one bubble. Score rewards saliency
 *    kept, a centred face group and the 16:9 preset (the video is 16:9); it penalises half-cut bubbles and blank
 *    area. (A saliency-DENSITY term against the bias towards big crops was tried and lost 0.01-0.03 mean IoU.)
 * 4. Ratio break: the best crop keeps too little of the content's saliency (art panel), or none satisfies the
 *    faces -> the content box at its own shape (the video already pans tall images).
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

/** Near-solid line of any colour: `lineFrac` of the samples within +-`lineTol` of their median. */
function isLine(g: Uint8Array, start: number, stride: number, n: number, cfg: FramingConfig): boolean {
  hist.fill(0)
  for (let k = 0, i = start; k < n; k++, i += stride) hist[g[i]]++
  let acc = 0
  let med = 0
  while (med < 255 && (acc += hist[med]) < n / 2) med++
  let near = 0
  for (let v = Math.max(0, med - cfg.lineTol); v <= Math.min(255, med + cfg.lineTol); v++) near += hist[v]
  return near >= cfg.lineFrac * n
}

/** [left, top, right, bottom) with margins, borders and frame lines removed, or null when nothing is left. */
export function contentBox(g: Uint8Array, W: number, H: number, cfg: FramingConfig): [number, number, number, number] | null {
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
    // b. frame lines inside the outer band: cut up to the innermost one on each side.
    const bandY = Math.max(1, Math.round((b - t) * cfg.frameBand))
    const bandX = Math.max(1, Math.round((r - l) * cfg.frameBand))
    const h = b - t
    const w = r - l
    let nt = t
    let nb = b
    let nl = l
    let nr = r
    for (let y = t; y < Math.min(b, t + bandY); y++) if (isLine(g, y * W + l, 1, w, cfg)) nt = y + 1
    for (let y = b - 1; y >= Math.max(t, b - bandY); y--) if (isLine(g, y * W + l, 1, w, cfg)) nb = y
    for (let x = l; x < Math.min(r, l + bandX); x++) if (isLine(g, t * W + x, W, h, cfg)) nl = x + 1
    for (let x = r - 1; x >= Math.max(l, r - bandX); x--) if (isLine(g, t * W + x, W, h, cfg)) nr = x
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

function overlap(a: FrameBox, b: FrameBox): number {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1)
  return w > 0 && h > 0 ? w * h : 0
}

const area = (b: FrameBox) => (b.x2 - b.x1) * (b.y2 - b.y1)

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

/** `debug.textRatio` receives masked / unmasked saliency, the number `textOnlyFrac` is compared with. */
export function frame(input: FramingInput, cfg: FramingConfig, debug?: { textRatio?: number }): Frame {
  const { width: W, height: H, gray: g } = input
  const full: Frame = [0, 0, W, H]
  const cb = contentBox(g, W, H, cfg)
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
          if (score > bestScore) {
            bestScore = score
            bestKeep = keep
            best = [x1, y1, x2, y2]
          }
        }
      }
    }
  }
  // 4. Ratio break.
  return best && bestKeep >= cfg.keepMin ? best : content
}
