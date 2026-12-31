import sharp, { type SharpOptions } from 'sharp'
import { computeLetterbox } from './panelGeometry'

/**
 * Uncompressed pixels as the currency between stages.
 *
 * The cast pipeline used to hand PNG buffers from step to step — crop a panel,
 * encode PNG, decode it again to detect, encode each face crop, decode it again
 * to embed. Four codec round-trips per face for bytes that never left the
 * process. Passing decoded pixels instead deletes all of them, and makes
 * `cropRaw` a memcpy rather than a decode.
 *
 * Deliberately sharp-light: `cropRaw` and `packCHW` are plain typed-array work,
 * so `tools/checks/rawImage.check.ts` runs them under bare node.
 */
export interface RawImage {
  data: Buffer
  width: number
  height: number
  /** Always 3 here — `decodeImage` drops alpha, and every consumer assumes RGB. */
  channels: number
}

/** The `sharp()` second argument that reads a RawImage back in without a decode. */
export function rawInput(img: RawImage): SharpOptions {
  return { raw: { width: img.width, height: img.height, channels: img.channels as 3 } }
}

/**
 * Decodes once, to RGB, optionally cropping in the same pass.
 * `limitInputPixels: false` because a webtoon chapter is
 * a single strip that routinely passes libvips' default 268MP guard (one real
 * chapter here is 720x104885), and these are files the user themselves imported.
 */
export async function decodeImage(
  src: string | Buffer,
  window?: { left: number; top: number; width: number; height: number },
): Promise<RawImage> {
  const pipeline = sharp(src, { sequentialRead: true, limitInputPixels: false })
  const { data, info } = await (window ? pipeline.extract(window) : pipeline).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height, channels: info.channels }
}

/** Sub-rectangle as its own RawImage, clamped to the source. Null when nothing is left after clamping. */
export function cropRaw(img: RawImage, box: { left: number; top: number; width: number; height: number }): RawImage | null {
  const C = img.channels
  const left = Math.max(0, Math.round(box.left))
  const top = Math.max(0, Math.round(box.top))
  const width = Math.min(img.width - left, Math.round(box.width))
  const height = Math.min(img.height - top, Math.round(box.height))
  if (width <= 0 || height <= 0) return null

  const out = Buffer.allocUnsafe(width * height * C)
  const rowBytes = width * C
  for (let y = 0; y < height; y++) {
    const start = ((top + y) * img.width + left) * C
    img.data.copy(out, y * rowBytes, start, start + rowBytes)
  }
  return { data: out, width, height, channels: C }
}

/** Clockwise quarter turns (1 = 90°, 2 = 180°, 3 = 270°) as raw pixels; other counts return the same image. */
export function rotateRawImage(img: RawImage, quarterTurns: number): RawImage {
  const turns = ((Math.round(quarterTurns) % 4) + 4) % 4
  if (turns === 0) return img
  const { data, width: w, height: h, channels: c } = img
  const outW = turns % 2 === 1 ? h : w
  const outH = turns % 2 === 1 ? w : h
  const out = Buffer.allocUnsafe(outW * outH * c)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let dx: number
      let dy: number
      if (turns === 1) {
        dx = h - 1 - y
        dy = x
      } else if (turns === 2) {
        dx = w - 1 - x
        dy = h - 1 - y
      } else {
        dx = y
        dy = w - 1 - x
      }
      const src = (y * w + x) * c
      data.copy(out, (dy * outW + dx) * c, src, src + c)
    }
  }
  return { data: out, width: outW, height: outH, channels: c }
}

/**
 * Interleaved HWC bytes -> the planar CHW float32 tensor every ONNX vision
 * model here wants, normalized as `(x/255 - mean[c]) / std[c]`.
 *
 * Written as one sequential write per channel plane rather than the obvious
 * y/x/c triple loop: same result, but the hot array is written in order instead
 * of strided across three planes.
 */
export function packCHW(img: RawImage, mean: readonly number[] = [0, 0, 0], std: readonly number[] = [1, 1, 1]): Float32Array {
  const { data, width, height, channels } = img
  const plane = width * height
  const out = new Float32Array(channels * plane)
  for (let c = 0; c < channels; c++) {
    const offset = c * plane
    const m = mean[c]
    const s = std[c]
    for (let i = 0, px = c; i < plane; i++, px += channels) {
      out[offset + i] = (data[px] / 255 - m) / s
    }
  }
  return out
}

