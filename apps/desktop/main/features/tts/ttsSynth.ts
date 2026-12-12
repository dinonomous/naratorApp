import fs from 'fs'
import fsp from 'fs/promises'
import { isCancelled } from '~/shared/cancel'
import { clamp } from '~/shared/math'
import { config } from '~/core/config'
import * as audioResultsRepo from '~/shared/db/repository/audioResults'
import * as narrationResultsRepo from '~/shared/db/repository/narrationResults'
import * as panelsRepo from '~/shared/db/repository/panels'
import { DEFAULT_LANGUAGE, getLanguage, type LanguageSpec } from '~/shared/language'
import { applyChunkPacing, smoothSpeeds } from '~/features/narration/pacing/pacing'
import { expandTitlesForSpeech, transformProsody } from './ttsText'
import { SAMPLE_RATE, SPEED_RANGE, VoiceSetupError, engineFor } from './engines'
import type { SpeechContext, SpokenAudio } from './engines/types'
import { speechContext, type ChapterLine } from './continuity'
import { RemoteError } from '~/shared/remote'
import { cleanNarrationText } from '~/features/narration/prompts/common'
import { tmpFile } from '~/shared/storage'
import { panelAudioFiles } from '~/shared/storage/paths'
import { encodeWavPCM16 } from '~/shared/media/wav'
import { DEFAULT_VOICE_PROFILE, profileKey, profileProblem, voiceDetail, type VoiceProfile } from './voiceProfile'
import { voiceProfileFor, voiceProfileForPanel } from './voiceSettings'
import { alignerFor, type WordTiming } from '~/features/subtitles/align'

/**
 * Shared by the
 * full-chapter `ttsStage` (main/features/tts/tts.ts) and the single-panel
 * `refreshPanelNarration` (main/features/narration/narrationRefresh.ts).
 *
 * Panel wavs are scratch, not library assets: the chapter video is the thing
 * worth keeping, and it already contains this audio. So the file lands in
 * `storage/tmp` (wiped on startup) under a name derived from the panel id,
 * and `ensurePanelAudio()` re-synthesizes it whenever it's gone. Nothing
 * accumulates, and the old "leaked orphaned.wav" failure mode can't exist
 * because there's no stored file to leak.
 *
 * Except for a billed engine (`billed`: ElevenLabs, OpenRouter, Sarvam): its wav is kept in `storage/voice/`
 * under the same name, because re-voicing on demand after every restart would pay for the chapter again.
 */

/**
 * What a panel's audio is made from. Speed, voice mix and pause are NOT inputs: they are worked out
 * here, at synthesis, from emotion + intensity and the series' voice profile — so a profile edit is
 * heard on the next voicing, without re-running narration (plan 19).
 */
export interface TtsChunkInput {
  /** The narration row's language code. */
  language: string
  panelId: number
  narrationResultId: number
  narration: string
  emotion: string
  intensity: number
}

/** The text the voice actually speaks: what every engine hears, and what the subtitle aligner times. */
export function spokenText(text: string, language: LanguageSpec): string {
  return transformProsody(expandTitlesForSpeech(cleanNarrationText(text), language))
}

/**
 * One line of speech from whichever engine the profile names (engines/, plan 20). The one gate every voicing
 * passes (stage, preview, outro, a video re-render): a profile that can't speak is refused here, before panel 1,
 * and the engine only ever sees cleaned, non-empty text at a speed inside SPEED_RANGE.
 */
async function synthesizeWaveform(
  text: string,
  speed: number,
  tension: number,
  profile: VoiceProfile,
  language: LanguageSpec,
  signal?: AbortSignal,
  context?: SpeechContext,
): Promise<SpokenAudio> {
  const problem = profileProblem(profile, language)
  if (problem) throw new VoiceSetupError(`${problem} (Narrator voice: the chapter's TTS view, or Settings)`)
  const transformed = spokenText(text, language)
  // Empty text: a near-silent 1-sample clip.
  if (!transformed.trim()) return { samples: new Float32Array(1), sampleRate: SAMPLE_RATE }
  signal?.throwIfAborted()

  const [lo, hi] = SPEED_RANGE
  return engineFor(profile).synthesize({ text: transformed, speed: clamp(speed, lo, hi), tension, language, profile, context }, signal)
}

