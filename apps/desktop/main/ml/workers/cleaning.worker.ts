import { workerData } from 'piscina'
import { Tensor } from 'onnxruntime-node'
import { ManagedSession, type ByteSource, type SessionTuning } from '../session'
import { decryptModel } from '../modelFormat'
import type { ModelSource } from '../modelSource'
import { textCandidateBoxes, textMask, unboxedGroups, type TextMaskBox } from '../../features/cleaning/textMask'
import { CLEANING } from '../../features/cleaning/cleaning.config'
import type { RawImage } from '../../shared/media/rawImage'
import { mergeIntoLines, unclip, type OcrLine } from '../ocrDecode'
import { readsAsText, recognizeLine, textProbability, type OcrSession } from '../ppocr'
import { LAMA_SIZE, inpaint } from '../lamaInpaint'

/**
 * Piscina worker for everything that needs the text models: READING a panel's text (vision's
 * text-only panels) and REMOVING it (the clean stage). One worker because both start from the same
 * text detector (multilingual: it finds Korean or Chinese lettering as readily as English; only the
 * recognizer, which reading alone uses, is English), and one serialized queue is what the GPU providers want (ml/inferenceQueue.ts).
 * Electron-free; the passes themselves live in ../ppocr and ../lamaInpaint.
 */

type ModelName = 'detector' | 'recognizer' | 'recognizerKo' | 'lama'
const LABELS: Record<ModelName, string> = { detector: 'text-detector', recognizer: 'text-recognizer', recognizerKo: 'text-recognizer-ko', lama: 'lama' }
// recognizerKo is optional: a build whose model store does not list it yet still cleans, on the rescue rule alone.
const { tuning, ...models } = workerData as Record<Exclude<ModelName, 'recognizerKo'>, ModelSource> & { recognizerKo?: ModelSource; tuning?: SessionTuning }

/** Opened on first use: reading never loads LaMa, and removing never loads the recognizer. */
const sessions: Partial<Record<ModelName, Promise<ManagedSession>>> = {}
function session(name: ModelName): Promise<OcrSession> {
  const model = models[name]
  if (!model) throw new Error(`${LABELS[name]} is not available`)
  const source: ByteSource = model.key ? () => decryptModel(model.path, Buffer.from(model.key!), model.aad!) : () => Promise.resolve(model.path)
  // LaMa takes the GPU like the rest. The int8 OpenCV Zoo export it replaced painted every hole pure
  // white on WebGPU (its quantized ops, not LaMa); this fp32 one matches CPU exactly there and runs a
  // 512 window in 1.3s against 6.6s on CPU (Radeon 780M, 2026-10-15).
  return (sessions[name] ??= ManagedSession.open(source, LABELS[name], tuning)) as Promise<OcrSession>
}

/** Remove the text: returns the panel's pixels (RGB) with the lettering painted out. */
export interface CleaningInput {
  image: RawImage
  bubbles: TextMaskBox[]
  freeText: TextMaskBox[]
  faces: TextMaskBox[]
}

/** Read the text: returns every line found, unordered (features/vision/textOnly.ts). */
export interface ReadInput {
  read: true
  image: RawImage
}

/** One export because the pool is one serialized queue; the task's shape picks the job. */
export default function run(input: CleaningInput | ReadInput): Promise<Buffer | OcrLine[]> {
  // The pixels arrive structured-cloned: a Uint8Array, not the Buffer the raw-image helpers copy from.
  const { data } = input.image
  const image = { ...input.image, data: Buffer.from(data.buffer, data.byteOffset, data.byteLength) }
  return 'read' in input ? read(image) : clean({ ...input, image })
}

async function read(image: RawImage): Promise<OcrLine[]> {
  const probability = await textProbability(await session('detector'), image)
  const regions = textCandidateBoxes(probability, image.width, image.height).filter((r) => r.x2 - r.x1 >= 4 && r.y2 - r.y1 >= 4)
  const lines: OcrLine[] = []
  for (const line of mergeIntoLines(regions)) {
    const box = unclip(line, image.width, image.height)
    const { text, confidence } = await recognizeLine(await session('recognizer'), image, box)
    if (text) lines.push({ box, text, confidence })
  }
  return lines
}

/** A word's box with a margin, as the recognizer wants a line: lettering touching the crop edge reads worse. */
function padded(box: TextMaskBox, image: RawImage): TextMaskBox {
  const m = Math.round(0.15 * Math.max(box.x2 - box.x1, box.y2 - box.y1)) + 4
  return { x1: Math.max(0, box.x1 - m), y1: Math.max(0, box.y1 - m), x2: Math.min(image.width, box.x2 + m), y2: Math.min(image.height, box.y2 + m) }
}

async function clean({ image, bubbles, freeText, faces }: CleaningInput): Promise<Buffer> {
  const probability = await textProbability(await session('detector'), image)
  const input = { probability, width: image.width, height: image.height, bubbles, freeText, faces }
  const readable: boolean[] = []
  if (models.recognizerKo) {
    const reader = await session('recognizerKo')
    for (const box of unboxedGroups(input)) readable.push(await readsAsText(reader, image, padded(box, image), CLEANING.readConfidence))
  }
  const mask = textMask({ ...input, readable })
  if (!mask.includes(1)) return image.data

  const lama = await session('lama')
  return inpaint(
    image,
    mask,
    async (pixels, hole) => {
      const result = await lama.run({
        [lama.inputNames[0]]: new Tensor('float32', pixels, [1, 3, LAMA_SIZE, LAMA_SIZE]),
        [lama.inputNames[1]]: new Tensor('float32', hole, [1, 1, LAMA_SIZE, LAMA_SIZE]),
      })
      return (result[lama.outputNames[0]] as { data: Float32Array }).data
    },
    CLEANING.lamaContext,
  )
}
