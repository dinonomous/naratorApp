import { config } from '~/core/config'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import { synthesizePanelAudioWithRetry } from './ttsSynth'
import { engineFor } from './engines'
import { voiceProfileFor } from './voiceSettings'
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
  const narrationRows = narrationResultsRepo.listLatestNarrationResultsByChapter(ctx.chapterId, DEFAULT_LANGUAGE)
  if (narrationRows.length === 0) return
  ctx.signal.throwIfAborted()

  ctx.onProgress?.(0, narrationRows.length, `0/${narrationRows.length} panels`)
  let completed = 0
  let failed = 0

  // Reading order. An engine capped at one line at a time (ElevenLabs) voices the chapter in exactly this order, so
  // each panel can stitch to the one before it.
  const queue = [...narrationRows]
  // An online engine may take fewer lines at once than the machine could send (its plan's concurrency limit).
  const engineCap = engineFor(voiceProfileFor(chaptersRepo.getChapter(ctx.chapterId)?.seriesSlug)).maxConcurrent ?? Infinity
  const workers = Math.max(1, Math.min(config.ttsParallelWorkers, engineCap, queue.length))

  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let nr = queue.shift(); nr; nr = queue.shift()) {
        const ok = await synthesizePanelAudioWithRetry(
          {
            panelId: nr.panelId,
            language: nr.language,
            narrationResultId: nr.id,
            narration: nr.text,
            emotion: nr.emotion,
            intensity: nr.intensity,
          },
          ctx.signal,
          true,
        ).catch((err) => {
          // Fatal for the stage (setup, key, credit): the other workers stop at their next pick instead of meeting it too.
          queue.length = 0
          throw err
        })
        if (!ok) failed++
        completed++
        ctx.onProgress?.(completed, narrationRows.length, `${completed}/${narrationRows.length} panels`)
      }
    }),
  )
  // Nothing voiced is a failure, not a finished stage with silent panels behind it.
  if (failed === narrationRows.length) throw new Error(`Voicing failed for all ${failed} panels — see main.log for the first error.`)
}
