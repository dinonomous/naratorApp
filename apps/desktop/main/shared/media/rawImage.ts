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
  const { data, info } = await (window ? pipeline.extract(window) : pipeline)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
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

/**
 * Interleaved HWC bytes -> the planar CHW float32 tensor every ONNX vision
 * model here wants, normalized as `(x/255 - mean[c]) / std[c]`.
 *
 * Written as one sequential write per channel plane rather than the obvious
 * y/x/c triple loop: same result, but the hot array is written in order instead
 * of strided across three planes.
 */
export function packCHW(
  img: RawImage,
  mean: readonly number[] = [0, 0, 0],
  std: readonly number[] = [1, 1, 1],
): Float32Array {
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
