import fsp from 'fs/promises'
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as chapterRangesRepo from '~/shared/db/repository/chapterRanges'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as seriesRepo from '~/shared/db/repository/series'
import { deleteAsset, resolvePath, tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { mediaUrlOrNull } from '~/shared/storage/server'
import { rebuildFullRecapVideo, renderEndCredits } from '~/features/video/videoRender'
import { applyPartLabel } from '~/features/thumbnail/overlay'
import { synthesizeAdHocAudio } from '~/features/tts/ttsSynth'
import { generateOutroText } from '~/features/video/outro'
import type { Chapter, ChapterRange } from '~/shared/db/schema'

function requireChapterRange(id: number): ChapterRange {
  const range = chapterRangesRepo.getChapterRange(id)
  if (!range) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter range: ${id}` })
  return range
}

/** Ordered member chapters for a range, in the video's play order. */
function memberChapters(range: ChapterRange): Chapter[] {
  const ids: number[] = JSON.parse(range.chapterIdsJson)
  return ids.map((id) => {
    const chapter = chaptersRepo.getChapter(id)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `Chapter ${id} in this range no longer exists` })
    return chapter
  })
}

/** Last panel with actual narration in a chapter, read/skip panels excluded — what the viewer last heard. */
function lastNonEmptyNarration(chapterId: number): string | null {
  const panels = panelsRepo.listPanelsByChapter(chapterId)
  for (let i = panels.length - 1; i >= 0; i--) {
    const nr = narrationResultsRepo.getLatestNarrationResult(panels[i].id)
    if (nr?.text.trim()) return nr.text.trim()
  }
  return null
}

function suggestLabel(chapters: Chapter[]): string {
  if (chapters.length === 0) return ''
  const numbers = chapters.map((c) => c.chapterNumber)
  const min = Math.min(...numbers)
  const max = Math.max(...numbers)
  return min === max ? `Chapter ${min}` : `Chapters ${min}-${max}`
}

const withUrl = (range: ChapterRange) => {
  const chapters = memberChapters(range)
  return {
    ...range,
    videoUrl: mediaUrlOrNull(range.videoAssetId),
    thumbnailUrl: mediaUrlOrNull(range.thumbnailAssetId),
    chapterNumbers: chapters.map((c) => c.chapterNumber),
  }
}

/** "PT N" from this range's 1-indexed position among its series' ranges, oldest first. */
function suggestPartLabel(range: ChapterRange): string {
  const siblings = chapterRangesRepo.listChapterRangesBySeries(range.seriesSlug).sort((a, b) => a.id - b.id)
  const idx = siblings.findIndex((r) => r.id === range.id)
  return `PT ${idx + 1}`
}

export const chapterRangesRouter = router({
  list: publicProcedure
    .input(z.string())
    .query(({ input }) => chapterRangesRepo.listChapterRangesBySeries(input).map(withUrl)),

  // Every member chapter must already have a rendered video — a range is a
  // concat of existing chapter videos, not its own render from panels.
  create: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterIds: z.array(z.number()).min(1), label: z.string().optional() }))
    .mutation(({ input }) => {
      const chapters = input.chapterIds.map((id) => {
        const chapter = chaptersRepo.getChapter(id)
        if (!chapter || chapter.seriesSlug !== input.seriesSlug) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: `Chapter ${id} is not part of ${input.seriesSlug}` })
        }
        if (!chapter.videoAssetId) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: `Chapter ${chapter.chapterNumber} has no rendered video yet — run its pipeline first.`,
          })
        }
        return chapter
      })
      const range = chapterRangesRepo.insertChapterRange({
        seriesSlug: input.seriesSlug,
        label: input.label?.trim() || suggestLabel(chapters),
        chapterIdsJson: JSON.stringify(input.chapterIds),
      })
      return withUrl(range)
    }),

  // One Gemini call for the end-credits pivot line — "previous ones already
  // up" is true when this series has another range that's actually been
  // rendered before (a sibling that's merely been created but never rendered
  // doesn't count as "available" to a viewer). Text lands in `outroText` for
  // the user to review/edit before it's ever spoken or baked into a render —
  // same principle as narration editing everywhere else in this app.
  generateOutro: publicProcedure.input(z.number()).mutation(async ({ input: rangeId }) => {
    const range = requireChapterRange(rangeId)
    const chapters = memberChapters(range)
    const lastChapter = chapters[chapters.length - 1]
    const closingLine = lastChapter ? lastNonEmptyNarration(lastChapter.id) : null
    if (!closingLine) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: `Chapter ${lastChapter?.chapterNumber ?? '?'} has no narration to pivot from yet.`,
      })
    }
    const hasPreviousRanges = chapterRangesRepo
      .listChapterRangesBySeries(range.seriesSlug)
      .some((r) => r.id !== rangeId && r.status === 'complete')

    console.log(`[chapterRanges] generateOutro #${rangeId}: calling Gemini (hasPreviousRanges=${hasPreviousRanges})`)
    const text = await generateOutroText({ closingLine, hasPreviousRanges })
    console.log(`[chapterRanges] generateOutro #${rangeId}: done (${text.length} chars)`)
    return withUrl(chapterRangesRepo.updateChapterRange(rangeId, { outroText: text })!)
  }),

  // Concats the member chapters' existing videos into this range's own video,
  // then — only when both this range has an outro line AND the series has an
  // end-credits background configured — appends a synthesized end-credits
  // segment after them. Either piece missing just means a plain range video,
  // not an error: outro/end-credits are additive, not required.
  //
  // Re-runnable: editing membership or the outro text, then rendering again,
  // just replaces the old asset — same replace-not-append rule as
  // chapter/full-recap video.
  render: publicProcedure.input(z.number()).mutation(async ({ input: rangeId }) => {
    const range = requireChapterRange(rangeId)
    const chapters = memberChapters(range)
    const paths = chapters.map((c) => {
      const p = resolvePath(c.videoAssetId!)
      if (!p) throw new TRPCError({ code: 'NOT_FOUND', message: `Video file missing for chapter ${c.chapterNumber}` })
      return p
    })
    console.log(
      `[chapterRanges] render #${rangeId} (${range.label || 'untitled'}): ${chapters.length} chapters ` +
        `[${chapters.map((c) => c.chapterNumber).join(',')}]`,
    )

    const series = seriesRepo.getSeries(range.seriesSlug)
    const cleanup: string[] = []

    chapterRangesRepo.updateChapterRange(rangeId, { status: 'rendering' })
    const tmpPath = tmpFile('.mp4')
    try {
      if (range.outroText?.trim() && series?.endCreditsAssetId) {
        const backgroundPath = resolvePath(series.endCreditsAssetId)
        if (backgroundPath) {
          console.log(`[chapterRanges] render #${rangeId}: synthesizing outro audio (${range.outroText.length} chars)`)
          // 'hype' at high intensity, not 'warmth': the outro is meant to snap the
          // viewer out of the recap's pace, not extend it — see prompts/outro.ts.
          const narration = await synthesizeAdHocAudio(range.outroText.trim(), 'hype', 0.7)
          cleanup.push(narration.path)
          console.log(`[chapterRanges] render #${rangeId}: outro audio ready (${narration.durationSeconds.toFixed(1)}s), building end-credits clip`)
          const creditsPath = tmpFile('.mp4')
          cleanup.push(creditsPath)
          await renderEndCredits(backgroundPath, narration.path, creditsPath)
          paths.push(creditsPath)
          console.log(`[chapterRanges] render #${rangeId}: end-credits clip ready`)
        }
      } else {
        console.log(`[chapterRanges] render #${rangeId}: no outro/end-credits configured, plain range video`)
      }

      console.log(
        `[chapterRanges] render #${rangeId}: concatenating ${paths.length} clip(s) — this re-encodes the ` +
          `full combined length, expect roughly 1-2x real time on CPU`,
      )
      await rebuildFullRecapVideo(paths, tmpPath)
      console.log(`[chapterRanges] render #${rangeId}: concat done, saving asset`)
      await replaceAsset(range.videoAssetId, tmpPath, (newAssetId) => {
        chapterRangesRepo.updateChapterRange(rangeId, { videoAssetId: newAssetId, status: 'complete' })
      })
      console.log(`[chapterRanges] render #${rangeId}: complete`)
    } catch (err) {
      console.warn(`[chapterRanges] render #${rangeId}: failed:`, err)
      chapterRangesRepo.updateChapterRange(rangeId, { status: 'failed' })
      throw err
    } finally {
      await fsp.rm(tmpPath, { force: true }).catch(() => {})
      for (const p of cleanup) await fsp.rm(p, { force: true }).catch(() => {})
    }
    return withUrl(requireChapterRange(rangeId))
  }),

  // Stamps a "PT N" badge on a COPY of the series' existing thumbnail — not a
  // new AI image, no LLM/Pollinations call (see thumbnailOverlay.ts::applyPartLabel).
  // `label` defaults to this range's position among its series' ranges but is
  // always overridable, same review-before-commit pattern as the outro line.
  generateThumbnail: publicProcedure
    .input(z.object({ id: z.number(), label: z.string().optional() }))
    .mutation(async ({ input }) => {
      const range = requireChapterRange(input.id)
      const series = seriesRepo.getSeries(range.seriesSlug)
      if (!series?.thumbnailAssetId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'This series has no thumbnail yet — generate one in Series tools first.',
        })
      }
      const basePath = resolvePath(series.thumbnailAssetId)
      if (!basePath) throw new TRPCError({ code: 'NOT_FOUND', message: 'Series thumbnail file is missing' })

      const label = (input.label ?? range.partLabel ?? suggestPartLabel(range)).trim()
      const baseBytes = await fsp.readFile(basePath)
      const stamped = await applyPartLabel(baseBytes, label)

      const tmpPath = tmpFile('.png')
      await fsp.writeFile(tmpPath, stamped)
      try {
        await replaceAsset(range.thumbnailAssetId, tmpPath, (newAssetId) => {
          chapterRangesRepo.updateChapterRange(input.id, { thumbnailAssetId: newAssetId, partLabel: label })
        })
      } finally {
        await fsp.rm(tmpPath, { force: true }).catch(() => {})
      }
      return withUrl(requireChapterRange(input.id))
    }),

  update: publicProcedure
    .input(
      z.object({
        id: z.number(),
        label: z.string().optional(),
        outroText: z.string().optional(),
        partLabel: z.string().optional(),
      }),
    )
    .mutation(({ input: { id, ...values } }) => withUrl(chapterRangesRepo.updateChapterRange(id, values)!)),

  remove: publicProcedure.input(z.number()).mutation(async ({ input: id }) => {
    const range = requireChapterRange(id)
    chapterRangesRepo.deleteChapterRange(id)
    if (range.videoAssetId) await deleteAsset(range.videoAssetId)
    if (range.thumbnailAssetId) await deleteAsset(range.thumbnailAssetId)
    return true
  }),
})
