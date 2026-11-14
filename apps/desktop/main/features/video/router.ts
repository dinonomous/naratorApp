import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as audioLayersRepo from '~/shared/db/repository/audioLayers'
import * as musicTracksRepo from '~/shared/db/repository/musicTracks'
import * as panelsRepo from '~/shared/db/repository/panels'
import sharp from 'sharp'
import { getAsset, importFile, resolvePath } from '~/shared/storage'
import { detachAsset } from '~/shared/storage/lifecycle'
import { mediaUrl, mediaUrlOrNull, panelUrl } from '~/shared/storage/server'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { probeDuration } from '~/shared/media/ffmpeg'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import { chapterSubtitleCues, saveSrtFile } from './subtitles'
import { VIDEO_EFFECTS } from './effects'
import { MAX_GAIN } from './audioMix'
import { MARGIN_RANGE, OPACITY_RANGE, SIZE_RANGE, TEXT_MAX, WATERMARK_POSITIONS, watermarkKey } from './watermark'
import { appWatermark, setAppWatermark } from './watermarkRender'
import type { AudioLayer } from '~/shared/db/schema'

/** Attaches the media-server url so the renderer can drop it into an <audio>. */
const withUrl = (layer: AudioLayer) => ({ ...layer, url: mediaUrl(layer.assetId) })

const watermarkInput = z.object({
  enabled: z.boolean(),
  kind: z.enum(['image', 'text']),
  imageAssetId: z.string().nullable(),
  text: z.string().max(TEXT_MAX),
  textColor: z.string().regex(/^#[0-9a-f]{6}$/i),
  position: z.enum(WATERMARK_POSITIONS),
  size: z.number().min(SIZE_RANGE[0]).max(SIZE_RANGE[1]),
  opacity: z.number().min(OPACITY_RANGE[0]).max(OPACITY_RANGE[1]),
  margin: z.number().min(MARGIN_RANGE[0]).max(MARGIN_RANGE[1]),
})

/** The app-wide watermark plus what the Settings card needs to draw it: the image url and the current key. */
function watermarkView() {
  const settings = appWatermark()
  return { settings, imageUrl: mediaUrlOrNull(settings.imageAssetId), key: watermarkKey(settings) }
}

export const videoRouter = router({
  /** The watermark burned into every video (plan 21). Set in Settings; no series level. */
  watermark: router({
    get: publicProcedure.query(() => watermarkView()),
    set: publicProcedure.input(watermarkInput).mutation(({ input }) => {
      if (input.imageAssetId && !resolvePath(input.imageAssetId)) {
        throw new TRPCError({ code: 'NOT_FOUND', message: 'That image is no longer in the library. Pick it again.' })
      }
      try {
        setAppWatermark(input)
      } catch (err) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: (err as Error).message })
      }
      return watermarkView()
    }),
    /** Imports a picked file as the watermark image (not saved yet). Refuses anything sharp can't read as an image. */
    importImage: publicProcedure.input(z.string()).mutation(async ({ input: filePath }) => {
      const meta = await sharp(filePath)
        .metadata()
        .catch(() => null)
      if (!meta?.width || !meta.height || !['png', 'jpeg', 'webp', 'svg', 'gif', 'avif'].includes(meta.format ?? '')) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'That file is not an image. Use a PNG (transparent works best), JPEG, WebP or SVG.',
        })
      }
      const asset = await importFile(filePath)
      return { assetId: asset.id, url: mediaUrl(asset.id), width: meta.width, height: meta.height }
    }),
    /** A real panel for the preview frame; null when nothing is narrated yet. */
    previewPanel: publicProcedure.query(() => {
      const id = narrationResultsRepo.latestNarratedPanelId()
      const panel = id === null ? undefined : panelsRepo.getPanel(id)
      return panel ? panelUrl(panel, { framed: true }) : null
    }),
  }),

  /**
   * The chapter timeline's audio layers. Owned by the video feature because the render is what they ultimately
   * mean: the editor places them, `videoStage` mixes them in (see audioMix.ts for the shape both sides share).
   */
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
        const existing = audioLayersRepo.listByChapter(input.chapterId).find((l) => l.assetId === input.assetId)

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
          gain: z.number().min(0).max(MAX_GAIN).optional(),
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
      const stillUsed = audioLayersRepo.countByAsset(layer.assetId) > 0 || musicTracksRepo.countByAsset(layer.assetId) > 0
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
    const { cues, estimated } = await chapterSubtitleCues(chapter.id)
    return saveSrtFile(`${chapter.seriesSlug}-ch${String(chapter.chapterNumber).padStart(3, '0')}`, cues, estimated)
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

        const targetChapters = input.scope === 'series' ? chaptersRepo.listChaptersBySeries(chapter.seriesSlug) : [chapter]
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
      .mutation(({ input }) => panelsRepo.setPanelVideoEffects(input.assignments.map((a) => ({ panelId: a.panelId, effect: a.effect })))),
  }),
})
