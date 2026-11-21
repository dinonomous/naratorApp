import { clamp, clampOr } from '../../../../shared/math'
import { cleanText, type EngineSpec } from '../types'

export interface ElevenLabsVoiceSettings {
  /** A `GET /v1/models` id that can do text to speech, e.g. `eleven_multilingual_v2`. */
  model: string
  /** A voice from the account's library (`GET /v2/voices`); empty = not chosen yet. */
  voiceId: string
  /** The voice's name, for the voice card. Not audible: renaming a voice leaves its audio current. */
  voiceName: string
  /** 0-1, the voice at rest. Lower is more expressive; each line's emotion lowers it further (lineStability). */
  stability: number
  /** 0-1, how closely the output keeps to the original voice. */
  similarity: number
  /** 0-1, exaggerates the speaker's style. Above 0 costs latency. */
  style: number
}

export const UNIT_RANGE = [0, 1] as const

/** How far a line at full tension takes stability down: 0.6 = to 40% of the resting value. */
const EMOTION_REACH = 0.6

/**
 * A line's stability: emotion makes the voice itself more expressive, the way Kokoro's mix leans toward a
 * second voice. v3 models take only three stability presets (0 creative, 0.5 natural, 1 robust), so the
 * value is snapped to the nearest one there.
 */
export function lineStability(settings: ElevenLabsVoiceSettings, tension: number): number {
  const value = clamp(settings.stability * (1 - EMOTION_REACH * clamp(tension, 0, 1)), 0, 1)
  return settings.model.startsWith('eleven_v3') ? Math.round(value * 2) / 2 : value
}

const defaults: ElevenLabsVoiceSettings = {
  model: 'eleven_multilingual_v2',
  voiceId: '',
  voiceName: '',
  stability: 0.5,
  similarity: 0.75,
  style: 0,
}

export const elevenlabsSpec: EngineSpec<ElevenLabsVoiceSettings> = {
  name: 'ElevenLabs',
  note: 'Online · billed per character',
  languages: ['en'],
  defaults,
  normalize: (raw) => ({
    model: cleanText(raw.model, defaults.model, 100),
    voiceId: cleanText(raw.voiceId, '', 100),
    voiceName: cleanText(raw.voiceName, '', 100),
    stability: clampOr(raw.stability, UNIT_RANGE, defaults.stability),
    similarity: clampOr(raw.similarity, UNIT_RANGE, defaults.similarity),
    style: clampOr(raw.style, UNIT_RANGE, defaults.style),
  }),
  problem: (s) => (!s.model ? 'Choose an ElevenLabs model.' : !s.voiceId ? 'Choose an ElevenLabs voice.' : null),
  audible: ({ voiceName, ...rest }) => rest,
  label: (s) => `${s.model}/${s.voiceId}`,
  summary: (s) => ({ name: s.voiceName || 'No voice chosen', detail: s.model }),
  leans: () => true,
}
