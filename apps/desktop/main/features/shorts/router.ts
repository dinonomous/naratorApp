import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as musicAnalysisRepo from '~/shared/db/repository/musicAnalysis'
import * as musicTracksRepo from '~/shared/db/repository/musicTracks'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as seriesRepo from '~/shared/db/repository/series'
import * as shortsRepo from '~/shared/db/repository/shorts'
import type { Short } from '~/shared/db/schema'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { probeDuration } from '~/shared/media/ffmpeg'
import { deleteAsset, getAsset, resolvePath } from '~/shared/storage'
import { mediaUrlOrNull, panelUrl } from '~/shared/storage/server'
import { storedBeats } from '~/features/music/beats'
import { knobs, refusal, ShortScriptSchema } from './edit'
import { openBrief } from './briefData'
import { generateShortScript } from './generate'
import { emptyShortScript, estimateDropAt, estimateSeconds, normalizeShortScript, parseShortScript, scriptWords } from './script'
import { SHORTS } from './shorts.config'

/** `shorts.*`: the writer (generate) and the CRUD the Shorts tab and the MCP tools share (plan 32). trpc/router.ts merges it with the render router (pipeline/routers/shorts.ts). */

const id = z.object({ id: z.number() })

function requireShort(shortId: number): Short {
  const short = shortsRepo.getShort(shortId)
  if (!short) throw new TRPCError({ code: 'NOT_FOUND', message: `No such short: ${shortId}` })
  return short
}

/** A render reads the script and files, so editing or deleting under one is refused (the same rule as a running chapter). */
function refuseIfRendering(short: Short): void {
  if (short.status === 'rendering')
    throw new TRPCError({ code: 'CONFLICT', message: `Short ${short.id} is rendering; wait for it to finish` })
}

function requireTrack(assetId: string | null | undefined): void {
  if (assetId && !getAsset(assetId)) throw new TRPCError({ code: 'NOT_FOUND', message: `No such music asset: ${assetId}` })
}

/** A music file's name as a person reads it: the original file name without its extension. */
const trackName = (assetId: string): string => (getAsset(assetId)?.originalName ?? assetId).replace(/\.[a-z0-9]{2,4}$/i, '')

/** The row as the UI and the tools read it: script summary and media urls instead of the raw JSON. */
function summary(short: Short) {
  const script = parseShortScript(short.script)
  const analysis = short.musicAssetId ? musicAnalysisRepo.getMusicAnalysis(short.musicAssetId) : undefined
  const beats = analysis ? storedBeats(analysis) : null
  const shots = script.sentences.flatMap((s) => s.shots)
  const poster = shots[0] && panelsRepo.getPanel(shots[0].panelId)
  return {
    id: short.id,
    seriesSlug: short.seriesSlug,
    title: short.title,
    status: short.status,
    error: short.error,
    direction: short.direction,
    chapters: script.chapters,
    words: scriptWords(script),
    sentences: script.sentences.length,
    shots: shots.length,
    flashes: shots.filter((sh) => sh.flash).length,
    estimatedSeconds: Math.round(estimateSeconds(script) * 10) / 10,
    /** The track's detected drops and the chosen one (null = the strongest, at render). */
    estimatedDropAtSeconds: ((t) => (t === null ? null : Math.round(t * 10) / 10))(estimateDropAt(script)),
    music: beats && {
      durationSeconds: analysis?.durationSeconds ?? null,
      bpm: beats.bpm,
      drops: beats.drops,
      chosenDropSeconds: short.dropSeconds,
    },
    musicAssetId: short.musicAssetId,
    musicName: short.musicAssetId ? trackName(short.musicAssetId) : null,
    dropSeconds: short.dropSeconds,
    musicLevelDb: short.musicLevelDb,
    voiceSpeed: short.voiceSpeed,
    /** The first shot's picture (the video's own frame); null until the short has shots. */
    posterUrl: poster ? panelUrl(poster, { framed: true }) : null,
    /** What a render would refuse today; 0 for a short with no sentences (nothing written yet). */
    problemCount: shots.length > 0 ? check(short, script).problems.length : 0,
    videoAssetId: short.videoAssetId,
    videoUrl: mediaUrlOrNull(short.videoAssetId),
    voiceOnlyUrl: mediaUrlOrNull(short.voiceOnlyAssetId),
    createdAt: short.createdAt,
    updatedAt: short.updatedAt,
  }
}

/** The script against today's panels: what a render would refuse. */
function check(short: Short, script: ReturnType<typeof parseShortScript>) {
  return normalizeShortScript(script, {
    panels: panelsRepo.listPanelContext(short.seriesSlug, script.chapters),
    seriesTitle: seriesRepo.getSeries(short.seriesSlug)?.title ?? '',
  })
}