/**
 * What `audio_results.voice` records — which backend and settings made this wav. Kokoro's carries the
 * profile's key, so audio voiced with older settings is recognised as stale.
 */
function voiceLabel(profile: VoiceProfile): string {
  const engine = engineFor(profile).id
  // Sarvam's speaker and model are env settings, not profile fields, so they go in the label themselves.
  const detail = engine === 'sarvam' ? `${config.sarvamTtsModel}/${config.sarvamTtsSpeaker}` : voiceDetail(profile)
  return `${engine}:${detail}:${profileKey(profile)}`
}

/**
 * Whether audio recorded as `label` was voiced with `profile`. Audio from before voice profiles carries
 * the old `base+tension` label; it was made with exactly the default settings, so it is current for as
 * long as the profile is still the default (otherwise every chapter would read as stale after upgrade).
 */
export function isCurrentVoice(label: string | undefined, profile: VoiceProfile): boolean {
  if (label === voiceLabel(profile)) return true
  const d = DEFAULT_VOICE_PROFILE
  return (
    engineFor(profile).id === 'kokoro' &&
    label === `${d.kokoro.baseVoice}+${d.kokoro.emotionVoice}` &&
    profileKey(profile) === profileKey(d)
  )
}

/**
 * Every voiced panel's speed in a chapter: its emotion's pace, eased against the panels before it (smoothSpeeds),
 * so the voice never lurches between two panels. Worked out from the narration rows, never from audio already
 * made, so voicing one panel alone gives the same speed as voicing the whole chapter.
 */
export function chapterVoiceSpeeds(chapterId: number, language: string, profile: VoiceProfile): Map<number, number> {
  const rows = narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId, language).filter((n) => n.text.trim())
  const speeds = smoothSpeeds(rows.map((n) => applyChunkPacing(n.emotion, n.intensity, n.text, profile).voiceSpeed))
  return new Map(rows.map((n, i) => [n.panelId, speeds[i]]))
}

function panelVoiceSpeed(panelId: number, language: string, profile: VoiceProfile): number | undefined {
  const chapterId = panelsRepo.getPanel(panelId)?.chapterId
  return chapterId === undefined ? undefined : chapterVoiceSpeeds(chapterId, language, profile).get(panelId)
}

/**
 * Whether stored audio still matches what would be voiced now: same voice settings, and the speed the chapter's
 * pacing gives it today. A neighbour's emotion edit can change this panel's eased speed, which the voice label alone misses.
 */
export function isCurrentAudio(
  audio: { voice: string; speed: number } | undefined,
  profile: VoiceProfile,
  speed: number | undefined,
): boolean {
  if (!audio || !isCurrentVoice(audio.voice, profile)) return false
  return speed === undefined || Math.abs(audio.speed - speed) < 0.005
}

/** Where a panel's wav lives — derived from the id, so no column stores it: scratch, or kept for a billed voice. */
function panelAudioPath(panelId: number, billed: boolean): string {
  const { scratch, kept } = panelAudioFiles(panelId)
  return billed ? kept : scratch
}

/**
 * The wav path for a panel, synthesizing it first if the scratch file isn't
 * there (a restart clears tmp). Everything needed to reproduce it lives in
 * `narration_results`, so this is always recoverable — that's what makes not
 * storing the audio safe. Returns null when the panel has no narration yet.
 *
 * Concurrent callers for one panel share a single synthesis: an <audio> element
 * fires several range requests while the first is still synthesizing, and each
 * would otherwise pay for its own Sarvam call.
 */
const inFlightAudio = new Map<number, Promise<string | null>>()

export interface EnsuredPanelAudio {
  path: string | null
  /** True only when this request had to recreate a scratch WAV. */
  restored: boolean
}

