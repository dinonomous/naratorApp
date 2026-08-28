import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as seriesRepo from '~/shared/db/repository/series'
import * as storyStateRepo from '~/shared/db/repository/storyState'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import { getLatestArtifact } from '~/shared/db/repository/artifacts'
import { mediaUrlOrNull } from '~/shared/storage/server'
import { getSource } from '~/features/sources/registry'
import { deleteAsset } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import type { Series } from '~/shared/db/schema'

const seriesFields = {
  title: z.string().optional(),
  genre: z.string().optional(),
  defaultTone: z.string().optional(),
  userHints: z.string().optional(),
  narratorMode: z.string().optional(),
  narrationPerson: z.string().optional(),
  narratorVoicePath: z.string().optional(),
  sourceId: z.string().optional(),
  sourceExternalId: z.string().optional(),
}

/** Attaches the resolved thumbnail + full-recap-video media URLs — same pattern as files.ts's `withUrl`. */
const withUrl = (s: Series) => ({
  ...s,
  thumbnailUrl: mediaUrlOrNull(s.thumbnailAssetId),
  fullRecapUrl: mediaUrlOrNull(getLatestArtifact('series', s.slug, 'full_recap')?.assetId ?? null),
  endCreditsUrl: mediaUrlOrNull(s.endCreditsAssetId),
})

function requireSeries(slug: string) {
  const series = seriesRepo.getSeries(slug)
  if (!series) throw new TRPCError({ code: 'NOT_FOUND', message: `No such series: ${slug}` })
  return series
}

export const seriesRouter = router({
  create: publicProcedure
    .input(z.object({ slug: z.string(), ...seriesFields }))
    .mutation(({ input }) => withUrl(seriesRepo.insertSeries(input))),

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

  update: publicProcedure
    .input(z.object({ slug: z.string(), ...seriesFields }))
    .mutation(({ input: { slug, ...values } }) => {
      requireSeries(slug)
      return withUrl(seriesRepo.updateSeries(slug, values)!)
    }),

  // Uploads/replaces the series' end-credits background loop — see
  // main/features/video/videoRender.ts::renderEndCredits. One file per series, reused
  // across every chapter range's outro.
  setEndCredits: publicProcedure
    .input(z.object({ slug: z.string(), filePath: z.string() }))
    .mutation(async ({ input }) => {
      const series = requireSeries(input.slug)
      await replaceAsset(series.endCreditsAssetId, input.filePath, (newAssetId) => {
        seriesRepo.updateSeries(input.slug, { endCreditsAssetId: newAssetId })
      })
      return withUrl(requireSeries(input.slug))
    }),

  removeEndCredits: publicProcedure.input(z.string()).mutation(async ({ input: slug }) => {
    const series = requireSeries(slug)
    if (series.endCreditsAssetId) await deleteAsset(series.endCreditsAssetId)
    return withUrl(seriesRepo.updateSeries(slug, { endCreditsAssetId: null })!)
  }),

  // Manual alternative to thumbnail.generate (Gemini + Pollinations) — upload
  // your own image as the series thumbnail. Clears thumbnailFingerprint: that
  // field means "this image is the AI generation for this exact context,"
  // and a manual upload has no such provenance, so a later Regenerate must
  // not treat it as already up to date.
  setThumbnail: publicProcedure
    .input(z.object({ slug: z.string(), filePath: z.string() }))
    .mutation(async ({ input }) => {
      const series = requireSeries(input.slug)
      await replaceAsset(series.thumbnailAssetId, input.filePath, (newAssetId) => {
        seriesRepo.updateSeries(input.slug, { thumbnailAssetId: newAssetId, thumbnailFingerprint: null })
      })
      return withUrl(requireSeries(input.slug))
    }),

  removeThumbnail: publicProcedure.input(z.string()).mutation(async ({ input: slug }) => {
    const series = requireSeries(slug)
    if (series.thumbnailAssetId) await deleteAsset(series.thumbnailAssetId)
    return withUrl(seriesRepo.updateSeries(slug, { thumbnailAssetId: null, thumbnailFingerprint: null })!)
  }),

  syncChapters: publicProcedure
    .input(z.string())
    .mutation(async ({ input: slug }) => {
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

    clear: publicProcedure
      .input(z.string())
      .mutation(({ input }) => storyStateRepo.clearStoryState(input)),
  }),
})