/**
 * cv2.resize(..., INTER_LINEAR) for 8-bit RGB: half-pixel centres, edge clamp, NO antialias, and cv2's
 * 11-bit fixed-point weights and its SIMD vertical rounding (so the bytes match, not just the shape). Not sharp, on purpose: sharp
 * antialiases when it downsizes, but the detectors were trained and evaluated through cv2, and the
 * difference is real (facebubble faces on real panels: up to 9.53px box drift with sharp, 0.00px with this).
 */
export function resizeBilinear(img: RawImage, width: number, height: number): RawImage {
  const C = img.channels
  // Per output index: the two source taps (idx, lo) and its 2048-scaled weight pair (cv2's saturate_cast<short>, i.e. round-half-even).
  const taps = (srcLen: number, dstLen: number, zeroEdge: boolean) => {
    const idx = new Int32Array(dstLen)
    const lo = new Int32Array(dstLen)
    const w1 = new Int32Array(dstLen)
    for (let i = 0; i < dstLen; i++) {
      let f = ((i + 0.5) * srcLen) / dstLen - 0.5
      let s = Math.floor(f)
      f -= s
      // cv2 zeroes the weight past the edge for x only; for y it keeps the split and clamps both rows (it changes rounding).
      if (zeroEdge) {
        if (s < 0) [s, f] = [0, 0]
        else if (s >= srcLen - 1) [s, f] = [srcLen - 1, 0]
      }
      idx[i] = Math.min(Math.max(s, 0), srcLen - 1)
      lo[i] = Math.min(Math.max(s + 1, 0), srcLen - 1)
      const x = f * 2048
      const r = Math.round(x)
      w1[i] = Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r
    }
    return { idx, lo, w1 }
  }
  const X = taps(img.width, width, true)
  const Y = taps(img.height, height, false)
  const out = Buffer.allocUnsafe(width * height * C)
  const row0 = new Int32Array(width * C)
  const row1 = new Int32Array(width * C)
  const horizontal = (sy: number, row: Int32Array) => {
    const base = sy * img.width * C
    for (let x = 0; x < width; x++) {
      const a = base + X.idx[x] * C
      const b = base + X.lo[x] * C
      for (let c = 0; c < C; c++) row[x * C + c] = img.data[a + c] * (2048 - X.w1[x]) + img.data[b + c] * X.w1[x]
    }
  }
  for (let y = 0; y < height; y++) {
    horizontal(Y.idx[y], row0)
    horizontal(Y.lo[y], row1)
    const b1 = Y.w1[y]
    const b0 = 2048 - b1
    for (let i = 0; i < row0.length; i++) out[y * width * C + i] = (((b0 * (row0[i] >> 4)) >> 16) + ((b1 * (row1[i] >> 4)) >> 16) + 2) >> 2
  }
  return { data: out, width, height, channels: C }
}

/**
 * YOLOX ValTransform (`preproc`, d872c71) as a ready-to-run CHW tensor for the panel detector: BGR (training read
 * PNGs with cv2.imread), one scale `r = min(inH/h, inW/w)`, cv2-exact bilinear resize to (int(w*r), int(h*r)),
 * placed top-left on a 114 canvas, values 0-255 (no /255, no mean/std). `r` maps boxes back (decodeYolox).
 */
export function yoloxTensor(img: RawImage, inH: number, inW: number): { data: Float32Array; r: number } {
  const r = Math.min(inH / img.height, inW / img.width)
  const w = Math.floor(img.width * r)
  const h = Math.floor(img.height * r)
  const small = resizeBilinear(img, w, h)
  const plane = inH * inW
  const data = new Float32Array(3 * plane).fill(114)
  for (let c = 0; c < 3; c++) {
    const src = 2 - c // RGB -> BGR
    for (let y = 0; y < h; y++) {
      for (let x = 0, px = y * w * 3 + src, dst = c * plane + y * inW; x < w; x++, px += 3) data[dst + x] = small.data[px]
    }
  }
  return { data, r }
}

/**
 * Ultralytics' default letterbox — scale to fit, pad with mid-gray (114) — as a
 * ready-to-run CHW tensor. Pairs with `computeLetterbox`, which the caller uses
 * to map the boxes back out.
 */
export async function letterboxTensor(img: RawImage, imgsz: number): Promise<Float32Array> {
  const { newWidth, newHeight, padLeft, padTop } = computeLetterbox(img.width, img.height, imgsz)
  const { data, info } = await sharp(img.data, rawInput(img))
    .resize(newWidth, newHeight)
    .extend({
      top: padTop,
      bottom: imgsz - newHeight - padTop,
      left: padLeft,
      right: imgsz - newWidth - padLeft,
      background: { r: 114, g: 114, b: 114 },
    })
    .raw()
    .toBuffer({ resolveWithObject: true })
  return packCHW({ data, width: info.width, height: info.height, channels: info.channels })
}