/** Same recovery as ensurePanelAudio, with an honest outcome for pipeline progress. */
export async function ensurePanelAudioWithStatus(panelId: number, signal?: AbortSignal): Promise<EnsuredPanelAudio> {
  const profile = voiceProfileForPanel(panelId)
  const wavPath = panelAudioPath(panelId, !!engineFor(profile).billed)
  // A wav from older voice settings is as good as missing: the video must carry the voice the user chose.
  const current = isCurrentAudio(
    audioResultsRepo.getLatestAudioResult(panelId),
    profile,
    panelVoiceSpeed(panelId, DEFAULT_LANGUAGE, profile),
  )
  if (fs.existsSync(wavPath) && current) {
    return { path: wavPath, restored: false }
  }

  let pending = inFlightAudio.get(panelId)
  if (!pending) {
    pending = synthesizeMissingPanelAudio(panelId, wavPath, signal).finally(() => inFlightAudio.delete(panelId))
    inFlightAudio.set(panelId, pending)
  }
  const restored = await pending
  if (!restored) return { path: null, restored: false }
  // An edit may have invalidated the result while it was synthesizing.
  if (!audioResultsRepo.getLatestAudioResult(panelId)) return ensurePanelAudioWithStatus(panelId, signal)
  return { path: restored, restored: true }
}

export function ensurePanelAudio(panelId: number, signal?: AbortSignal): Promise<string | null> {
  return ensurePanelAudioWithStatus(panelId, signal).then((result) => result.path)
}

async function synthesizeMissingPanelAudio(panelId: number, wavPath: string, signal?: AbortSignal): Promise<string | null> {
  const nr = narrationResultsRepo.getLatestNarrationResult(panelId, DEFAULT_LANGUAGE)
  if (!nr) return null
  await synthesizePanelAudio(
    {
      panelId,
      language: nr.language,
      narrationResultId: nr.id,
      narration: nr.text,
      emotion: nr.emotion,
      intensity: nr.intensity,
    },
    signal,
  )
  return fs.existsSync(wavPath) ? wavPath : null
}

/**
 * Synthesizes one panel's WAV and records its `audio_results` row. `chapterRun`: the TTS stage is re-voicing the
 * whole chapter in order, so the panels after this one are about to be replaced and are not stitched to.
 */
export async function synthesizePanelAudio(input: TtsChunkInput, signal?: AbortSignal, chapterRun = false): Promise<void> {
  const profile = voiceProfileForPanel(input.panelId)
  const engine = engineFor(profile)
  const pacing = applyChunkPacing(input.emotion, input.intensity, input.narration, profile)
  pacing.voiceSpeed = panelVoiceSpeed(input.panelId, input.language, profile) ?? pacing.voiceSpeed
  const language = getLanguage(input.language)
  const { samples, sampleRate, requestIds } = await synthesizeWaveform(
    input.narration,
    pacing.voiceSpeed,
    pacing.voiceTension,
    profile,
    language,
    signal,
    engine.continuity ? chapterContext(input, profile, language, chapterRun) : undefined,
  )
  const aligned = await alignSpoken(samples, sampleRate, spokenText(input.narration, language), language, signal)
  const isCurrent = () => {
    const row = narrationResultsRepo.getLatestNarrationResult(input.panelId, input.language)
    return (
      row?.id === input.narrationResultId &&
      row.text === input.narration &&
      row.emotion === input.emotion &&
      row.intensity === input.intensity
    )
  }
  const tmpPath = tmpFile('.wav')
  try {
    await fsp.writeFile(tmpPath, encodeWavPCM16(samples, sampleRate))
    signal?.throwIfAborted()
    if (!isCurrent()) return
    // Publish bytes and metadata without yielding to a concurrent text edit.
    const billed = !!engine.billed
    fs.renameSync(tmpPath, panelAudioPath(input.panelId, billed))
    // The other place may still hold this panel's audio from the voice used before (billed <-> free).
    fs.rmSync(panelAudioPath(input.panelId, !billed), { force: true })
    audioResultsRepo.insertAudioResult({
      panelId: input.panelId,
      narrationResultId: input.narrationResultId,
      voice: voiceLabel(profile),
      speed: pacing.voiceSpeed,
      appliedPause: pacing.voicePause,
      durationSeconds: samples.length / sampleRate,
      ...aligned,
      speechRequestIds: requestIds ? JSON.stringify(requestIds) : null,
    })
  } finally {
    await fsp.rm(tmpPath, { force: true })
  }
}

