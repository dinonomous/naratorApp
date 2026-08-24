import path from 'path'
import Piscina from 'piscina'
import { modelPath } from './onnx'
import { config } from '~/core/config'

let yoloPool: Piscina | undefined
let faceDetectorPool: Piscina | undefined
let kokoroPool: Piscina | undefined

/**
 * Sliding-window panel detection is one sequential loop over windows for a
 * single chapter, same as Python's `sliding_window_detect()` — not a
 * parallel hot path, so one worker thread is enough. It still runs off the
 * main thread so a big chapter's inference loop never blocks tRPC/IPC.
 */
export function getYoloPool(): Piscina {
  if (!yoloPool) {
    yoloPool = new Piscina({
      filename: path.join(__dirname, 'ml', 'workers', 'yolo.worker.js'),
      workerData: { modelPath: modelPath('best.onnx') },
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
 */
export function getFaceDetectorPool(): Piscina {
  if (!faceDetectorPool) {
    faceDetectorPool = new Piscina({
      filename: path.join(__dirname, 'ml', 'workers', 'yolo.worker.js'),
      workerData: { modelPath: modelPath('anime-face-detector.onnx') },
      maxThreads: 1,
    })
  }
  return faceDetectorPool
}

/**
 * Mirrors Python's `TTS_PARALLEL_WORKERS` — synthesize several panels'
 * narration concurrently. Each worker thread loads its own copy of the
 * Kokoro session (worker threads can't share JS objects), so this is sized
 * the same as Python sizes its thread pool, not larger.
 */
export function getKokoroPool(): Piscina {
  if (!kokoroPool) {
    kokoroPool = new Piscina({
      filename: path.join(__dirname, 'ml', 'workers', 'kokoro.worker.js'),
      workerData: {
        modelPath: modelPath('kokoro-v1.0.onnx'),
        voicesPath: modelPath('voices-v1.0.bin'),
      },
      maxThreads: config.ttsParallelWorkers,
    })
  }
  return kokoroPool
}

/**
/** Call on app quit so no worker thread (and its loaded ONNX session) outlives the app. */
export async function shutdownWorkerPools(): Promise<void> {
  await Promise.all([yoloPool?.destroy(), faceDetectorPool?.destroy(), kokoroPool?.destroy()])
  yoloPool = undefined
  faceDetectorPool = undefined
  kokoroPool = undefined
}
