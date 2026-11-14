import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '~/shared/language'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import type { StageRunContext } from '~/pipeline/types'
import { cleanMode, cleanedPanelRawWithStatus } from './clean'

/**
 * The `clean` pipeline stage: removes the lettering from every panel that will be a clip, before
 * video asks for it. Only runs (and only shows) while the series removes text; see OPTIONAL_STAGES.
 *
 * It writes nothing of its own. Cleaning a panel fills the cleaned-crop cache (clean.ts), which is
 * exactly what the video stage reads, so the render finds every panel already done. What this stage
 * buys is that the slow, fallible part (OCR + inpainting, seconds per panel) has its own progress
 * bar and fails under its own name instead of as a "video stitch" error.
 */
export async function cleanStage(ctx: StageRunContext): Promise<void> {
  const series = seriesRepo.getSeries(ctx.seriesSlug)
  // A panel with no narration is cut from the video, so there is nothing to clean it for.
  const narrated = new Set(
    narrationResultsRepo
      .listLatestNarrationResultsByChapter(ctx.chapterId, DEFAULT_LANGUAGE)
      .filter((n) => n.text?.trim())
      .map((n) => n.panelId),
  )
  const panels = panelsRepo
    .listPanelsByChapter(ctx.chapterId)
    .filter((p) => narrated.has(p.id) && cleanMode(p, series))
    .sort((a, b) => a.panelIndex - b.panelIndex)

  console.log(`[Clean Stage] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${panels.length} panels to clean`)
  ctx.onProgress?.(0, panels.length, `0/${panels.length} panels`)
  let cleaned = 0
  for (const [i, panel] of panels.entries()) {
    ctx.signal.throwIfAborted()
    try {
      if ((await cleanedPanelRawWithStatus(panel, ctx.signal)).restored) cleaned++
    } catch (err) {
      ctx.signal.throwIfAborted()
      throw new Error(`Text removal failed on panel ${panel.panelIndex}: ${err instanceof Error ? err.message : String(err)}`)
    }
    ctx.onProgress?.(i + 1, panels.length, `${i + 1}/${panels.length} panels`)
  }
  console.log(`[Clean Stage] ${ctx.seriesSlug} #${ctx.chapterNumber}: ${cleaned} cleaned, ${panels.length - cleaned} already cached`)
}
