import { config } from '~/core/config'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { synthesizePanelAudioWithRetry } from './ttsSynth'
import type { StageRunContext } from '~/pipeline/types'

/**
 * One synthesis call per panel narration result, `ttsParallelWorkers` at a
 * time.
 *
 * The cap is enforced HERE rather than left to piscina's `maxThreads`. That
 * worked while Kokoro was the only backend — the pool queued the overflow —
 * but `TTS_PROVIDER=sarvam` has no pool, so a `Promise.all` over the rows
 * would open one HTTP request per panel at once: 60+ concurrent metered calls
 * on a normal chapter, which is a rate-limit wall and a billing surprise.
 * A bounded loop caps both backends and leaves Kokoro's behaviour unchanged.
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

  const queue = [...narrationRows]
  const workers = Math.max(1, Math.min(config.ttsParallelWorkers, queue.length))

  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let nr = queue.shift(); nr; nr = queue.shift()) {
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
      }
    }),
  )
}
