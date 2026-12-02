import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import path from 'path'
import Piscina from 'piscina'
import { modelPath } from './onnx'
import { runSerialized } from './inferenceQueue'
import { envProviders } from './providerEnv'
import { config, castConfig } from '~/core/config'
import { performanceProfile, type PerformanceMode } from '~/shared/settings/performance'
import { createWorkLimiter } from '~/shared/workLimiter'
import { CancelledError } from '~/shared/cancel'
import type { WorkerTask } from './workerTask'
import type { ModelSource } from './modelSource'

export type { ModelSource }

let yoloPool: Piscina | undefined
let framePool: Piscina | undefined
let facebubblePool: Piscina | undefined
let faceEmbedPool: Piscina | undefined
let kokoroPool: Piscina | undefined
let cleaningPool: Piscina | undefined
let alignPool: Piscina | undefined

/**
 * Every pool lets its idle workers go. Electron caps one process's native heap at ~15 GB
 * (PartitionAlloc's pool; plain Node has no such cap) and aborts with SIGTRAP when an allocation
 * crosses it — no JS error, the app just dies. Each worker holds its own ONNX session for good
 * (a Kokoro one is ~670 MB, its weights unshared), so 8 Kokoro workers alone sat on ~5.3 GB
 * after TTS finished, and a clean or video stage running beside them crossed the cap.
 * Terminating an idle worker hands its session back (measured: 4 Kokoro sessions 1.87 GB ->
 * 0.19 GB); the price is reloading the model when the next stage needs it.
 */
const IDLE_RELEASE = { minThreads: 0, idleTimeout: 60_000 }

function workerFile(name: string): string {
  return path.join(__dirname, 'ml', 'workers', name)
}

/** name -> file, for every model in the registry (docs/LICENSING.md, the plan's Model registry table). */
export const MODEL_FILES = {
  'panel-detector': 'panel_detector.onnx',
  'frame-detector': 'frame_detector.onnx',
  facebubble: 'facebubble.onnx',
  'face-embed': 'vision_model.onnx',
  kokoro: 'kokoro-v1.0.onnx',
  'kokoro-voices': 'voices-v1.0.bin',
  'text-detector': 'ppocrv5_det.onnx',
  'text-recognizer': 'ppocrv5_en_rec.onnx',
  lama: 'anime_lama_fp32.onnx',
  'aligner-en': 'aligner_en_int8.onnx',
} as const
export type ModelName = keyof typeof MODEL_FILES

/**
 * Where a pool gets a model's bytes from. Default is the plain dev file —
 * `resources/models/<file>` — so dev without `MODELS_REMOTE` is unchanged.
 * Injected by main.ts, like `setAccountGate` (shared/settings/index.ts):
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
 * sha256 of the plain dev file a name resolves to — what tags vectors when there is no remote version
 * (faceEmbedding.embeddingModel), so a different file dropped into resources/models never shares a tag
 * with the old one. Read once per path (~350 MB for CLIP, well under a second).
 */
const devHashes = new Map<string, string>()
export function devModelHash(name: ModelName): string {
  const file = resolveModel(name).path
  let hash = devHashes.get(file)
  if (!hash) {
    hash = createHash('sha256').update(readFileSync(file)).digest('hex')
    devHashes.set(file, hash)
  }
  return hash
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
      workerData: {
        model: resolveModel('panel-detector'),
        label: 'panel-detector',
        tuning: { intraOpNumThreads: performanceProfile().cpuThreads },
      },
      maxThreads: 1,
      ...IDLE_RELEASE,
    })
  }
  return yoloPool
}

/**
 * The frame model (YOLOX-S, training/framing): one panel crop in, the video frame out. Same YOLOX contract as
 * the panel model, at its own input size, so it reuses yolo.worker.js with its own model and session.
 * CPU on purpose: the shipped graph is int8 (head kept fp32, training/framing/quantize.py), measured 37 ms a panel
 * on 8 threads against 45 ms for fp32 on WebGPU, where the int8 graph takes ~800 ms. CPU also skips the
 * performance mode's per-pass GPU breath (150 ms in balanced), which was most of a panel's time.
 * docs/training/framing.md "Speed" has the numbers. Run it through `runFrameInference`.
 */
