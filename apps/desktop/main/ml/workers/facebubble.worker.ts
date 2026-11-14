import { controlledSession, unpackTask, checkWorkerCancelled, taskTuning, type WorkerTask, type WorkerControl } from '../workerTask'
import { workerData } from 'piscina'
import { Tensor } from 'onnxruntime-node'
import { ManagedSession, type ByteSource, type SessionTuning } from '../session'
import type { ModelSource } from '../modelSource'
import { decryptModel } from '../modelFormat'
import { runFacebubble } from '../facebubble'
import type { FacebubbleClass, FacebubbleDetections } from '../rfdetrDecode'
import type { RawImage } from '~/shared/media/rawImage'

/**
 * Piscina worker for the facebubble RF-DETR detector (faces, speech bubbles,
 * free text) on one panel crop. Boxes come back in the crop's own pixels. Size and
 * thresholds arrive in the task: a worker must never import core/config.ts.
 */

const { model, label, tuning } = workerData as { model: ModelSource; label: string; tuning?: SessionTuning }

// Same decrypt-or-path handling as yolo.worker.ts (ml/session.ts ByteSource).
const modelSource: ByteSource = model.key
  ? () => decryptModel(model.path, Buffer.from(model.key!), model.aad!)
  : () => Promise.resolve(model.path)

let sessionPromise: Promise<ManagedSession> | undefined
function getSession(control?: WorkerControl): Promise<ManagedSession> {
  if (!sessionPromise) sessionPromise = ManagedSession.open(modelSource, label, taskTuning(tuning, control))
  return sessionPromise
}

export interface FacebubbleInput {
  image: RawImage
  size: number
  thresholds: Record<FacebubbleClass, number>
}

export default async function detect(task: FacebubbleInput | WorkerTask<FacebubbleInput>): Promise<FacebubbleDetections> {
  const { input, control } = unpackTask(task)
  checkWorkerCancelled(control)
  const session = controlledSession(await getSession(control), control)
  return runFacebubble(session, (data, dims) => new Tensor('float32', data, dims), input.image, input.size, input.thresholds)
}