/**
 * The chapter around a panel, for an engine that stitches lines together (continuity.ts picks what is sent). A
 * neighbour's request ids count only for audio of its current words in the current voice: anything else is
 * stale and will be re-voiced, so stitching to it would join this line to audio that is about to go.
 */
function chapterContext(
  input: TtsChunkInput,
  profile: VoiceProfile,
  language: LanguageSpec,
  chapterRun: boolean,
): SpeechContext | undefined {
  const chapterId = panelsRepo.getPanel(input.panelId)?.chapterId
  if (chapterId === undefined) return undefined
  const audio = new Map(audioResultsRepo.listLatestAudioResultsByChapter(chapterId).map((a) => [a.panelId, a]))
  const lines = narrationResultsRepo.listLatestNarrationResultsByChapter(chapterId, input.language).map((nr): ChapterLine => {
    const a = audio.get(nr.panelId)
    const reusable = a?.speechRequestIds && a.narrationResultId === nr.id && isCurrentVoice(a.voice, profile)
    return {
      panelId: nr.panelId,
      spoken: spokenText(nr.panelId === input.panelId ? input.narration : nr.text, language),
      requestIds: reusable ? (JSON.parse(a.speechRequestIds!) as string[]) : [],
      // SQLite's current_timestamp is UTC without a zone.
      voicedAtMs: a ? new Date(`${a.createdAt.replace(' ', 'T')}Z`).getTime() : null,
    }
  })
  return speechContext(lines, input.panelId, Date.now(), { stitchAfter: !chapterRun })
}

let warnedUnavailable = false

/**
 * Word timings for the subtitles (plan 25), measured while the audio is still in memory. Never fails the voicing:
 * no aligner for the language, no model yet, or a failed run all store nulls, and the subtitles estimate instead.
 */
async function alignSpoken(
  samples: Float32Array,
  sampleRate: number,
  text: string,
  language: LanguageSpec,
  signal?: AbortSignal,
): Promise<{ wordTimings: string | null; aligner: string | null }> {
  const aligned = await alignWords(samples, sampleRate, text, language, signal)
  return aligned ? { wordTimings: JSON.stringify(aligned.words), aligner: aligned.aligner } : { wordTimings: null, aligner: null }
}

/** The aligner's word times for what was spoken, or null (see alignSpoken). `text` is the SPOKEN text. */
async function alignWords(
  samples: Float32Array,
  sampleRate: number,
  text: string,
  language: LanguageSpec,
  signal?: AbortSignal,
): Promise<{ words: WordTiming[]; aligner: string } | null> {
  const aligner = alignerFor(language)
  if (!aligner || !text.trim()) return null
  const result = await aligner.align({ samples, sampleRate }, text, language, signal)
  if (!result.ok) {
    if (result.reason === 'failed') console.warn(`[tts] word alignment failed: ${result.message}`)
    else if (!warnedUnavailable) {
      warnedUnavailable = true
      console.warn(`[tts] subtitle aligner unavailable, subtitles will be estimated: ${result.message}`)
    }
    return null
  }
  // ms precision is plenty (the model's frames are 80 ms). A word with no token has score -Infinity, stored as null.
  const r = (x: number) => Math.round(x * 1000) / 1000
  const words: WordTiming[] = result.words.map((w) => ({ ...w, start: r(w.start), end: r(w.end), score: r(w.score) }))
  return { words, aligner: aligner.id }
}