export const shortsWriterRouter = router({
  /** Writes the script and saves it as a draft. Returns the short and what the script still breaks. */
  generate: publicProcedure.input(id).mutation(async ({ input }) => {
    const short = requireShort(input.id)
    refuseIfRendering(short)
    return withUsageScope({ seriesSlug: short.seriesSlug, stage: 'shorts' }, () => generateShortScript(input.id))
  }),

  /** `durationSeconds` is the rendered file's real length (ffprobe, ~30 ms a file); the estimate is only for drafts. */
  list: publicProcedure.input(z.object({ slug: z.string() })).query(({ input }) =>
    Promise.all(
      shortsRepo.listShortsBySeries(input.slug).map(async (short) => {
        const videoPath = short.videoAssetId ? resolvePath(short.videoAssetId) : null
        return { ...summary(short), durationSeconds: videoPath ? await probeDuration(videoPath) : null }
      }),
    ),
  ),

  /** The chapters a short may use (the ones with narration), for the New short form. */
  narratedChapters: publicProcedure.input(z.object({ slug: z.string() })).query(({ input }) => openBrief(input.slug).narrated),

  /** The music picker: one row per tagged track (list_music's shape, without the loudness). */
  tracks: publicProcedure.query(() => {
    const tracks = musicTracksRepo.listMusicTracks()
    const analysis = musicAnalysisRepo.listMusicAnalysis(tracks.map((t) => t.assetId))
    return [...new Set(tracks.map((t) => t.assetId))].map((assetId) => {
      const found = analysis.get(assetId)
      const { bpm, drops } = found ? storedBeats(found) : { bpm: null, drops: [] }
      return { id: assetId, name: trackName(assetId), bpm, drops: drops.length }
    })
  }),

  /** One short in full: the stored script, what it would break today, and the track's detected drops. */
  get: publicProcedure.input(id).query(async ({ input }) => {
    const short = requireShort(input.id)
    const script = parseShortScript(short.script)
    const videoPath = short.videoAssetId ? resolvePath(short.videoAssetId) : null
    return {
      ...summary(short),
      script,
      problems: check(short, script).problems,
      videoPath,
      durationSeconds: videoPath ? await probeDuration(videoPath) : null,
      voiceOnlyPath: short.voiceOnlyAssetId ? resolvePath(short.voiceOnlyAssetId) : null,
    }
  }),

  create: publicProcedure
    .input(
      z.object({
        slug: z.string(),
        title: z.string().trim().max(120).optional(),
        direction: z.string().trim().max(SHORTS.writer.maxDirection).optional(),
        musicAssetId: z.string().optional(),
        /** The creator's chapter range; the writer keeps it instead of choosing (narrated chapters only). */
        chapters: z.array(z.number().int()).min(1).max(SHORTS.writer.maxChapters).optional(),
      }),
    )
    .mutation(({ input }) => {
      if (!seriesRepo.getSeries(input.slug)) throw new TRPCError({ code: 'NOT_FOUND', message: `No series ${input.slug}` })
      requireTrack(input.musicAssetId)
      const chapters = [...new Set(input.chapters ?? [])].sort((a, b) => a - b)
      if (chapters.length > 0) {
        const narrated = openBrief(input.slug).narrated
        const missing = chapters.filter((n) => !narrated.includes(n))
        if (missing.length > 0) throw new TRPCError({ code: 'BAD_REQUEST', message: `Chapter ${missing.join(', ')} has no narration yet` })
      }
      return summary(
        shortsRepo.createShort({
          seriesSlug: input.slug,
          title: input.title ?? '',
          direction: input.direction ?? '',
          musicAssetId: input.musicAssetId,
          ...(chapters.length > 0 && { script: JSON.stringify({ ...emptyShortScript(), chapters }) }),
        }),
      )
    }),

  /** A script is validated like the intro editor's save: any problem refuses the whole save and lists them. */
  update: publicProcedure
    .input(
      z.object({
        id: z.number(),
        title: z.string().trim().max(120).optional(),
        direction: z.string().trim().max(SHORTS.writer.maxDirection).optional(),
        script: ShortScriptSchema.optional(),
        musicAssetId: z.string().nullable().optional(),
        dropSeconds: z.number().min(0).nullable().optional(),
        musicLevelDb: knobs.musicLevelDb.optional(),
        voiceSpeed: knobs.voiceSpeed.optional(),
      }),
    )
    .mutation(({ input: { id: shortId, script, ...patch } }) => {
      const short = requireShort(shortId)
      refuseIfRendering(short)
      requireTrack(patch.musicAssetId)
      let stored: string | undefined
      if (script) {
        const parsed = {
          version: 1 as const,
          chapters: script.chapters,
          sentences: script.sentences,
          cta: script.cta ?? '',
          postCopy: script.postCopy ?? '',
        }
        const { script: kept, problems } = check(short, parsed)
        if (problems.length > 0) throw new TRPCError({ code: 'BAD_REQUEST', message: refusal(problems) })
        stored = JSON.stringify(kept)
      }
      return summary(shortsRepo.updateShort(shortId, { ...patch, ...(stored && { script: stored }) })!)
    }),

  delete: publicProcedure.input(id).mutation(async ({ input }) => {
    const short = requireShort(input.id)
    refuseIfRendering(short)
    shortsRepo.deleteShort(short.id)
    if (short.videoAssetId) await deleteAsset(short.videoAssetId)
    if (short.voiceOnlyAssetId) await deleteAsset(short.voiceOnlyAssetId)
    return true
  }),
})
