import path from 'path'
import Piscina from 'piscina'
import { modelPath } from './onnx'
import { config } from '~/core/config'

let yoloPool: Piscina | undefined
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
  await Promise.all([yoloPool?.destroy(), kokoroPool?.destroy()])
  yoloPool = undefined
  kokoroPool = undefined
}
