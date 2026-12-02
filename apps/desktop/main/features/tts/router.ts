import fsp from 'fs/promises'
import path from 'path'
import { randomUUID } from 'crypto'
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE, getLanguage } from '~/shared/language'
import { storageDirs } from '~/shared/storage/paths'
import { panelAudioUrl, tmpAudioUrl } from '~/shared/storage/server'
import { EMOTIONS } from '~/features/narration/pacing/config'
import { normalizeProfile, profileProblem, type VoiceProfile } from './voiceProfile'
import { appVoiceProfile, seriesVoiceProfile, setAppVoiceProfile, setSeriesVoiceProfile, voiceProfileFor } from './voiceSettings'
import { chapterVoiceSpeeds, isCurrentAudio, synthesizeAdHocAudio } from './ttsSynth'
import { listElevenLabsCatalog, listSpeechModels } from './engines'

/** Shape-checked here; every value is then clamped by normalizeProfile, the one gate a profile passes. */
const profileInput = z.custom<VoiceProfile>((v) => typeof v === 'object' && v !== null && !Array.isArray(v), 'not a voice profile')

/**
 * What every ▶ in the editor says: ONE fixed line, so the only thing that changes between two plays is the
 * setting that was moved. Spoken at a charged-but-not-peak intensity.
 */
const PREVIEW_INTENSITY = 0.8
const SAMPLE_LINE = 'He reaches for the blade, and for a long moment the whole room goes silent.'

/** The same rule the editor and the TTS stage apply: a voice that can't speak is never stored or tried. */
function speakable(profile: VoiceProfile): VoiceProfile {
  const clean = normalizeProfile(profile)
  const problem = profileProblem(clean, getLanguage(DEFAULT_LANGUAGE))
  if (problem) throw new TRPCError({ code: 'BAD_REQUEST', message: problem })
  return clean
}

// ponytail: keeps only the latest preview file; tmp is wiped at startup anyway.
let lastPreview: string | undefined

export const ttsRouter = router({
  /** OpenRouter's speech models and each one's voices, for the editor's pickers. Not billed; cached per session. */
  speechModels: publicProcedure.input(z.object({ refresh: z.boolean().optional() })).query(({ input }) => listSpeechModels(input.refresh)),

  /** ElevenLabs' speech models and the account's voice library, for the editor's pickers. Not billed; cached per session. */
  elevenlabsCatalog: publicProcedure
    .input(z.object({ refresh: z.boolean().optional() }))
    .query(({ input }) => listElevenLabsCatalog(input.refresh)),

  /** The app default, and the series' own profile (null = follows the default). */
  profile: publicProcedure.input(z.object({ seriesSlug: z.string().optional() })).query(({ input }) => ({
    app: appVoiceProfile(),
    series: input.seriesSlug ? seriesVoiceProfile(input.seriesSlug) : null,
  })),

  setAppProfile: publicProcedure.input(profileInput).mutation(({ input }) => setAppVoiceProfile(speakable(input))),

  /** `profile: null` puts the series back on the app default. */
  setSeriesProfile: publicProcedure
    .input(z.object({ seriesSlug: z.string(), profile: profileInput.nullable() }))
    .mutation(({ input }) => setSeriesVoiceProfile(input.seriesSlug, input.profile && speakable(input.profile))),

  /** Speaks a line with an UNSAVED profile, so a setting can be heard before it is kept. */
  preview: publicProcedure.input(z.object({ profile: profileInput, emotion: z.enum(EMOTIONS) })).mutation(async ({ input }) => {
    const { path: wav } = await synthesizeAdHocAudio(SAMPLE_LINE, input.emotion, PREVIEW_INTENSITY, {
      profile: speakable(input.profile),
    })
    const name = `tts-preview-${randomUUID()}.wav`
    await fsp.rename(wav, path.join(storageDirs().tmp, name))
    if (lastPreview) await fsp.rm(path.join(storageDirs().tmp, lastPreview), { force: true }).catch(() => {})
    lastPreview = name
    return { url: tmpAudioUrl(name) }
  }),

  /**
   * The chapter's narrated lines with their audio, and which were voiced with settings other than the
   * series' current ones (stale: re-voicing the chapter, or re-rendering its video, brings them up to date).
   */
  chapterLines: publicProcedure.input(z.object({ chapterId: z.number() })).query(({ input }) => {
    const chapter = chaptersRepo.getChapter(input.chapterId)
    if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `Chapter ${input.chapterId} not found` })
    const profile = voiceProfileFor(chapter.seriesSlug)
    const audio = new Map(audioResultsRepo.listLatestAudioResultsByChapter(input.chapterId).map((a) => [a.panelId, a]))
    const speeds = chapterVoiceSpeeds(input.chapterId, DEFAULT_LANGUAGE, profile)
    const lines = narrationResultsRepo
      .listLatestNarrationResultsByChapter(input.chapterId, DEFAULT_LANGUAGE)
      .filter((n) => n.text.trim())
      .map((n) => {
        const a = audio.get(n.panelId)
        return {
          panelId: n.panelId,
          panelIndex: n.panelIndex,
          text: n.text,
          emotion: n.emotion,
          intensity: n.intensity,
          durationSeconds: a?.durationSeconds ?? null,
          voiced: Boolean(a),
          stale: Boolean(a) && !isCurrentAudio(a, profile, speeds.get(n.panelId)),
          audioUrl: a ? panelAudioUrl(n.panelId, a.id) : null,
        }
      })
      .sort((x, y) => x.panelIndex - y.panelIndex)
    return { lines, stale: lines.filter((l) => l.stale).length, voiced: lines.filter((l) => l.voiced).length }
  }),
})
