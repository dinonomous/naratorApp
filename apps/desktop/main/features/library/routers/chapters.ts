import { z } from 'zod'
import { dialog } from 'electron'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as seriesRepo from '~/shared/db/repository/series'
import { getSource } from '~/features/sources/registry'
import * as chapterRangesRepo from '~/shared/db/repository/chapterRanges'
import * as chapterSummariesRepo from '~/shared/db/repository/chapterSummaries'
import { deleteChapterCascade } from '../chapterMaintenance'
import { hasResolvingGroupInChapter } from '~/features/cast/castResolve'
import { scrapeChapter } from '~/features/sources'
import { deleteAsset } from '~/shared/storage'
import { importChapterImages } from '~/shared/media/chapterImageImport'
import { chapterPreviewUrl, chapterRegionUrl, mediaUrlOrNull } from '~/shared/storage/server'
import { chapterPreviewBands } from '~/shared/media/panelImage'
import { openChapterImage, hasChapterImage, chapterImageCacheIdentity } from '~/shared/media/chapterImageSource'
import type { Chapter } from '~/shared/db/schema'

/** Attaches resolved media URLs + the latest generated chapter summary — same pattern as files.ts's `withUrl`. */
const withUrl = (c: Chapter) => ({
  ...c,
  videoUrl: mediaUrlOrNull(c.videoAssetId),
  rawImageUrl: mediaUrlOrNull(c.rawImageAssetId),
  hasRawImage: hasChapterImage(c),
  imageRevision: chapterImageCacheIdentity(c),
  summary: chapterSummariesRepo.getLatestChapterSummary(c.id, 'story')?.text ?? null,
})

export function requireChapter(id: number) {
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
  // A selected image uses the same bounded normalization and publication as scraping.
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
      return withUrl(rawImagePath ? await importChapterImages(values, [rawImagePath]) : chaptersRepo.insertChapter(values))
    }),

  // A chapter from the creator's own image files, stacked top to bottom in filename order
  // (numeric-aware, so page-10 follows page-9). Null when the picker is cancelled.
  importFiles: publicProcedure.input(z.object({ seriesSlug: z.string(), chapterNumber: z.number() })).mutation(async ({ input }) => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: `Images for chapter ${input.chapterNumber}`,
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'tif', 'tiff'] }],
    })
    if (canceled || !filePaths.length) return null
    const ordered = [...filePaths].sort(new Intl.Collator(undefined, { numeric: true }).compare)
    return { chapter: withUrl(await importChapterImages(input, ordered)), files: ordered.length }
  }),

  // Scrapes a webtoon URL and registers/updates the chapter's segmented
  // raw image in one call — the renderer's "add chapter from URL" flow.
  // Plain awaited mutation (no background job/event stream): real wall time
  // is page-load + scroll + image-wait (Puppeteer), typically tens of
  // seconds, but electron-trpc's IPC transport has no HTTP-style timeout, so
  // this is a deliberate, documented v1 simplification (UI_MIGRATION_PLAN.md
  // §2.1) rather than an oversight — a progress-event version can follow later.
  scrapeAndRegister: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterNumber: z.number(), url: z.string(), title: z.string().optional() }))
    .mutation(async ({ input }) => {
      const result = await scrapeChapter(input.seriesSlug, input.chapterNumber, input.url)
      if (input.title) chaptersRepo.updateChapter(result.chapterId, { title: input.title })
      return { ...result, chapter: withUrl(requireChapter(result.chapterId)) }
    }),

  /** Preview bands use logical chapter coordinates, independent of their encoded dimensions. */
  preview: publicProcedure.input(z.number()).query(async ({ input: chapterId }) => {
    requireChapter(chapterId)
    const source = await openChapterImage(chapterId)
    if (!source) return null
    try {
      const revision = chapterImageCacheIdentity(source)!
      return {
        width: source.width,
        height: source.height,
        revision,
        bands: chapterPreviewBands(source).map((band) => ({ ...band, url: chapterPreviewUrl(chapterId, revision, band.top) })),
      }
    } finally {
      source.close()
    }
  }),

  region: publicProcedure
    .input(
      z.object({
        chapterId: z.number(),
        rect: z.object({
          left: z.number().finite(),
          top: z.number().finite(),
          width: z.number().finite().positive(),
          height: z.number().finite().positive(),
        }),
      }),
    )
    .query(({ input }) => {
      const chapter = requireChapter(input.chapterId)
      const revision = chapterImageCacheIdentity(chapter)
      return revision ? chapterRegionUrl(chapter.id, revision, input.rect) : null
    }),

  list: publicProcedure.input(z.string()).query(({ input }) => chaptersRepo.listChaptersBySeries(input).map(withUrl)),

  get: publicProcedure.input(z.number()).query(({ input }) => withUrl(requireChapter(input))),

  getByNumber: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterNumber: z.number() }))
    .query(({ input }) => withUrl(requireChapterByNumber(input.seriesSlug, input.chapterNumber))),

  update: publicProcedure
    .input(z.object({ id: z.number(), sourceUrl: z.string().optional(), kind: z.enum(['main', 'filler']).optional() }))
    .mutation(({ input: { id, ...values } }) => {
      requireChapter(id)
      // A person's (or an agent's) decision: the classifier never overwrites it, and its "unsure" note is answered.
      const decided = values.kind ? { kindSource: 'user' as const, kindUnsure: null } : {}
      return withUrl(chaptersRepo.updateChapter(id, { ...values, ...decided })!)
    }),

  // One-off: titles of chapters registered before titles were stored. Reads the source once; never run at startup.
  backfillTitles: publicProcedure.input(z.object({ slug: z.string() })).mutation(({ input }) => backfillChapterTitles(input.slug)),

  /**
   * Full delete, cascading through panels/scenes/results/jobs and their assets. The series' full recap is not
   * rebuilt: its key no longer matches the chapter videos, so the Videos tab shows it out of date.
   */
  remove: publicProcedure.input(z.number()).mutation(async ({ input: chapterId }) => {
    const chapter = requireChapter(chapterId)
    if (hasResolvingGroupInChapter(chapterId)) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'A cast-resolve pass is naming this chapter’s groups; try again in a moment.',
      })
    }
    await deleteChapterCascade(chapterId)
    for (const emptied of chapterRangesRepo.removeChapterFromRanges(chapter.seriesSlug, chapterId)) {
      chapterRangesRepo.deleteChapterRange(emptied.id)
      if (emptied.videoAssetId) await deleteAsset(emptied.videoAssetId)
    }
    return true
  }),
})

/** K1: stores the source's title on every registered chapter that has none (one source read). The series job runs it at start. */
export async function backfillChapterTitles(slug: string): Promise<{ updated: number }> {
  const series = seriesRepo.getSeries(slug)
  if (!series) throw new TRPCError({ code: 'NOT_FOUND', message: `No such series: ${slug}` })
  if (!series.sourceId || !series.sourceExternalId)
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'This series has no linked source to read titles from.' })
  const titles = new Map((await getSource(series.sourceId).getChapters(series.sourceExternalId)).map((c) => [c.number, c.title]))
  let updated = 0
  for (const c of chaptersRepo.listChaptersBySeries(slug)) {
    const title = titles.get(c.chapterNumber)
    if (c.title === null && title) {
      chaptersRepo.updateChapter(c.id, { title })
      updated++
    }
  }
  return { updated }
}
