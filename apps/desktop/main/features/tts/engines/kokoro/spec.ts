import { clampOr } from '../../../../shared/math'
import type { EngineSpec } from '../types'

/** The English voices in voices-v1.0.bin. The rest need phonemizers this app does not ship. */
export const KOKORO_VOICES = [
  'af_alloy',
  'af_aoede',
  'af_bella',
  'af_heart',
  'af_jessica',
  'af_kore',
  'af_nicole',
  'af_nova',
  'af_river',
  'af_sarah',
  'af_sky',
  'am_adam',
  'am_echo',
  'am_eric',
  'am_fenrir',
  'am_liam',
  'am_michael',
  'am_onyx',
  'am_puck',
  'am_santa',
  'bf_alice',
  'bf_emma',
  'bf_isabella',
  'bf_lily',
  'bm_daniel',
  'bm_fable',
  'bm_george',
  'bm_lewis',
] as const

/** `am_adam` -> { name: 'Adam', kind: 'American male' }: the prefix is accent + gender. */
export function describeVoice(id: string): { name: string; kind: string } {
  return { name: id[3].toUpperCase() + id.slice(4), kind: `${id[0] === 'b' ? 'British' : 'American'} ${id[1] === 'f' ? 'female' : 'male'}` }
}

/** Kokoro mixes two style vectors per line; emotion moves the mix (each emotion row's `tension`). */
export interface KokoroVoiceSettings {
  /** The voice at rest. */
  baseVoice: string
  /** The voice emotion pulls toward: `tension` in each emotion row sets how far. */
  emotionVoice: string
  /** Mix weight = tension ** blendPower. Above 1 keeps the base voice longer; below 1 reaches the emotion voice sooner. */
  blendPower: number
  /** false = every line in the base voice alone; emotion then shapes only pace and pauses. */
  mix: boolean
}

export const BLEND_POWER_RANGE = [0.2, 4] as const

const voice = (value: unknown, fallback: string) =>
  (KOKORO_VOICES as readonly string[]).includes(value as string) ? (value as string) : fallback

const defaults: KokoroVoiceSettings = { baseVoice: 'am_adam', emotionVoice: 'am_michael', blendPower: 1, mix: true }

/** Local Kokoro: free, offline, and the engine that mixes two voices by emotion. */
export const kokoroSpec: EngineSpec<KokoroVoiceSettings> = {
  name: 'Kokoro',
  note: 'On this computer · free',
  languages: ['en'],
  defaults,
  normalize: (raw) => ({
    baseVoice: voice(raw.baseVoice, defaults.baseVoice),
    emotionVoice: voice(raw.emotionVoice, defaults.emotionVoice),
    blendPower: clampOr(raw.blendPower, BLEND_POWER_RANGE, defaults.blendPower),
    mix: typeof raw.mix === 'boolean' ? raw.mix : defaults.mix,
  }),
  problem: () => null,
  // `mix: true` is left out so audio voiced before the switch existed keeps its key (it was mixed).
  audible: ({ mix, ...rest }) => (mix ? rest : { ...rest, mix }),
  label: (s) => `${s.baseVoice}+${s.emotionVoice}`,
  summary: (s) => {
    const { name, kind } = describeVoice(s.baseVoice)
    return { name, detail: kind }
  },
  leans: (s) => s.mix,
}
