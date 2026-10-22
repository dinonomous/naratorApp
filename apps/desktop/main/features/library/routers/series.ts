import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as seriesRepo from '~/shared/db/repository/series'
import * as storyStateRepo from '~/shared/db/repository/storyState'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import { getLatestArtifact } from '~/shared/db/repository/artifacts'
import { mediaUrlOrNull } from '~/shared/storage/server'
import { getSource } from '~/features/sources/registry'
import { ensureSeriesCover } from '~/features/sources/cover'
import { deleteAsset } from '~/shared/storage'
import { deleteChapterCascade } from '~/features/library/chapterMaintenance'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chapterRangesRepo from '~/shared/db/repository/chapterRanges'
import * as artifactsRepo from '~/shared/db/repository/artifacts'
import * as jobsRepo from '~/shared/db/repository/jobs'
import { detachAsset, replaceAsset } from '~/shared/storage/lifecycle'
import type { Series } from '~/shared/db/schema'

const seriesFields = {
  title: z.string().optional(),
  genre: z.string().optional(),
  defaultTone: z.string().optional(),
  userHints: z.string().optional(),
  narratorMode: z.string().optional(),
  narrationPerson: z.string().optional(),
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
  fullRecapUrl: mediaUrlOrNull(getLatestArtifact('series', s.slug, 'full_recap')?.assetId ?? null),
  endCreditsUrl: mediaUrlOrNull(s.endCreditsAssetId),
})

function requireSeries(slug: string) {
  const series = seriesRepo.getSeries(slug)
  if (!series) throw new TRPCError({ code: 'NOT_FOUND', message: `No such series: ${slug}` })
  return series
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

  get: publicProcedure.input(z.string()).query(({ input }) => withUrl(requireSeries(input))),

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
   * images, chapter ranges and their videos, story state, artifacts, jobs, and
   * the series' own thumbnail and end-credits assets.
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

    for (const chapter of chaptersRepo.listChaptersBySeries(input.slug)) {
      await deleteChapterCascade(chapter.id)
    }

    for (const range of chapterRangesRepo.listChapterRangesBySeries(input.slug)) {
      chapterRangesRepo.deleteChapterRange(range.id)
      if (range.videoAssetId) await deleteAsset(range.videoAssetId)
      if (range.thumbnailAssetId) await deleteAsset(range.thumbnailAssetId)
    }

    for (const member of castRepo.listCastMembersBySeries(input.slug)) {
      const assetIds = castRepo.listRefs(member.id).map((r) => r.assetId)
      castRepo.deleteRefsByCastMember(member.id)
      castRepo.deleteCastMember(member.id)
      for (const assetId of assetIds) await deleteAsset(assetId)
    }

    // deleteStoryState, NOT clearStoryState: the latter is an upsert that
    // leaves a live row whose series_slug still FKs into the series below.
    storyStateRepo.deleteStoryState(input.slug)
    artifactsRepo.deleteByEntity('series', input.slug)
    jobsRepo.deleteByEntity('series', input.slug)

    seriesRepo.deleteSeries(input.slug)
    if (series.thumbnailAssetId) await deleteAsset(series.thumbnailAssetId)
    if (series.coverAssetId) await deleteAsset(series.coverAssetId)
    if (series.endCreditsAssetId) await deleteAsset(series.endCreditsAssetId)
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
    const sourceChapters = await getSource(series.sourceId).getChapters(series.sourceExternalId)
    const existingNumbers = new Set(chaptersRepo.listChaptersBySeries(slug).map((c) => c.chapterNumber))
    const registered: number[] = []
    for (const ch of sourceChapters) {
      if (existingNumbers.has(ch.number)) continue
      chaptersRepo.insertChapter({ seriesSlug: slug, chapterNumber: ch.number, sourceUrl: ch.viewerUrl })
      // A source may list one number twice; the second must not hit the unique index.
      existingNumbers.add(ch.number)
      registered.push(ch.number)
    }
    return { registered, alreadyPresent: sourceChapters.length - registered.length }
  }),

  // Story memory keeps its own sub-router rather than being flattened onto series.*.
  story: router({
    get: publicProcedure.input(z.string()).query(({ input }) => storyStateRepo.getStoryState(input)),

    put: publicProcedure
      .input(
        z.object({
          slug: z.string(),
          totalSummary: z.string(),
          openHooks: z.array(z.string()),
          // Matches StoryStateData['recentChunks'] (repository/storyState.ts).
          // The UI only ever sends [] here — saving an empty array is how the
          // "drop the tail" button works — but this is a trust boundary, so the
          // real shape is stated rather than accepting any object.
          recentChunks: z.array(
            z.object({
              panelId: z.number(),
              narration: z.string(),
              emotion: z.string(),
              intensity: z.number(),
              openHook: z.string().nullable(),
              resolvedHook: z.string().nullable(),
            }),
          ),
        }),
      )
      .mutation(({ input: { slug, ...data } }) => {
        // Merge onto the current state rather than replacing it outright —
        // this input predates `foldedThroughChapter` (the tiered-memory fold
        // cursor) and a manual story-memory edit shouldn't reset it back to 0.
        const current = storyStateRepo.getStoryState(slug)
        storyStateRepo.putStoryState(slug, { ...current, ...data })
        return storyStateRepo.getStoryState(slug)
      }),

    clear: publicProcedure.input(z.string()).mutation(({ input }) => storyStateRepo.clearStoryState(input)),
  }),
})
