import { workerData } from 'piscina'
import { Tensor } from 'onnxruntime-node'
import { ManagedSession, type SessionTuning } from '../session'
import { computeLetterbox, decodeYoloOutput, standardNms, type ScoredBox } from '~/shared/media/panelGeometry'
import { letterboxTensor, type RawImage } from '~/shared/media/rawImage'

/**
 * Piscina worker for both YOLO detectors — panel chunking and anime faces. Same
 * graph shape, same letterbox, so the model path comes from `workerData` rather
 * than being resolved here (Electron's `app` API isn't reliable in a plain
 * worker_threads context — see main/ml/onnx.ts).
 *
 * It returns *boxes*, not the raw head output. The forward pass is the reason
 * this runs off the main thread; decode + NMS are its natural tail, they are
 * pure (main/shared/media/panelGeometry.ts), and keeping them here means ~2
 * small objects cross the thread boundary per call instead of the 170,000-float
 * `[1,5,34000]` tensor a 1280² face pass produces. Cross-window `pickPanels` is
 * still the caller's job — only the chunk stage has windows.
 */

const { modelPath, label, tuning } = workerData as { modelPath: string; label: string; tuning?: SessionTuning }

let sessionPromise: Promise<ManagedSession> | undefined
function getSession(): Promise<ManagedSession> {
  if (!sessionPromise) sessionPromise = ManagedSession.open(modelPath, label, tuning)
  return sessionPromise
}

export interface YoloDetectInput {
  /** Decoded RGB pixels — the caller already has them; re-encoding to PNG just to decode again here is pure loss. */
  image: RawImage
  imgsz: number
  confThresh: number
  /** Per-window NMS. Ultralytics' high-level API defaults to 0.7; the face pass is tighter. */
  iouThresh: number
}

/** Boxes in `input.image`'s own pixel space, confidence-filtered and NMS'd. */
export default async function detect(input: YoloDetectInput): Promise<ScoredBox[]> {
  const session = await getSession()
  const tensor = new Tensor('float32', await letterboxTensor(input.image, input.imgsz), [
    1,
    input.image.channels,
    input.imgsz,
    input.imgsz,
  ])

  const results = await session.run({ [session.inputNames[0]]: tensor })
  const output = results[session.outputNames[0]]
  const letterbox = computeLetterbox(input.image.width, input.image.height, input.imgsz)

  return standardNms(
    decodeYoloOutput({ data: output.data as Float32Array, dims: output.dims as number[] }, letterbox, input.confThresh),
    input.iouThresh,
  )
}
