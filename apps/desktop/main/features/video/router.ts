import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as audioLayersRepo from '~/shared/db/repository/audioLayers'
import * as musicTracksRepo from '~/shared/db/repository/musicTracks'
import * as panelsRepo from '~/shared/db/repository/panels'
import { getAsset, resolvePath } from '~/shared/storage'
import { detachAsset } from '~/shared/storage/lifecycle'
import { mediaUrl } from '~/shared/storage/server'
import { probeDuration } from '~/shared/media/ffmpeg'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import { chapterSubtitleCues, saveSrtFile } from './subtitles'
import { VIDEO_EFFECTS } from './effects'
import type { AudioLayer } from '~/shared/db/schema'

/** Attaches the media-server url so the renderer can drop it into an <audio>. */
const withUrl = (layer: AudioLayer) => ({ ...layer, url: mediaUrl(layer.assetId) })

/**
 * The chapter timeline's audio layers. Owned by the video feature because the
 * render is what they ultimately mean — the editor places them, `videoStage`
 * mixes them in (see audioMix.ts for the shape both sides share).
 */
export const videoRouter = router({
  audioLayers: router({
    list: publicProcedure
      .input(z.object({ chapterId: z.number() }))
      .query(({ input }) => audioLayersRepo.listByChapter(input.chapterId).map(withUrl)),

    /** Places an already-imported sound again — the same file on a second cue. */
    addExisting: publicProcedure
      .input(
        z.object({
          chapterId: z.number(),
          assetId: z.string(),
          startSeconds: z.number().min(0).default(0),
          track: z.number().int().min(0).default(0),
        }),
      )
      .mutation(async ({ input }) => {
        const path = resolvePath(input.assetId)
        if (!path) throw new TRPCError({ code: 'NOT_FOUND', message: `No such asset: ${input.assetId}` })
        // Reuse what a previous cue of this same file already learned, and
        // otherwise fall back to the asset's own filename — a sound placed from
        // the library should read as its name on the timeline, not "sound".
        const existing = audioLayersRepo
          .listByChapter(input.chapterId)
          .find((l) => l.assetId === input.assetId)

        return withUrl(
          audioLayersRepo.insertAudioLayer({
            chapterId: input.chapterId,
            assetId: input.assetId,
            startSeconds: input.startSeconds,
            track: input.track,
            durationSeconds: existing?.durationSeconds ?? (await probeDuration(path)),
            label: existing?.label ?? getAsset(input.assetId)?.originalName ?? null,
          }),
        )
      }),

    update: publicProcedure
      .input(
        z.object({
          id: z.number(),
          startSeconds: z.number().min(0).optional(),
          gain: z.number().min(0).max(4).optional(),
          track: z.number().int().min(0).optional(),
          // The cue's own length, independent of the file's — trimming a bed
          // is the same edit the tag model will make when it crops one.
          clipSeconds: z.number().min(0.05).nullable().optional(),
          fadeSeconds: z.number().min(0).max(30).optional(),
          label: z.string().optional(),
        }),
      )
      .mutation(({ input: { id, ...values } }) => {
        const updated = audioLayersRepo.updateAudioLayer(id, values)
        if (!updated) throw new TRPCError({ code: 'NOT_FOUND', message: `No such audio layer: ${id}` })
        return withUrl(updated)
      }),

    remove: publicProcedure.input(z.number()).mutation(async ({ input: id }) => {
      const layer = audioLayersRepo.getAudioLayer(id)
      if (!layer) return true
      audioLayersRepo.deleteAudioLayer(id)
      // The same file may be placed on several cues, and `addExisting` allows
      // that across chapters — so the count has to be global, not this
      // chapter's. Freeing a file another chapter still cues would break its
      // render at the next mix. A tagged music track counts too: taking a bed
      // off one timeline must not empty the library.
      const stillUsed =
        audioLayersRepo.countByAsset(layer.assetId) > 0 ||
        musicTracksRepo.countByAsset(layer.assetId) > 0
      // `detachAsset`, not `deleteAsset`: a file the user imported survives
      // having no references (see storage/lifecycle.ts), so removing a sound
      // takes it off the timeline and leaves it in the bin.
      if (!stillUsed) await detachAsset(layer.assetId)
      return true
    }),
  }),

  /** YouTube subtitles for one chapter's video, timed on its clip plan. Asks where to save. */
  saveChapterSrt: publicProcedure.input(z.object({ chapterId: z.number() })).mutation(async ({ input }) => {
    const chapter = chaptersRepo.getChapter(input.chapterId)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No chapter ${input.chapterId}` })
    const { cues } = await chapterSubtitleCues(chapter.id)
    return saveSrtFile(`${chapter.seriesSlug}-ch${String(chapter.chapterNumber).padStart(3, '0')}`, cues)
  }),

  /** Per-panel VideoEffect assignment — the Effects dialog's pool + random assign. */
  effects: router({
    apply: publicProcedure
      .input(
        z.object({
          chapterId: z.number(),
          scope: z.enum(['chapter', 'series']),
          pool: z.array(z.enum(VIDEO_EFFECTS)).min(1),
        }),
      )
      .mutation(({ input }) => {
        const chapter = chaptersRepo.getChapter(input.chapterId)
        if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No chapter ${input.chapterId}` })

        const targetChapters =
          input.scope === 'series' ? chaptersRepo.listChaptersBySeries(chapter.seriesSlug) : [chapter]
        const panelIds = targetChapters.flatMap((c) => panelsRepo.listPanelsByChapter(c.id).map((p) => p.id))

        const assignments = panelIds.map((panelId) => ({
          panelId,
          effect: input.pool[Math.floor(Math.random() * input.pool.length)],
        }))
        const previous = panelsRepo.setPanelVideoEffects(assignments)
        return { count: assignments.length, previous }
      }),

    /** Plain setter, no randomization — what the client's Undo toast calls. */
    restore: publicProcedure
      .input(z.object({ assignments: z.array(z.object({ panelId: z.number(), effect: z.string() })) }))
      .mutation(({ input }) =>
        panelsRepo.setPanelVideoEffects(
          input.assignments.map((a) => ({ panelId: a.panelId, effect: a.effect })),
        ),
      ),
  }),
})
