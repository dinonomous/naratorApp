import { config } from '~/core/config'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { synthesizePanelAudioWithRetry } from './ttsSynth'
import type { StageRunContext } from '~/pipeline/types'

/**
 * Ported from `app/nodes/tts.py::tts_node` — Kokoro synthesis, one call per
 * panel narration result. Panels synthesize in parallel (Kokoro's ONNX
 * inference releases the GIL/event loop during the actual compute); actual
 * concurrency is capped by piscina's `maxThreads: config.ttsParallelWorkers`
 * inside `getKokoroPool()`, not here — no manual batching needed, matching
 * Python's `ThreadPoolExecutor(max_workers=Config.TTS_PARALLEL_WORKERS)`
 * functionally.
 *
 * Unlike Python's `tts_node`, this doesn't check for already-synthesized
 * panels to skip — every stage in this port (vision/narration included)
 * processes its whole input set on each run, with resume/retry handled at
 * the stage level via `jobs`, not via per-panel dedup inside the stage.
 */
export async function ttsStage(ctx: StageRunContext): Promise<void> {
  const narrationRows = narrationResultsRepo.listLatestNarrationResultsByChapter(ctx.chapterId)
  if (narrationRows.length === 0) return
  if (ctx.signal.aborted) throw new Error('cancelled')

  ctx.onProgress?.(0, narrationRows.length, `0/${narrationRows.length} panels`)
  let completed = 0

  await Promise.all(
    narrationRows.map(async (nr) => {
      await synthesizePanelAudioWithRetry(
        {
          panelId: nr.panelId,
          narrationResultId: nr.id,
          narration: nr.text,
          emotion: nr.emotion,
          intensity: nr.intensity,
          voiceSpeed: nr.voiceSpeed ?? 1.0,
          voiceTension: nr.voiceTension ?? config.ttsVoiceDefaultTension,
          voicePause: nr.voicePause ?? 0,
        },
        ctx.signal,
      )
      completed++
      ctx.onProgress?.(completed, narrationRows.length, `${completed}/${narrationRows.length} panels`)
    }),
  )
}
