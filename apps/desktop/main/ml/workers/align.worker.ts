import { controlledSession, unpackTask, checkWorkerCancelled, taskTuning, type WorkerTask } from '../workerTask'
import { workerData, move } from 'piscina'
import { Tensor } from 'onnxruntime-node'
import { ManagedSession, type ByteSource, type SessionTuning } from '../session'
import type { ModelSource } from '../modelSource'
import { decryptModel } from '../modelFormat'
import { logMel } from '../../features/subtitles/align/features'
import { resample24kTo16k } from '../../features/subtitles/align/resample'

/**
 * Piscina worker for the subtitle aligner (parakeet CTC, plan 25): audio in, per-frame log-probabilities out.
 * Resampling and the mel front end run here too, so none of the DSP blocks the main thread. The text side (tokens,
 * Viterbi, word times) is cheap and pure, so the adapter (features/subtitles/align/parakeet.ts) does it.
 */
const { model, tuning } = workerData as { model: ModelSource; tuning?: SessionTuning }

const source: ByteSource = model.key
  ? () => decryptModel(model.path, Buffer.from(model.key!), model.aad!)
  : () => Promise.resolve(model.path)
let sessionPromise: Promise<ManagedSession> | undefined

export interface AlignInput {
  samples: Float32Array
  /** 24000 (every TTS engine's output) or 16000. */
  sampleRate: number
}

/** Row-major [frames x 1025] log-probabilities, 80 ms per frame; the buffer is transferred, not copied. */
export default async function logProbs(task: AlignInput | WorkerTask<AlignInput>): Promise<Float32Array> {
  const {
    input: { samples, sampleRate },
    control,
  } = unpackTask(task)
  checkWorkerCancelled(control)
  if (sampleRate !== 24000 && sampleRate !== 16000) throw new Error(`aligner: unsupported sample rate ${sampleRate}`)
  const { feats, T } = logMel(sampleRate === 24000 ? resample24kTo16k(samples) : samples)
  const session = controlledSession(
    await (sessionPromise ??= ManagedSession.open(source, 'aligner-en', taskTuning(tuning, control))),
    control,
  )
  const out = await session.run({ features: new Tensor('float32', feats, [1, T, 80]) })
  return move(Float32Array.from(out['logprobs'].data as Float32Array)) as Float32Array
}
