import { workerData } from 'piscina'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import sharp from 'sharp'
import { computeLetterbox } from '~/shared/media/panelGeometry'

/**
 * Piscina worker for YOLO panel detection — runs inside its own worker
 * thread so a chapter's sliding-window inference never blocks the Electron
 * main process's event loop (which also owns tRPC/IPC). The model path is
 * supplied via `workerData` rather than resolved here, since Electron's
 * `app` API isn't reliably available in a plain worker_threads context (see
 * main/ml/onnx.ts).
 *
 * Does letterbox preprocessing + raw inference only — decode (box
 * extraction) and both NMS passes (ultralytics' own per-window pass, then the
 * cross-window `global_nms`) live in main/features/chunking/chunk.ts (Phase 4), which
 * calls this once per sliding-window crop.
 */

const { modelPath } = workerData as { modelPath: string }

let sessionPromise: Promise<InferenceSession> | undefined
function getSession(): Promise<InferenceSession> {
  if (!sessionPromise) {
    sessionPromise = InferenceSession.create(modelPath, { executionProviders: ['cpu'] })
  }
  return sessionPromise
}

export interface YoloDetectInput {
  /** Raw bytes of the window crop (any format sharp can decode). */
  imageBuffer: Buffer
  imgsz: number
}

export interface YoloDetectOutput {
  /** Flattened `[1, 5, N]` output tensor data — 4 box coords + 1 confidence per anchor. */
  data: number[]
  dims: number[]
}

export default async function detect(input: YoloDetectInput): Promise<YoloDetectOutput> {
  const session = await getSession()

  const meta = await sharp(input.imageBuffer).metadata()
  const w = meta.width ?? 0
  const h = meta.height ?? 0
  const { newWidth, newHeight, padLeft, padTop } = computeLetterbox(w, h, input.imgsz)
  const padRight = input.imgsz - newWidth - padLeft
  const padBottom = input.imgsz - newHeight - padTop

  // Ultralytics' default letterbox: scale to fit, pad with mid-gray (114,114,114).
  const { data, info } = await sharp(input.imageBuffer)
    .resize(newWidth, newHeight)
    .extend({
      top: padTop,
      bottom: padBottom,
      left: padLeft,
      right: padRight,
      background: { r: 114, g: 114, b: 114 },
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const { width: W, height: H, channels: C } = info
  const chw = new Float32Array(C * H * W)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < C; c++) {
        chw[c * H * W + y * W + x] = data[(y * W + x) * C + c] / 255
      }
    }
  }

  const inputTensor = new Tensor('float32', chw, [1, C, H, W])
  const results = await session.run({ [session.inputNames[0]]: inputTensor })
  const out = results[session.outputNames[0]]
  return { data: Array.from(out.data as Float32Array), dims: out.dims as number[] }
}