export function getFramePool(): Piscina {
  if (!framePool) {
    framePool = new Piscina({
      filename: workerFile('yolo.worker.js'),
      workerData: {
        model: resolveModel('frame-detector'),
        label: 'frame-detector',
        tuning: { providers: ['cpu'], intraOpNumThreads: performanceProfile().cpuThreads },
      },
      maxThreads: 1,
      ...IDLE_RELEASE,
    })
  }
  return framePool
}

/**
 * Face + speech-bubble detection on a panel crop, for cast identification (RF-DETR
 * at 768, ~116MB; its own worker, since preprocessing and decode differ from the
 * YOLO panel detector's). One session per pool, loaded only when castId runs.
 *
 * Still one thread, deliberately: a second would mean a second session and, on the
 * GPU providers, two clients contending for one device; the concurrency that pays
 * here is the caller queueing the next panel's crop while this one runs (see
 * castIdentify.ts), not more sessions.
 */
export function getFacebubblePool(): Piscina {
  if (!facebubblePool) {
    facebubblePool = new Piscina({
      filename: workerFile('facebubble.worker.js'),
      workerData: {
        model: resolveModel('facebubble'),
        label: 'facebubble',
        tuning: {
          providers: castConfig.executionProviders,
          intraOpNumThreads: Math.min(castConfig.onnxThreads, performanceProfile().cpuThreads),
        },
      },
      maxThreads: 1,
      ...IDLE_RELEASE,
    })
  }
  return facebubblePool
}

/** CLIP vision tower for cast face embeddings. One session; calls are batched rather than fanned out. */
export function getFaceEmbedPool(): Piscina {
  if (!faceEmbedPool) {
    faceEmbedPool = new Piscina({
      filename: workerFile('clip.worker.js'),
      workerData: {
        model: resolveModel('face-embed'),
        tuning: {
          providers: castConfig.executionProviders,
          intraOpNumThreads: Math.min(castConfig.onnxThreads, performanceProfile().cpuThreads),
        },
      },
      maxThreads: 1,
      ...IDLE_RELEASE,
    })
  }
  return faceEmbedPool
}

/**
 * Synthesizes several panels concurrently. Each worker loads its own Kokoro
 * session (threads can't share JS objects), and the weights are NOT shared:
 * ~670 MB per session measured (2026-10-15), so a full pool is ~5 GB. That is
 * why it releases idle workers (IDLE_RELEASE) instead of keeping them for good.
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
      maxThreads: effectiveTtsWorkers('fast'),
      ...IDLE_RELEASE,
    })
  }
  return kokoroPool
}

/** One serialized OCR + inpainting session. Its result is cached per panel, so each crop is scanned once. */
export function getCleaningPool(): Piscina {
  if (!cleaningPool) {
    cleaningPool = new Piscina({
      filename: workerFile('cleaning.worker.js'),
      workerData: {
        detector: resolveModel('text-detector'),
        recognizer: resolveModel('text-recognizer'),
        lama: resolveModel('lama'),
        tuning: {
          providers: castConfig.executionProviders,
          intraOpNumThreads: Math.min(castConfig.onnxThreads, performanceProfile().cpuThreads),
        },
      },
      maxThreads: 1,
      ...IDLE_RELEASE,
    })
  }
  return cleaningPool
}

/**
 * The English subtitle aligner (parakeet CTC, int8, plan 25). CPU on purpose: the int8 graph is dynamic-quantized
 * (no GPU gain) and measured 33x real time on ONE thread, 64x on 16, so a few threads are plenty and leave the
 * rest of the machine to whatever stage runs beside it. `resolveModel` throws when the model is not downloaded
 * yet, before any pool exists, so the caller (features/subtitles/align/parakeet.ts) can report "unavailable".
 */
