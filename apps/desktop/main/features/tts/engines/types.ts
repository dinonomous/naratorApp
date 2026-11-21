import type { LanguageSpec } from '../../../shared/language'
import type { VoiceProfile } from '../voiceProfile'
import type { EngineId } from './specs'

/**
 * The port every speech engine implements, local or online (plan 20). Speech-shaped, not vendor-shaped:
 * Kokoro answers it from a worker pool, OpenRouter and Sarvam over the remote transport. Everything after it
 * (WAV encoding, clip timing, the audio mix) only ever sees a `Waveform`.
 */

/** Every engine's output rate, whatever the vendor sends, so nothing downstream resamples. */
export const SAMPLE_RATE = 24000

/** Mono, at SAMPLE_RATE. */
export interface Waveform {
  samples: Float32Array
  sampleRate: number
}

/** The speeds every engine takes: Bulbul's pace range, and one ffmpeg atempo stage covers it. */
export const SPEED_RANGE = [0.5, 2] as const

export interface SpeechRequest {
  /** Already cleaned for speech (ttsText). Never empty: the caller handles silence. */
  text: string
  /** Pacing x the profile's coefficient, clamped to SPEED_RANGE. */
  speed: number
  /** 0-1: how far toward the emotion voice (blend engines). */
  tension: number
  /** The language of `text`; profileProblem has already checked this engine lists it. */
  language: LanguageSpec
  /** The engine reads its own block (`profile.kokoro`, `profile.openrouter`). */
  profile: VoiceProfile
  /** The lines either side, for an engine with `continuity` (../continuity.ts builds it). Absent for a one-off line. */
  context?: SpeechContext
}

/**
 * What surrounds a panel's line in the chapter, so an online voice can carry its intonation across the cut.
 * Per side, request ids win and text is the fallback (continuity.ts `stitchFields` sends one of the two).
 */
export interface SpeechContext {
  /** This engine's request ids for the audio just before, oldest first, at most 3. */
  previousIds: string[]
  /** This engine's request ids for the audio just after, nearest first, at most 3. */
  nextIds: string[]
  /** The spoken text just before (its tail); absent at the start of the chapter. */
  previousText?: string
  /** The spoken text just after (its head); absent at the end of the chapter. */
  nextText?: string
}

/** A voiced line. `requestIds`: the vendor's ids for the requests that made it, in order (stitching engines only). */
export interface SpokenAudio extends Waveform {
  requestIds?: string[]
}

/**
 * The voice can't work as set up (no model chosen, …): retrying won't help and every line would fail the
 * same way, so the TTS stage stops at the first one instead of trying each panel.
 */
export class VoiceSetupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VoiceSetupError'
  }
}

export interface SpeechEngine {
  id: EngineId
  synthesize(request: SpeechRequest, signal?: AbortSignal): Promise<SpokenAudio>
  /** Most lines in flight at once; the TTS stage runs no more workers than this. Unset = the stage's own cap. */
  maxConcurrent?: number
  /** Wants the neighbouring lines (`request.context`) to keep its delivery continuous across panels. */
  continuity?: boolean
  /**
   * Each line costs money. Its panel audio is then kept across restarts (storage/voice/) instead of living in
   * scratch, which is wiped on startup: re-voicing a chapter for every render after a restart would bill it again.
   */
  billed?: boolean
}

/**
 * The settings half of an engine, import-free: the voice editor, the API and tools/checks read it bare. `S` is
 * the engine's block in the voice profile (`profile.kokoro`, `profile.elevenlabs`, …). The runtime half
 * (SpeechEngine) lives beside it in the engine's folder; specs.ts lists the specs, index.ts the engines.
 */
export interface EngineSpec<S> {
  name: string
  /** Where it runs and what it costs, in a few words. */
  note: string
  /** Language codes (shared/language) this engine can voice; profileProblem refuses a line outside them. */
  languages: readonly string[]
  defaults: S
  /** Any stored or sent block made safe: missing fields from `defaults`, numbers clamped, text trimmed. */
  normalize(raw: Partial<S>): S
  /** Why this block can't voice anything yet, for the person fixing it; null when it can. */
  problem(settings: S): string | null
  /** The part of the block you can hear: profileKey hashes it, so changing anything else leaves audio current. */
  audible(settings: S): unknown
  /** What `audio_results.voice` names for this voice, ahead of the profile key. */
  label(settings: S): string
  /** The voice card's line: the voice's name, then what kind of voice it is. */
  summary(settings: S): { name: string; detail: string }
  /** Whether each emotion's lean (`tension`) changes the voice itself, beyond pace and pauses. */
  leans(settings: S): boolean
}

/** A trimmed string capped at `max`, or the fallback when it isn't a string. */
export function cleanText(value: unknown, fallback: string, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : fallback
}
