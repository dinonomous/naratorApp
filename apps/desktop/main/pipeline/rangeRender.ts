import fsp from 'fs/promises'
import { TRPCError } from '@trpc/server'
import * as chapterRangesRepo from '~/shared/db/repository/chapterRanges'
import * as seriesRepo from '~/shared/db/repository/series'
import { resolvePath, tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { renderEndCredits } from '~/features/video/videoRender'
import { concatMastered } from '~/features/video/videoConcat'
import { isCancelled } from '~/shared/cancel'
import { createRenderLock } from './renderLock'
import { synthesizeAdHocAudio } from '~/features/tts/ttsSynth'
import { introPanels } from '~/features/video/intro'
import { ensureIntroVideo } from '~/features/video/introRender'
import type { Chapter, ChapterRange } from '~/shared/db/schema'

const lock = createRenderLock('This range')

export const cancelRangeRender = (rangeId: number): boolean => lock.cancel(String(rangeId))

/**
 * A range's video: [intro] + its chapters' videos + [end credits], stream-copied into one file.
 * Orchestration, so it lives in pipeline/ (it reaches video, tts and the intro); the tRPC
 * handler only validates the range and calls this. `status` tracks it: 'rendering' while it
 * runs (startup reclaims one a quit cut off), then 'complete' or 'failed'.
 */
export async function renderRange(range: ChapterRange, chapters: Chapter[]): Promise<void> {
  const paths = chapters.map((c) => {
    const p = resolvePath(c.videoAssetId!)
    if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: `Video file missing for chapter ${c.chapterNumber}` })
    return p
  })
  console.log(
    `[chapterRanges] render #${range.id} (${range.label || 'untitled'}): ${chapters.length} chapters ` +
      `[${chapters.map((c) => c.chapterNumber).join(',')}]`,
  )

  const series = seriesRepo.getSeries(range.seriesSlug)
  const cleanup: string[] = []

  const signal = lock.start(String(range.id))
  chapterRangesRepo.updateChapterRange(range.id, { status: 'rendering' })
  const tmpPath = tmpFile('.mp4')
  let introKey = ''
  try {
    // The intro is additive like the outro: no usable hook left (the range lost its chapters) = no intro.
    if (range.introEnabled) {
      const intro = await ensureIntroVideo(range, introPanels(range.seriesSlug, chapters), signal)
      if (intro) {
        paths.unshift(intro.path)
        introKey = intro.key
      } else {
        console.warn(`[chapterRanges] render #${range.id}: intro enabled but no usable hook lines; rendering without it`)
      }
    }
    if (range.outroText?.trim() && series?.endCreditsAssetId) {
      const backgroundPath = resolvePath(series.endCreditsAssetId)
      if (backgroundPath) {
        console.log(`[chapterRanges] render #${range.id}: synthesizing outro audio (${range.outroText.length} chars)`)
        // 'hype' at high intensity, not 'warmth': the outro is meant to snap the
        // viewer out of the recap's pace, not extend it — see prompts/outro.ts.
        const narration = await synthesizeAdHocAudio(range.outroText.trim(), 'hype', 0.7, { seriesSlug: range.seriesSlug, signal })
        cleanup.push(narration.path)
        console.log(
          `[chapterRanges] render #${range.id}: outro audio ready (${narration.durationSeconds.toFixed(1)}s), building end-credits clip`,
        )
        const creditsPath = tmpFile('.mp4')
        cleanup.push(creditsPath)
        await renderEndCredits(backgroundPath, narration.path, creditsPath, signal)
        paths.push(creditsPath)
        console.log(`[chapterRanges] render #${range.id}: end-credits clip ready`)
      }
    } else {
      console.log(`[chapterRanges] render #${range.id}: no outro/end-credits configured, plain range video`)
    }

    console.log(`[chapterRanges] render #${range.id}: concatenating ${paths.length} clip(s)`)
    await concatMastered(paths, tmpPath, signal)
    console.log(`[chapterRanges] render #${range.id}: concat done, saving asset`)
    await replaceAsset(range.videoAssetId, tmpPath, (newAssetId) => {
      chapterRangesRepo.updateChapterRange(range.id, { videoAssetId: newAssetId, status: 'complete', videoIntroKey: introKey })
    })
    console.log(`[chapterRanges] render #${range.id}: complete`)
  } catch (err) {
    // A Stop is not a failure: the range keeps the video it had.
    chapterRangesRepo.updateChapterRange(range.id, { status: isCancelled(err) ? (range.videoAssetId ? 'complete' : 'pending') : 'failed' })
    if (!isCancelled(err)) console.warn(`[chapterRanges] render #${range.id}: failed:`, err)
    throw err
  } finally {
    lock.end(String(range.id))
    await fsp.rm(tmpPath, { force: true }).catch(() => {})
    for (const p of cleanup) await fsp.rm(p, { force: true }).catch(() => {})
  }
}
