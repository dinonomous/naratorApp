import { controlledSession, unpackTask, checkWorkerCancelled, taskTuning, type WorkerTask, type WorkerControl } from '../workerTask'
import { workerData } from 'piscina'
import { Tensor } from 'onnxruntime-node'
import { ManagedSession, type ByteSource, type SessionTuning } from '../session'
import type { ModelSource } from '../modelSource'
import { decryptModel } from '../modelFormat'
import { CLIP_SIZE as SIZE, clipTensor, type EmbedSource } from '../clipPreprocess'

/**
 * Piscina worker for the CLIP vision tower that turns a face crop into the
 * vector the cast gallery is matched on.
 *
 * On a worker thread rather than inline because `session.run()` holds whichever
 * thread calls it for the whole forward pass (measured: zero timer ticks during
 * a run). Inline, a chapter's ~100 faces froze the Electron main process — and
 * so did every `refreshSeriesEmbeddings` behind a face-tagging click, for as
 * long as the gallery was large.
 *
 * Takes a batch: the graph's batch dimension is dynamic, and 8 crops in one
 * pass cost 85ms against 8x32ms one at a time.
 */

const { model, tuning } = workerData as { model: ModelSource; tuning?: SessionTuning }

const modelSource: ByteSource = model.key
  ? () => decryptModel(model.path, Buffer.from(model.key!), model.aad!)
  : () => Promise.resolve(model.path)

let sessionPromise: Promise<ManagedSession> | undefined
function getSession(control?: WorkerControl): Promise<ManagedSession> {
  if (!sessionPromise) sessionPromise = ManagedSession.open(modelSource, 'clip-vision', taskTuning(tuning, control))
  return sessionPromise
}

export type { EmbedSource }

/** One 512-d `image_embeds` row per input, in order. Not normalized — faceVector owns that. */
export default async function embed(task: EmbedSource[] | WorkerTask<EmbedSource[]>): Promise<Float32Array[]> {
  const { input: sources, control } = unpackTask(task)
  checkWorkerCancelled(control)
  if (sources.length === 0) return []
  const session = controlledSession(await getSession(control), control)

  const planes = await Promise.all(sources.map(clipTensor))
  const batch = new Float32Array(planes.length * planes[0].length)
  planes.forEach((p, i) => batch.set(p, i * p.length))

  const results = await session.run({
    [session.inputNames[0]]: new Tensor('float32', batch, [planes.length, 3, SIZE, SIZE]),
  })
  const out = results[session.outputNames[0]].data as Float32Array
  const dim = out.length / planes.length
  return planes.map((_, i) => out.slice(i * dim, (i + 1) * dim))
}
