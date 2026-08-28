import { config } from '~/core/config'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { synthesizePanelAudioWithRetry } from './ttsSynth'
import type { StageRunContext } from '~/pipeline/types'

/**
 * Kokoro synthesis, one call per panel narration result. Concurrency is capped
 * by piscina's `maxThreads: config.ttsParallelWorkers` inside `getKokoroPool()`,
 * so no manual batching here.
 *
 * No already-synthesized check: every stage reprocesses its whole input set,
 * with resume/retry handled at stage level via `jobs`, not per-panel dedup.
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
