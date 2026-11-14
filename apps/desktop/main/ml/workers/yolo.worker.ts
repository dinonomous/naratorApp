import { controlledSession, unpackTask, checkWorkerCancelled, taskTuning, type WorkerTask, type WorkerControl } from '../workerTask'
import { workerData } from 'piscina'
import { Tensor } from 'onnxruntime-node'
import { ManagedSession, type ByteSource, type SessionTuning } from '../session'
import type { ModelSource } from '../modelSource'
import { decryptModel } from '../modelFormat'
import type { ScoredBox } from '~/shared/media/panelGeometry'
import type { RawImage } from '~/shared/media/rawImage'
import { runPanelWindow } from '../panelDetect'

/**
 * Piscina worker for the YOLO panel detector (chunk stage). The model path comes
 * from `workerData` rather than being resolved here (Electron's `app` API isn't reliable in a plain
 * worker_threads context — see main/ml/onnx.ts).
 *
 * It returns *boxes*, not the raw head output. The forward pass is the reason
 * this runs off the main thread; decode + NMS are its natural tail, they are
 * pure (main/shared/media/panelGeometry.ts), and keeping them here means ~2
 * small objects cross the thread boundary per call instead of the 170,000-float
 * `[1,6720,6]` tensor a full window pass produces. Cross-window `pickPanels` is
 * still the caller's job — only the chunk stage has windows.
 */

const { model, label, tuning } = workerData as { model: ModelSource; label: string; tuning?: SessionTuning }

// Encrypted (remote, key present) decrypts fresh on every open/reopen; plain
// (dev, or a not-yet-encrypted row) is just the path — see ml/session.ts ByteSource.
const modelSource: ByteSource = model.key
  ? () => decryptModel(model.path, Buffer.from(model.key!), model.aad!)
  : () => Promise.resolve(model.path)

let sessionPromise: Promise<ManagedSession> | undefined
function getSession(control?: WorkerControl): Promise<ManagedSession> {
  if (!sessionPromise) sessionPromise = ManagedSession.open(modelSource, label, taskTuning(tuning, control))
  return sessionPromise
}

export interface YoloDetectInput {
  /** Decoded RGB pixels — the caller already has them; re-encoding to PNG just to decode again here is pure loss. */
  image: RawImage
  /** The YOLOX panel model's input [height, width]: the window is scaled to fit, top-left, on a 114 canvas. */
  inputSize: readonly [number, number]
  confThresh: number
  /** Per-window NMS. Ultralytics' high-level API defaults to 0.7; a tighter value suits crowded input. */
  iouThresh: number
}

/** Boxes in `input.image`'s own pixel space, confidence-filtered and NMS'd. */
export default async function detect(task: YoloDetectInput | WorkerTask<YoloDetectInput>): Promise<ScoredBox[]> {
  const { input, control } = unpackTask(task)
  checkWorkerCancelled(control)
  const session = controlledSession(await getSession(control), control)
  return runPanelWindow(
    session,
    (data, dims) => new Tensor('float32', data, dims),
    input.image,
    input.inputSize,
    input.confThresh,
    input.iouThresh,
  )
}
