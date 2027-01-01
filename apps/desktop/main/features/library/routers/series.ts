import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { observable } from '@trpc/server/observable'
import { router, publicProcedure } from '~/trpc/trpc'
import * as seriesRepo from '~/shared/db/repository/series'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as syncsRepo from '~/shared/db/repository/seriesSyncs'
import { mediaUrlOrNull } from '~/shared/storage/server'
import { onSeriesSyncChange, syncSeriesChapters, type SeriesSyncEvent } from '../syncSeries'
import { libraryUpdateSettings } from '../pollSettings'
import { ensureSeriesCover } from '~/features/sources/cover'
import { deleteAsset } from '~/shared/storage'
import { deleteChapterCascade } from '~/features/library/chapterMaintenance'
import { hasResolvingGroupInChapter } from '~/features/cast/castResolve'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chapterRangesRepo from '~/shared/db/repository/chapterRanges'
import * as shortsRepo from '~/shared/db/repository/shorts'
import * as jobsRepo from '~/shared/db/repository/jobs'
import { detachAsset, replaceAsset } from '~/shared/storage/lifecycle'
import type { Series } from '~/shared/db/schema'
import { CUSTOM_STYLE_MAX } from '~/features/narration/prompts/personality'

const seriesFields = {
  title: z.string().optional(),
  genre: z.string().optional(),
  defaultTone: z.string().optional(),
  userHints: z.string().optional(),
  narratorMode: z.string().optional(),
  narrationPerson: z.string().optional(),
  narratorStyle: z.string().max(CUSTOM_STYLE_MAX).optional(),
  narratorHouseStyle: z.boolean().optional(),
  removeText: z.enum(['off', 'empty']).optional(),
  narratorVoicePath: z.string().optional(),
  sourceId: z.string().optional(),
  sourceExternalId: z.string().optional(),
}

/** Attaches the resolved thumbnail + full-recap-video media URLs — same pattern as files.ts's `withUrl`. */
const withUrl = (s: Series) => ({
  ...s,
  thumbnailUrl: mediaUrlOrNull(s.thumbnailAssetId),
  coverUrl: mediaUrlOrNull(s.coverAssetId),
  fullRecapUrl: mediaUrlOrNull(s.fullRecapAssetId),
  endCreditsUrl: mediaUrlOrNull(s.endCreditsAssetId),
})

function requireSeries(slug: string) {
  const series = seriesRepo.getSeries(slug)
  if (!series) throw new TRPCError({ code: 'NOT_FOUND', message: `No such series: ${slug}` })
  return series
}

/** The Chapters page's auto-check state; absent row = watched, never checked. */
function syncView(slug: string) {
  const row = syncsRepo.getSeriesSync(slug)
  return {
    watched: row?.watched ?? true,
    // The global switch lives in Settings → Library updates; shown here so the page can say it's off.
    autoCheck: libraryUpdateSettings().autoCheck,
    lastCheckedAtMs: row?.lastCheckedAtMs ?? null,
    lastError: row?.lastError ?? null,
  }
}

