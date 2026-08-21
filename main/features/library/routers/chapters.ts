import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as chapterRangesRepo from '~/shared/db/repository/chapterRanges'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as scenesRepo from '~/shared/db/repository/scenes'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import * as artifactsRepo from '~/shared/db/repository/artifacts'
import * as jobsRepo from '~/shared/db/repository/jobs'
import { clearPanelResults, clearDownstreamOutputs } from '../chapterMaintenance'
import { rebuildFullRecap } from '~/features/video/video'
import { scrapeChapter } from '~/features/sources'
import { runChunkStage } from '~/features/chunking/chunk'
import { deleteAsset, importFile } from '~/shared/storage'
import { mediaUrlOrNull } from '~/shared/storage/server'
import type { Chapter } from '~/shared/db/schema'

/** Attaches resolved media URLs + the latest generated chapter summary — same pattern as files.ts's `withUrl`. */
const withUrl = (c: Chapter) => ({
  ...c,
  videoUrl: mediaUrlOrNull(c.videoAssetId),
  rawImageUrl: mediaUrlOrNull(c.rawImageAssetId),
  summary: chapterSummariesRepo.getLatestChapterSummary(c.id, 'story')?.text ?? null,
})

function requireChapter(id: number) {
  const chapter = chaptersRepo.getChapter(id)
  if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${id}` })
  return chapter
}

function requireChapterByNumber(seriesSlug: string, chapterNumber: number) {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${seriesSlug} #${chapterNumber}` })
  }
  return chapter
}

export const chaptersRouter = router({
  // Registers a chapter from an already-stitched raw image on disk (mirrors
  // Python's "register a new chapter from an already-stitched raw file" —
  // scraping/stitching itself is main/features/sources, Phase 4).
  register: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        chapterNumber: z.number(),
        sourceUrl: z.string().optional(),
        rawImagePath: z.string().optional(),
      }),
    )
    .mutation(async ({ input: { rawImagePath, ...values } }) => {
      const rawImageAssetId = rawImagePath ? (await importFile(rawImagePath)).id : undefined
      return withUrl(chaptersRepo.insertChapter({ ...values, rawImageAssetId }))
    }),

  // Scrapes a webtoon URL, stitches it, and registers/updates the chapter's
  // raw image in one call — the renderer's "add chapter from URL" flow.
  // Plain awaited mutation (no background job/event stream): real wall time
  // is page-load + scroll + image-wait (Puppeteer), typically tens of
  // seconds, but electron-trpc's IPC transport has no HTTP-style timeout, so
  // this is a deliberate, documented v1 simplification (UI_MIGRATION_PLAN.md
  // §2.1) rather than an oversight — a progress-event version can follow later.
  scrapeAndRegister: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterNumber: z.number(), url: z.string() }))
    .mutation(async ({ input }) => {
      const result = await scrapeChapter(input.seriesSlug, input.chapterNumber, input.url)
      return { ...result, chapter: withUrl(requireChapter(result.chapterId)) }
    }),

  // Runs the chunk stage (YOLO panel detection) for a chapter that already
  // has a raw image. Not part of `STAGE_ORDER`/`pipeline.run`, same as Python.
  runChunk: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterNumber: z.number() }))
    .mutation(({ input }) => runChunkStage(input.seriesSlug, input.chapterNumber)),

  list: publicProcedure
    .input(z.string())
    .query(({ input }) => chaptersRepo.listChaptersBySeries(input).map(withUrl)),

  get: publicProcedure.input(z.number()).query(({ input }) => withUrl(requireChapter(input))),

  getByNumber: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterNumber: z.number() }))
    .query(({ input }) => withUrl(requireChapterByNumber(input.seriesSlug, input.chapterNumber))),

  update: publicProcedure
    .input(z.object({ id: z.number(), sourceUrl: z.string().optional() }))
    .mutation(({ input: { id, ...values } }) => {
      requireChapter(id)
      return withUrl(chaptersRepo.updateChapter(id, values)!)
    }),

  /**
   * Mirrors `/library/.../chapters/{n}/reset` — clears vision→video outputs,
   * keeps panels/chunk stage. Every clear goes through `deleteAsset()`, never
   * a bare field update, and re-queues pending jobs for vision/narration/tts/
   * video so the next `runChapterPipeline()` call correctly resumes from
   * vision instead of thinking those stages are still "done" from before.
   */
  reset: publicProcedure
    .input(
      z.union([
        z.number(),
        z.object({
          chapterId: z.number(),
          clearSummary: z.boolean().optional(),
          clearRecentChunks: z.boolean().optional(),
        }),
      ]),
    )
    .mutation(async ({ input }) => {
      const { chapterId, ...options } = typeof input === 'number' ? { chapterId: input } : input
      requireChapter(chapterId)
      await clearDownstreamOutputs(chapterId, options)
      return withUrl(requireChapter(chapterId))
    }),

  /**
   * Full delete, cascading through panels/scenes/results/artifacts/jobs and
   * their assets, then rebuilding the series' full recap — mirrors Python's
   * `delete_chapter()` → `rebuild_full_recap()`, easy to miss since it isn't
   * part of the "video stage" per se.
   */
  remove: publicProcedure.input(z.number()).mutation(async ({ input: chapterId }) => {
    const chapter = requireChapter(chapterId)
    for (const panel of panelsRepo.listPanelsByChapter(chapterId)) {
      await clearPanelResults(panel.id)
      panelsRepo.deletePanel(panel.id)
    }
    scenesRepo.deleteByChapter(chapterId)
    chapterSummariesRepo.deleteByChapter(chapterId)
    artifactsRepo.deleteByEntity('chapter', String(chapterId))
    jobsRepo.deleteByEntity('chapter', String(chapterId))
    // Delete the chapter row itself before its own referenced assets — same
    // "clear the reference before deleting what it points to" rule as above.
    chaptersRepo.deleteChapter(chapterId)
    if (chapter.videoAssetId) await deleteAsset(chapter.videoAssetId)
    if (chapter.rawImageAssetId) await deleteAsset(chapter.rawImageAssetId)
    for (const emptied of chapterRangesRepo.removeChapterFromRanges(chapter.seriesSlug, chapterId)) {
      chapterRangesRepo.deleteChapterRange(emptied.id)
      if (emptied.videoAssetId) await deleteAsset(emptied.videoAssetId)
    }
    await rebuildFullRecap(chapter.seriesSlug)
    return true
  }),
})
