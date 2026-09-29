import path from 'path'
import Piscina from 'piscina'
import { modelPath } from './onnx'
import { runSerialized } from './inferenceQueue'
import { config, castConfig } from '~/core/config'
import type { ModelSource } from './modelSource'

export type { ModelSource }

let yoloPool: Piscina | undefined
let faceDetectorPool: Piscina | undefined
let faceEmbedPool: Piscina | undefined
let kokoroPool: Piscina | undefined

function workerFile(name: string): string {
  return path.join(__dirname, 'ml', 'workers', name)
}

/** name -> file, for every model in the registry (docs/LICENSING.md, the plan's Model registry table). */
export const MODEL_FILES = {
  'panel-detector': 'best.onnx',
  'face-detector': 'anime-face-detector.onnx',
  'face-embed': 'vision_model.onnx',
  kokoro: 'kokoro-v1.0.onnx',
  'kokoro-voices': 'voices-v1.0.bin',
} as const
export type ModelName = keyof typeof MODEL_FILES

/**
 * Where a pool gets a model's bytes from. Default is the plain dev file —
 * `resources/models/<file>` — so dev without `MODELS_REMOTE` is unchanged.
 * Injected by background.ts, like `setAccountGate` (shared/settings/index.ts):
 * ml/ must not import features/models itself.
 */
let resolveModel: (name: ModelName) => ModelSource = (name) => ({ path: modelPath(MODEL_FILES[name]) })
export function setModelSource(fn: (name: ModelName) => ModelSource): void {
  resolveModel = fn
}

/** The version a name currently resolves to (remote) or undefined (dev plain file) — the CLIP embedding tag reads this. */
export function modelVersion(name: ModelName): string | undefined {
  return resolveModel(name).version
}

/**
 * Sliding-window panel detection is one sequential loop over windows for a
 * single chapter — not a parallel hot path, so one worker thread is enough. It
 * still runs off the main thread so a big chapter's inference loop never blocks
 * tRPC/IPC.
 */
export function getYoloPool(): Piscina {
  if (!yoloPool) {
    yoloPool = new Piscina({
      filename: workerFile('yolo.worker.js'),
      workerData: { model: resolveModel('panel-detector'), label: 'panel-detector' },
      maxThreads: 1,
    })
  }
  return yoloPool
}

/**
 * Anime face detection, for cast identification. Runs the SAME worker script as
 * the panel detector: both are single-class ultralytics YOLO exports with
 * identical letterbox preprocessing, and yolo.worker.ts takes its model path
 * from `workerData` — so this needs a second pool, not a second worker file or
 * webpack entry.
 *
 * Separate pool rather than a shared one because the two models differ in size
 * (390MB vs 80MB) and input resolution (1280 vs 512); one session per pool keeps
 * each loaded only when its stage actually runs.
 *
 * Still one thread, deliberately. A second would mean a second 390MB session
 * and, on the GPU providers, two clients contending for one device; the
 * concurrency that pays here is the caller queueing the next panel's crop while
 * this one runs (see castIdentify.ts), not more sessions.
 */
export function getFaceDetectorPool(): Piscina {
  if (!faceDetectorPool) {
    faceDetectorPool = new Piscina({
      filename: workerFile('yolo.worker.js'),
      workerData: {
        model: resolveModel('face-detector'),
        label: 'face-detector',
        tuning: { providers: castConfig.executionProviders, intraOpNumThreads: castConfig.onnxThreads },
      },
      maxThreads: 1,
    })
  }
  return faceDetectorPool
}

/** CLIP vision tower for cast face embeddings. One session; calls are batched rather than fanned out. */
export function getFaceEmbedPool(): Piscina {
  if (!faceEmbedPool) {
    faceEmbedPool = new Piscina({
      filename: workerFile('clip.worker.js'),
      workerData: {
        model: resolveModel('face-embed'),
        tuning: { providers: castConfig.executionProviders, intraOpNumThreads: castConfig.onnxThreads },
      },
      maxThreads: 1,
    })
  }
  return faceEmbedPool
}

/**
 * Synthesizes several panels concurrently. Each worker loads its own Kokoro
 * session (threads can't share JS objects), but ORT memory-maps the weights, so
 * the pool costs far less than its size suggests — 8 sessions measured at
 * 1.51GB RSS against 1.48GB for 4. That is what makes a wide pool of
 * single-threaded sessions the right shape here rather than a narrow one.
 */
export function getKokoroPool(): Piscina {
  if (!kokoroPool) {
    kokoroPool = new Piscina({
      filename: workerFile('kokoro.worker.js'),
      workerData: {
        model: resolveModel('kokoro'),
        voices: resolveModel('kokoro-voices'),
        tuning: { providers: config.ttsExecutionProviders, intraOpNumThreads: 1 },
      },
      maxThreads: config.ttsParallelWorkers,
    })
  }
  return kokoroPool
}

/** Cast inference is serialized process-wide — see main/ml/inferenceQueue.ts for why. */
export function runCastInference<T>(pool: Piscina, task: unknown): Promise<T> {
  return runSerialized<T>(pool, task, castConfig.gpuBreathMs)
}

/** Call on app quit so no worker thread (and its loaded ONNX session) outlives the app. */
export async function shutdownWorkerPools(): Promise<void> {
  await Promise.all([yoloPool?.destroy(), faceDetectorPool?.destroy(), faceEmbedPool?.destroy(), kokoroPool?.destroy()])
  yoloPool = undefined
  faceDetectorPool = undefined
  faceEmbedPool = undefined
  kokoroPool = undefined
}