export const seriesRouter = router({
  create: publicProcedure.input(z.object({ slug: z.string(), ...seriesFields })).mutation(({ input }) => {
    const created = seriesRepo.insertSeries(input)
    void ensureSeriesCover(created.slug) // background: the library picks it up on its next load
    return withUrl(created)
  }),

  // Downloads the source cover if this series has none yet (older series, or a failed first try).
  ensureCover: publicProcedure.input(z.string()).mutation(async ({ input: slug }) => {
    requireSeries(slug)
    return withUrl((await ensureSeriesCover(slug)) ?? requireSeries(slug))
  }),

  // Chapter tallies are folded in here (one grouped query for all series) so
  // the library grid can show progress without an N+1 of `chapters.list`.
  list: publicProcedure.query(() => {
    const counts = chaptersRepo.countsBySeries()
    return seriesRepo.listSeries().map((s) => ({
      ...withUrl(s),
      chapterCount: counts.get(s.slug)?.total ?? 0,
      renderedCount: counts.get(s.slug)?.withVideo ?? 0,
      completeCount: counts.get(s.slug)?.complete ?? 0,
    }))
  }),

  get: publicProcedure.input(z.string()).query(({ input }) => ({ ...withUrl(requireSeries(input)), sync: syncView(input) })),

  update: publicProcedure.input(z.object({ slug: z.string(), ...seriesFields })).mutation(({ input: { slug, ...values } }) => {
    requireSeries(slug)
    return withUrl(seriesRepo.updateSeries(slug, values)!)
  }),

  // Uploads/replaces the series' end-credits background loop — see
  // main/features/video/videoRender.ts::renderEndCredits. One file per series, reused
  // across every chapter range's outro.
  setEndCredits: publicProcedure
    .input(
      z.object({
        slug: z.string(),
        // Either a file to import, or something already in the asset library.
        filePath: z.string().optional(),
        assetId: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const series = requireSeries(input.slug)
      if (input.assetId) {
        await detachAsset(series.endCreditsAssetId)
        seriesRepo.updateSeries(input.slug, { endCreditsAssetId: input.assetId })
      } else if (input.filePath) {
        // A file the user chose is theirs, not pipeline output — 'import' keeps
        // the orphan sweep off it once it's detached.
        await replaceAsset(
          series.endCreditsAssetId,
          input.filePath,
          (newAssetId) => {
            seriesRepo.updateSeries(input.slug, { endCreditsAssetId: newAssetId })
          },
          'import',
        )
      } else {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pass a filePath or an assetId' })
      }
      return withUrl(requireSeries(input.slug))
    }),

  removeEndCredits: publicProcedure.input(z.string()).mutation(async ({ input: slug }) => {
    const series = requireSeries(slug)
    await detachAsset(series.endCreditsAssetId)
    return withUrl(seriesRepo.updateSeries(slug, { endCreditsAssetId: null })!)
  }),

  // Manual alternative to thumbnail.generate (Gemini + Pollinations) — upload
  // your own image as the series thumbnail. Clears thumbnailFingerprint: that
  // field means "this image is the AI generation for this exact context,"
  // and a manual upload has no such provenance, so a later Regenerate must
  // not treat it as already up to date.
  setThumbnail: publicProcedure
    .input(z.object({ slug: z.string(), filePath: z.string().optional(), assetId: z.string().optional() }))
    .mutation(async ({ input }) => {
      const series = requireSeries(input.slug)
      const clearFingerprint = { thumbnailFingerprint: null }
      if (input.assetId) {
        await detachAsset(series.thumbnailAssetId)
        seriesRepo.updateSeries(input.slug, { thumbnailAssetId: input.assetId, ...clearFingerprint })
      } else if (input.filePath) {
        await replaceAsset(
          series.thumbnailAssetId,
          input.filePath,
          (newAssetId) => {
            seriesRepo.updateSeries(input.slug, { thumbnailAssetId: newAssetId, ...clearFingerprint })
          },
          'import',
        )
      } else {
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pass a filePath or an assetId' })
      }
      return withUrl(requireSeries(input.slug))
    }),

  removeThumbnail: publicProcedure.input(z.string()).mutation(async ({ input: slug }) => {
    const series = requireSeries(slug)
    await detachAsset(series.thumbnailAssetId)
    return withUrl(seriesRepo.updateSeries(slug, { thumbnailAssetId: null, thumbnailFingerprint: null })!)
  }),

  /**
   * Deletes a series and everything under it: every chapter (via the same
   * cascade `chapters.remove` uses), the cast registry and its reference
   * images, chapter ranges and their videos, story state, jobs, and the series'
   * own thumbnail, cover, end-credits and full-recap assets.
   *
   * Irreversible and large, so the caller must echo the slug back in
   * `confirmSlug` — the UI asks the user to type it, the same shape as
   * GitHub's repository delete. That check lives here and not only in the
   * renderer, because this is reachable from any tRPC caller.
   *
   * Rows are deleted before the assets they reference throughout, so an asset
   * is never removed while something still FKs into it.
   */
  remove: publicProcedure.input(z.object({ slug: z.string(), confirmSlug: z.string() })).mutation(async ({ input }) => {
    const series = requireSeries(input.slug)
    if (input.confirmSlug !== input.slug) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Confirmation did not match the series slug.',
      })
    }

    const chapters = chaptersRepo.listChaptersBySeries(input.slug)
    if (chapters.some((c) => hasResolvingGroupInChapter(c.id))) {
      throw new TRPCError({
        code: 'CONFLICT',
        message: 'A cast-resolve pass is naming a chapter’s groups in this series; try again in a moment.',
      })
    }
    for (const chapter of chapters) {
      await deleteChapterCascade(chapter.id)
    }

    for (const range of chapterRangesRepo.listChapterRangesBySeries(input.slug)) {
      chapterRangesRepo.deleteChapterRange(range.id)
      if (range.videoAssetId) await deleteAsset(range.videoAssetId)
      if (range.thumbnailAssetId) await deleteAsset(range.thumbnailAssetId)
    }

    for (const short of shortsRepo.listShortsBySeries(input.slug)) {
      shortsRepo.deleteShort(short.id)
      if (short.videoAssetId) await deleteAsset(short.videoAssetId)
      if (short.voiceOnlyAssetId) await deleteAsset(short.voiceOnlyAssetId)
    }

    for (const member of castRepo.listCastMembersBySeries(input.slug)) {
      const assetIds = castRepo.listRefs(member.id).map((r) => r.assetId)
      castRepo.deleteRefsByCastMember(member.id)
      castRepo.deleteCastMember(member.id)
      for (const assetId of assetIds) await deleteAsset(assetId)
    }

    jobsRepo.deleteByEntity('series', input.slug)

    seriesRepo.deleteSeries(input.slug)
    if (series.thumbnailAssetId) await deleteAsset(series.thumbnailAssetId)
    if (series.coverAssetId) await deleteAsset(series.coverAssetId)
    if (series.endCreditsAssetId) await deleteAsset(series.endCreditsAssetId)
    if (series.fullRecapAssetId) await deleteAsset(series.fullRecapAssetId)
    return true
  }),

  syncChapters: publicProcedure.input(z.string()).mutation(async ({ input: slug }) => {
    const series = requireSeries(slug)
    if (!series.sourceId || !series.sourceExternalId) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'This series has no linked source to sync from.',
      })
    }
    return syncSeriesChapters(slug)
  }),

  /** Turns the background poller's watch on/off for one series. */
  setSeriesWatched: publicProcedure.input(z.object({ slug: z.string(), watched: z.boolean() })).mutation(({ input }) => {
    requireSeries(input.slug)
    syncsRepo.setSeriesWatched(input.slug, input.watched)
    return syncView(input.slug)
  }),

  /** Fired when a sync (manual or poller) registers new chapters, so open pages refresh. */
  syncEvents: publicProcedure.subscription(() => observable<SeriesSyncEvent>((emit) => onSeriesSyncChange((event) => emit.next(event)))),
})
