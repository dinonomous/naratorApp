import { Tensor } from 'onnxruntime-node'
import { cropRaw, resizeBilinear, type RawImage } from '../shared/media/rawImage'
import { OCR_CHARS, ctcDecode, type OcrBox } from './ocrDecode'

/**
 * The PP-OCR pair's two forward passes, minus the sessions: the text detector (DB) and the line
 * recognizer (CTC). Shared by both jobs of the cleaning worker, which reads text (vision's
 * text-only panels) and finds it to remove it. Decode and box logic are the pure ./ocrDecode.
 */

/** What both models need from a session; ManagedSession satisfies it. */
export interface OcrSession {
  readonly inputNames: readonly string[]
  readonly outputNames: readonly string[]
  run(feeds: Record<string, Tensor>): Promise<Record<string, unknown>>
}

type Output = { data: Float32Array; dims: readonly number[] }

const DET_MEAN = [0.485, 0.456, 0.406]
const DET_STD = [0.229, 0.224, 0.225]
const LINE_HEIGHT = 48
const MAX_LINE_WIDTH = 1280

/** Per-pixel probability that the pixel is text, at the image's own size. */
export async function textProbability(session: OcrSession, image: RawImage): Promise<Float32Array> {
  // The detector wants both sides a multiple of 32; the extra rows and columns repeat the last pixel.
  const h = Math.ceil(image.height / 32) * 32
  const w = Math.ceil(image.width / 32) * 32
  const input = new Float32Array(3 * h * w)
  for (let y = 0; y < h; y++) {
    const sy = Math.min(image.height - 1, y)
    for (let x = 0; x < w; x++) {
      const p = (sy * image.width + Math.min(image.width - 1, x)) * 3
      const i = y * w + x
      for (let c = 0; c < 3; c++) input[c * h * w + i] = (image.data[p + c] / 255 - DET_MEAN[c]) / DET_STD[c]
    }
  }
  const result = await session.run({ [session.inputNames[0]]: new Tensor('float32', input, [1, 3, h, w]) })
  const output = result[session.outputNames[0]] as Output
  const oh = output.dims[2]
  const ow = output.dims[3]
  const probability = new Float32Array(image.width * image.height)
  for (let y = 0; y < image.height; y++) {
    const row = Math.min(oh - 1, Math.floor((y * oh) / h)) * ow
    for (let x = 0; x < image.width; x++) probability[y * image.width + x] = output.data[row + Math.min(ow - 1, Math.floor((x * ow) / w))]
  }
  return probability
}

/**
 * One line of text, fed as PaddleOCR feeds it: cv2-bilinear to 48px high, BGR. Nearest-neighbour
 * sampling in RGB (what this used to do) drops thin strokes and misreads condensed lettering.
 */
export async function recognizeLine(session: OcrSession, image: RawImage, box: OcrBox): Promise<{ text: string; confidence: number }> {
  const line = cropRaw(image, { left: box.x1, top: box.y1, width: box.x2 - box.x1, height: box.y2 - box.y1 })
  if (!line) return { text: '', confidence: 0 }
  const output = await runLine(session, line)
  const classes = output.dims[2]
  // A recognizer trained on another dictionary would decode to confident nonsense.
  if (classes !== OCR_CHARS.length + 1) throw new Error(`text-recognizer has ${classes} classes, the dictionary has ${OCR_CHARS.length + 1}`)
  return ctcDecode(output.data, output.dims[1], classes)
}

/**
 * Whether a recognizer emits ANY character for this region at `minConfidence` — the cleaner's test
 * that an unboxed detector hit is lettering and not line art. What it reads is irrelevant (stylized
 * SFX come out as junk), so no dictionary is needed: on the Korean recognizer, art reads as nothing
 * (1 of 59 false hits on fingers, cloth and debris passed at 0.2, 2026-10-15). A tall region is
 * also tried turned both ways, for vertical lettering.
 */
export async function readsAsText(session: OcrSession, image: RawImage, box: OcrBox, minConfidence: number): Promise<boolean> {
  const region = cropRaw(image, { left: box.x1, top: box.y1, width: box.x2 - box.x1, height: box.y2 - box.y1 })
  if (!region) return false
  const tries = region.height > 1.3 * region.width ? [region, rotate90(region, true), rotate90(region, false)] : [region]
  for (const line of tries) {
    const output = await runLine(session, line)
    const { text, confidence } = ctcDecode(output.data, output.dims[1], output.dims[2], Array<string>(output.dims[2]).fill('x'))
    if (text && confidence >= minConfidence) return true
  }
  return false
}

/** One line through a CTC recognizer, fed as PaddleOCR feeds it. */
async function runLine(session: OcrSession, line: RawImage): Promise<Output> {
  const w = Math.min(MAX_LINE_WIDTH, Math.max(8, Math.round((LINE_HEIGHT * line.width) / line.height)))
  const { data } = resizeBilinear(line, w, LINE_HEIGHT)
  const area = LINE_HEIGHT * w
  const input = new Float32Array(3 * area)
  for (let i = 0; i < area; i++) for (let c = 0; c < 3; c++) input[c * area + i] = data[i * 3 + 2 - c] / 127.5 - 1
  const result = await session.run({ [session.inputNames[0]]: new Tensor('float32', input, [1, 3, LINE_HEIGHT, w]) })
  return result[session.outputNames[0]] as Output
}

/** A quarter turn, clockwise or not. */
function rotate90(img: RawImage, clockwise: boolean): RawImage {
  const { width: W, height: H, channels: C } = img
  const data = Buffer.alloc(W * H * C)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const nx = clockwise ? H - 1 - y : y
      const ny = clockwise ? x : W - 1 - x
      img.data.copy(data, (ny * H + nx) * C, (y * W + x) * C, (y * W + x) * C + C)
    }
  return { data, width: H, height: W, channels: C }
}
