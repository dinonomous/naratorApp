import { EMOTIONS, PACING, type EmotionPacing, type PacingEmotion } from '../narration/pacing/config'
import type { LanguageSpec } from '../../shared/language'
import { ENGINE_META } from './engines/meta'

/**
 * The narrator's voice as the user sets it: which Kokoro voices, how emotion mixes them, how fast and
 * how much air (docs/plans/desktop/19-voice-customization.md). One per series, falling back to the app
 * default (voiceSettings.ts). Import-free apart from the pacing table, so the renderer value-imports
 * the defaults and voice list, and tools/checks runs it bare.
 *
 * The defaults ARE the hardcoded values this replaced, so an untouched install sounds exactly as it
 * did (tools/checks/voiceProfile.check.ts proves it).
 */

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

/**
 * Which engine speaks (engines/meta.ts). Sarvam is not offered here: it stays a developer setting
 * (`TTS_PROVIDER=sarvam`) until its own gaps are closed (plan 19, decision 4).
 */
export const PROFILE_ENGINES = ['kokoro', 'openrouter'] as const
export type ProfileEngine = (typeof PROFILE_ENGINES)[number]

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

/** An OpenRouter speech model can't mix voices; emotion reaches it as pace and pauses (engines/audio.ts). */
export interface OpenRouterVoiceSettings {
  /** e.g. `openai/gpt-4o-mini-tts`; empty = not chosen yet. */
  model: string
  /** One of the model's `supported_voices`. Required (profileProblem): one narrator, one voice. */
  voice: string
}

export interface VoiceProfile {
  engine: ProfileEngine
  /** Multiplies every computed speed: 1.5 = the whole narration 50% faster, so the video is shorter. */
  speed: number
  /** Multiplies every pre-roll pause; 0 removes them. */
  pause: number
  /** Per-emotion speed curve, pull toward the emotion voice (Kokoro), and pre-roll pause (pacing.config.ts shape). */
  emotions: Record<PacingEmotion, EmotionPacing>
  kokoro: KokoroVoiceSettings
  openrouter: OpenRouterVoiceSettings
}

export const DEFAULT_VOICE_PROFILE: VoiceProfile = {
  engine: 'kokoro',
  speed: 1,
  pause: 1,
  emotions: structuredClone(PACING.emotion),
  kokoro: { baseVoice: 'am_adam', emotionVoice: 'am_michael', blendPower: 1, mix: true },
  openrouter: { model: '', voice: '' },
}

/** Every number's range: normalizeProfile clamps to it and the editor's sliders span it. */
export const VOICE_LIMITS = {
  speed: [0.5, 2],
  pause: [0, 3],
  blendPower: [0.2, 4],
  emotionSpeed: [0.5, 2],
  slope: [-1, 1],
  tension: [-1, 1],
  pauseFrom: [0, 1],
  pauseSeconds: [-2, 2],
} as const

/**
 * Any stored or sent profile, made safe: missing fields from the defaults, numbers clamped to what the
 * voice can take, unknown voices replaced. The one gate every profile passes through, so a hand-edited
 * row or an old saved shape can never reach the synthesizer.
 */
export function normalizeProfile(raw: unknown): VoiceProfile {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Partial<VoiceProfile>
  const d = DEFAULT_VOICE_PROFILE
  const kokoro: Partial<KokoroVoiceSettings> = p.kokoro ?? {}
  const openrouter: Partial<OpenRouterVoiceSettings> = p.openrouter ?? {}
  const emotions = {} as VoiceProfile['emotions']
  for (const e of EMOTIONS) {
    const row = (p.emotions?.[e] ?? {}) as Partial<EmotionPacing>
    const def = d.emotions[e]
    const pause = row.pause === null ? null : (row.pause ?? def.pause)
    emotions[e] = {
      speed: {
        base: num(row.speed?.base, def.speed.base, VOICE_LIMITS.emotionSpeed),
        slope: num(row.speed?.slope, def.speed.slope, VOICE_LIMITS.slope),
        limit: num(row.speed?.limit, def.speed.limit, VOICE_LIMITS.emotionSpeed),
      },
      tension: num(row.tension, def.tension, VOICE_LIMITS.tension),
      pause: pause && {
        from: num(pause.from, def.pause?.from ?? 0, VOICE_LIMITS.pauseFrom),
        base: num(pause.base, def.pause?.base ?? 0, VOICE_LIMITS.pauseSeconds),
        slope: num(pause.slope, def.pause?.slope ?? 0, VOICE_LIMITS.pauseSeconds),
      },
    }
  }
  return {
    engine: (PROFILE_ENGINES as readonly string[]).includes(p.engine as string) ? (p.engine as ProfileEngine) : d.engine,
    speed: num(p.speed, d.speed, VOICE_LIMITS.speed),
    pause: num(p.pause, d.pause, VOICE_LIMITS.pause),
    emotions,
    kokoro: {
      baseVoice: voice(kokoro.baseVoice, d.kokoro.baseVoice),
      emotionVoice: voice(kokoro.emotionVoice, d.kokoro.emotionVoice),
      blendPower: num(kokoro.blendPower, d.kokoro.blendPower, VOICE_LIMITS.blendPower),
      mix: typeof kokoro.mix === 'boolean' ? kokoro.mix : d.kokoro.mix,
    },
    openrouter: {
      model: text(openrouter.model, d.openrouter.model, 200),
      voice: text(openrouter.voice, d.openrouter.voice, 100),
    },
  }
}

/**
 * Short, stable id of what the chosen engine hears: what `audio_results.voice` records, so old audio is recognised
 * as stale. The other engine's block is left out: it is kept for switching back, and editing it changes no sound.
 */
export function profileKey(profile: VoiceProfile): string {
  const { engine, speed, pause, emotions, ...voices } = normalizeProfile(profile)
  // `mix: true` is left out so audio voiced before the switch existed keeps its key (it was mixed).
  const { mix, ...kokoro } = voices.kokoro
  const voice = engine === 'kokoro' ? (mix ? kokoro : voices.kokoro) : voices[engine]
  const text = JSON.stringify({ engine, speed, pause, emotions, voice })
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function num(value: unknown, fallback: number, [lo, hi]: readonly [number, number]): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(hi, Math.max(lo, value)) : fallback
}

function text(value: unknown, fallback: string, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : fallback
}

function voice(value: unknown, fallback: string): string {
  return (KOKORO_VOICES as readonly string[]).includes(value as string) ? (value as string) : fallback
}

/**
 * Why this profile can't voice anything yet, in words for the person fixing it; null when it can. One rule,
 * read by the editor (Save stays off), the API (refuses to store it) and the TTS stage (stops before panel 1).
 * `language` is the language of the line to voice.
 */
export function profileProblem(profile: VoiceProfile, language: LanguageSpec): string | null {
  const engine = ENGINE_META[profile.engine]
  if (!(engine.languages as readonly string[]).includes(language.code))
    return `${engine.name} can't speak ${language.name}. Choose a voice engine that can.`
  if (profile.engine === 'openrouter' && !profile.openrouter.model) return 'Choose an OpenRouter speech model for this voice.'
  // Without a named voice some models (fish-audio, 2026-10-17) invent a new speaker per request: every panel a
  // different person. A narrator must be one voice, so a voice is required.
  if (profile.engine === 'openrouter' && !profile.openrouter.voice)
    return 'Choose a voice — without one, some models use a different speaker for every line.'
  return null
}
