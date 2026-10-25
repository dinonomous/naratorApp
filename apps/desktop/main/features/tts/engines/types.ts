import type { LanguageSpec } from '../../../shared/language'
import type { VoiceProfile } from '../voiceProfile'
import type { EngineId } from './meta'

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
  synthesize(request: SpeechRequest, signal?: AbortSignal): Promise<Waveform>
}