/**
 * A whole script voiced in ONE synthesis call, then aligned (plan 32, decisions 1-4). The engine splits long text at
 * sentence ends itself (kokoro.worker: over 510 phonemes, 200 ms between parts), so it reads as one narration.
 * Pacing is the profile's NEUTRAL line at intensity 0 (default profile: speed 0.96, tension 0.28), times `speed`,
 * the short's own knob; no per-emotion pacing. `words` times `splitWords(spokenText(text))`, or is null when
 * there is no aligner/model; a word the model could not spell has score -Infinity (features/shorts/timeline.ts maps them).
 */
export async function synthesizeAligned(
  text: string,
  opts: { profile: VoiceProfile; speed: number; signal?: AbortSignal; language?: string },
): Promise<{ samples: Float32Array; sampleRate: number; words: WordTiming[] | null }> {
  const language = getLanguage(opts.language ?? DEFAULT_LANGUAGE)
  const pacing = applyChunkPacing('neutral', 0, 'x', opts.profile)
  const { samples, sampleRate } = await synthesizeWaveform(
    text,
    pacing.voiceSpeed * opts.speed,
    pacing.voiceTension,
    opts.profile,
    language,
    opts.signal,
  )
  const aligned = await alignWords(samples, sampleRate, spokenText(text, language), language, opts.signal)
  return { samples, sampleRate, words: aligned?.words ?? null }
}

/**
 * One-off synthesis for text that isn't a panel's narration_results row (the
 * end-credits outro line — see main/features/video/outro.ts). Same pacing/waveform path
 * as a panel, minus everything that exists to make a wav re-derivable from a
 * DB row: there's no narration_results id to key off, so the caller owns the
 * returned path and is responsible for deleting it once it's been composited
 * into a video.
 */
export async function synthesizeAdHocAudio(
  text: string,
  emotion: string,
  intensity: number,
  options: { profile?: VoiceProfile; seriesSlug?: string; signal?: AbortSignal } = {},
): Promise<{ path: string; durationSeconds: number }> {
  const profile = options.profile ?? voiceProfileFor(options.seriesSlug)
  const pacing = applyChunkPacing(emotion, intensity, text, profile)
  const { samples, sampleRate } = await synthesizeWaveform(
    text,
    pacing.voiceSpeed,
    pacing.voiceTension,
    profile,
    getLanguage(DEFAULT_LANGUAGE),
    options.signal,
  )
  const wavPath = tmpFile('.wav')
  await fsp.writeFile(wavPath, encodeWavPCM16(samples, sampleRate))
  return { path: wavPath, durationSeconds: samples.length / sampleRate }
}

/**
 * Returns rather than throws once retries are exhausted, so one bad panel
 * doesn't abort the whole stage.
 *
 * Backs off between attempts. This loop used to retry instantly, on the
 * reasoning that local ONNX inference is never rate-limited — true of Kokoro,
 * false the moment TTS_PROVIDER=sarvam makes this a metered HTTP call, where
 * three instant retries just spend the same 429 three times. Costs a local
 * failure a couple of seconds it was never going to need anyway.
 */
export async function synthesizePanelAudioWithRetry(input: TtsChunkInput, signal?: AbortSignal, chapterRun = false): Promise<boolean> {
  for (let attempt = 1; attempt <= config.pipelineMaxRetries; attempt++) {
    signal?.throwIfAborted()
    try {
      await synthesizePanelAudio(input, signal, chapterRun)
      return true
    } catch (err) {
      if (isCancelled(err)) throw err
      // Every panel would fail the same way: stop the stage once, with the message, instead of per panel.
      if (isFatalForStage(err)) throw err
      // Our input was refused: the same request fails again, but maybe only for this line.
      const permanent = err instanceof RemoteError && err.kind === 'bad_request'
      if (permanent || attempt === config.pipelineMaxRetries) {
        console.warn(`[tts] Failed TTS for panel ${input.panelId} after ${attempt} attempt(s):`, err)
        return false
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000))
    }
  }
  return false
}

/** A failure no panel can get past: the voice isn't set up, the key is refused, or the account is out of credit. */
function isFatalForStage(err: unknown): boolean {
  return err instanceof VoiceSetupError || (err instanceof RemoteError && (err.kind === 'auth' || err.kind === 'quota'))
}