export function getAlignPool(): Piscina {
  if (!alignPool) {
    alignPool = new Piscina({
      filename: workerFile('align.worker.js'),
      workerData: {
        model: resolveModel('aligner-en'),
        tuning: { providers: ['cpu'], intraOpNumThreads: performanceProfile().alignThreads },
      },
      maxThreads: 1,
      ...IDLE_RELEASE,
    })
  }
  return alignPool
}

/**
 * EVERY pool that may run on the GPU goes through this: inference is serialized process-wide (see
 * main/ml/inferenceQueue.ts). A pool that bypasses it crashes the app when its pass overlaps another's.
 */
export function runGpuInference<T>(pool: Piscina, task: unknown, signal?: AbortSignal): Promise<T> {
  return runSerialized<T>(
    { run: () => runWorker<T>(pool, task, Math.min(castConfig.onnxThreads, performanceProfile().cpuThreads), signal) },
    task,
    0,
    signal,
  )
}

async function runWorker<T>(pool: Piscina, input: unknown, threads: number, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  const cancelled = new Int32Array(new SharedArrayBuffer(4))
  const abort = () => Atomics.store(cancelled, 0, 1)
  signal?.addEventListener('abort', abort, { once: true })
  const task: WorkerTask<unknown> = { input, control: { threads, gpuBreathMs: performanceProfile().gpuBreathMs, cancelled } }
  try {
    const result = await pool.run(task)
    signal?.throwIfAborted()
    return result as T
  } catch (err) {
    if (signal?.aborted) throw signal.reason ?? new CancelledError()
    throw err
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

export function effectiveTtsWorkers(mode?: PerformanceMode): number {
  return Math.max(1, Math.floor(Math.min(config.ttsParallelWorkers, performanceProfile(mode).ttsWorkers)))
}
const withTtsSlot = createWorkLimiter(effectiveTtsWorkers)

export function runKokoroInference<T>(task: unknown, signal?: AbortSignal): Promise<T> {
  return withTtsSlot(async () => {
    const providers = envProviders()
    const mayUseGpu = (providers.length ? providers : config.ttsExecutionProviders).some((p) => p.trim().toLowerCase() !== 'cpu')
    const run = () => runWorker<T>(getKokoroPool(), task, 1, signal)
    return mayUseGpu ? runSerialized<T>({ run }, task, 0, signal) : run()
  }, signal)
}

const withAlignSlot = createWorkLimiter(() => 1)

export function runAlignmentInference<T>(pool: Piscina, task: unknown, signal?: AbortSignal): Promise<T> {
  return withAlignSlot(async () => {
    const run = () => runWorker<T>(pool, task, performanceProfile().alignThreads, signal)
    const override = envProviders().some((p) => p !== 'cpu')
    return override ? runSerialized<T>({ run }, task, 0, signal) : run()
  }, signal)
}

/** The frame model's pass: CPU, so it skips the GPU queue unless ONNX_EXECUTION_PROVIDERS points it at a GPU. */
export function runFrameInference<T>(task: unknown, signal?: AbortSignal): Promise<T> {
  const run = () => runWorker<T>(getFramePool(), task, performanceProfile().cpuThreads, signal)
  return envProviders().some((p) => p !== 'cpu') ? runSerialized<T>({ run }, task, 0, signal) : run()
}

/** Call on app quit so no worker thread (and its loaded ONNX session) outlives the app. */
export async function shutdownWorkerPools(): Promise<void> {
  await Promise.all([
    yoloPool?.destroy(),
    framePool?.destroy(),
    facebubblePool?.destroy(),
    faceEmbedPool?.destroy(),
    kokoroPool?.destroy(),
    cleaningPool?.destroy(),
    alignPool?.destroy(),
  ])
  yoloPool = undefined
  framePool = undefined
  facebubblePool = undefined
  faceEmbedPool = undefined
  kokoroPool = undefined
  cleaningPool = undefined
  alignPool = undefined
}
