import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as audioLayersRepo from '~/shared/db/repository/audioLayers'
import * as musicAnalysisRepo from '~/shared/db/repository/musicAnalysis'
import * as musicTracksRepo from '~/shared/db/repository/musicTracks'
import { getAsset } from '~/shared/storage'
import { mediaUrl } from '~/shared/storage/server'
// The canonical emotion set lives with the pacing tables that consume it, and
// is what the narration stage may tag a panel with — so it is also exactly what
// a music track may be tagged FOR. A second list here would drift from it.
import { EMOTIONS } from '~/features/narration/pacing.config'
import { ensureAnalysis } from './analysis'
import { bedGain } from './measure'
import { scoreChapter } from './musicStage'

/**
 * The music library and the scorer. A file becomes music by being tagged with an
 * emotion; scoring lays beds where narration's tags say the mood holds. Output
 * is ordinary audio layers (`video.audioLayers` edits them).
 */
export const musicRouter = router({
  /** Every tagged track, with what was measured about it and the gain that implies. */
  library: publicProcedure.query(() => {
    const tracks = musicTracksRepo.listMusicTracks()
    const analysis = musicAnalysisRepo.listMusicAnalysis(tracks.map((t) => t.assetId))
    return tracks.map((track) => {
      const measured = analysis.get(track.assetId)
      return {
        ...track,
        name: getAsset(track.assetId)?.originalName ?? track.assetId,
        url: mediaUrl(track.assetId),
        loudnessLufs: measured?.loudnessLufs ?? null,
        energy: measured?.energy ?? null,
        /** What a bed of this track would play at — measured, not guessed. */
        bedGain: bedGain(measured?.loudnessLufs ?? null),
      }
    })
  }),

  /** Tags a file and measures it here, so scoring later is a pure DB read. */
  tag: publicProcedure
    .input(
      z.object({
        assetId: z.string(),
        emotion: z.enum(EMOTIONS),
      }),
    )
    .mutation(async ({ input }) => {
      const asset = getAsset(input.assetId)
      if (!asset) throw new TRPCError({ code: 'NOT_FOUND', message: `No such asset: ${input.assetId}` })
      if (asset.kind !== 'audio') {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `Not an audio file: ${asset.originalName ?? asset.id}`,
        })
      }

      await ensureAnalysis(input.assetId)
      return musicTracksRepo.upsertMusicTrack(input)
    }),

  untag: publicProcedure
    .input(z.object({ assetId: z.string(), emotion: z.enum(EMOTIONS) }))
    .mutation(({ input }) => {
      musicTracksRepo.deleteMusicTrack(input.assetId, input.emotion)
      // The file and its analysis stay — dropping a tag is not a delete.
      return true
    }),

  /** Scores the chapter now. The `music` stage runs exactly this. */
  score: publicProcedure
    .input(z.object({ chapterId: z.number() }))
    .mutation(({ input }) => scoreChapter(input.chapterId)),

  /** Removes every bed from the chapter, leaving hand-placed sounds alone. */
  clear: publicProcedure
    .input(z.object({ chapterId: z.number() }))
    .mutation(({ input }) => ({ removed: audioLayersRepo.deleteMusicByChapter(input.chapterId).length })),
})
