import { EMOTIONS, PACING, type EmotionPacing, type PacingEmotion } from '../narration/pacing/config'
import type { LanguageSpec } from '../../shared/language'
import { clampOr } from '../../shared/math'
import { ENGINE_SPECS, PROFILE_ENGINES, specOf, type EngineSettings, type ProfileEngine } from './engines/specs'

/**
 * The narrator's voice as the user sets it: which engine and voice (each engine's own block, engines/<id>/spec.ts),
 * how emotion moves it, how fast and how much air (docs/plans/desktop/19-voice-customization.md). One per series, falling back to the app
 * default (voiceSettings.ts). Import-free apart from the pacing table, so the renderer value-imports
 * the defaults and voice list, and tools/checks runs it bare.
 *
 * The defaults ARE the hardcoded values this replaced, so an untouched install sounds exactly as it
 * did (tools/checks/voiceProfile.check.ts proves it).
 */

export { PROFILE_ENGINES, type ProfileEngine } from './engines/specs'

/** The shared settings, then one block per engine (engines/<id>/spec.ts): every block is kept, only `engine`'s speaks. */
export interface VoiceProfile extends EngineSettings {
  engine: ProfileEngine
  /** Multiplies every computed speed: 1.5 = the whole narration 50% faster, so the video is shorter. */
  speed: number
  /** Multiplies every pre-roll pause; 0 removes them. */
  pause: number
  /** Per-emotion speed curve, pull toward the emotion voice (Kokoro), and pre-roll pause (pacing.config.ts shape). */
  emotions: Record<PacingEmotion, EmotionPacing>
}

const engineDefaults = Object.fromEntries(PROFILE_ENGINES.map((id) => [id, structuredClone(ENGINE_SPECS[id].defaults)])) as EngineSettings

export const DEFAULT_VOICE_PROFILE: VoiceProfile = {
  engine: 'kokoro',
  speed: 1,
  pause: 1,
  emotions: structuredClone(PACING.emotion),
  ...engineDefaults,
}

/** Every number's range: normalizeProfile clamps to it and the editor's sliders span it. */
export const VOICE_LIMITS = {
  speed: [0.5, 2],
  pause: [0, 3],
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
  const emotions = {} as VoiceProfile['emotions']
  for (const e of EMOTIONS) {
    const row = (p.emotions?.[e] ?? {}) as Partial<EmotionPacing>
    const def = d.emotions[e]
    const pause = row.pause === null ? null : (row.pause ?? def.pause)
    emotions[e] = {
      speed: {
        base: clampOr(row.speed?.base, VOICE_LIMITS.emotionSpeed, def.speed.base),
        slope: clampOr(row.speed?.slope, VOICE_LIMITS.slope, def.speed.slope),
        limit: clampOr(row.speed?.limit, VOICE_LIMITS.emotionSpeed, def.speed.limit),
      },
      tension: clampOr(row.tension, VOICE_LIMITS.tension, def.tension),
      pause: pause && {
        from: clampOr(pause.from, VOICE_LIMITS.pauseFrom, def.pause?.from ?? 0),
        base: clampOr(pause.base, VOICE_LIMITS.pauseSeconds, def.pause?.base ?? 0),
        slope: clampOr(pause.slope, VOICE_LIMITS.pauseSeconds, def.pause?.slope ?? 0),
      },
    }
  }
  return {
    engine: (PROFILE_ENGINES as readonly string[]).includes(p.engine as string) ? (p.engine as ProfileEngine) : d.engine,
    speed: clampOr(p.speed, VOICE_LIMITS.speed, d.speed),
    pause: clampOr(p.pause, VOICE_LIMITS.pause, d.pause),
    emotions,
    ...(Object.fromEntries(
      PROFILE_ENGINES.map((id) => {
        const raw: unknown = p[id]
        return [id, specOf(id).normalize(raw && typeof raw === 'object' ? raw : {})]
      }),
    ) as EngineSettings),
  }
}

/**
 * Short, stable id of what the chosen engine hears: what `audio_results.voice` records, so old audio is recognised
 * as stale. The other engine's block is left out: it is kept for switching back, and editing it changes no sound.
 */
export function profileKey(profile: VoiceProfile): string {
  const clean = normalizeProfile(profile)
  const { engine, speed, pause, emotions } = clean
  const voice = specOf(engine).audible(clean[engine])
  const text = JSON.stringify({ engine, speed, pause, emotions, voice })
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/**
 * Why this profile can't voice anything yet, in words for the person fixing it; null when it can. One rule,
 * read by the editor (Save stays off), the API (refuses to store it) and the TTS stage (stops before panel 1).
 * `language` is the language of the line to voice.
 */
export function profileProblem(profile: VoiceProfile, language: LanguageSpec): string | null {
  const engine = specOf(profile.engine)
  if (!engine.languages.includes(language.code)) return `${engine.name} can't speak ${language.name}. Choose a voice engine that can.`
  return engine.problem(profile[profile.engine])
}

/** What the voice card says about a profile: the voice's name, then its kind or model. */
export function voiceSummary(profile: VoiceProfile): { name: string; detail: string } {
  return specOf(profile.engine).summary(profile[profile.engine])
}

/** Whether each emotion's lean reaches this profile's voice (the editor shows the column only then). */
export function voiceLeans(profile: VoiceProfile): boolean {
  return specOf(profile.engine).leans(profile[profile.engine])
}

/** The engine's own words for this voice in `audio_results.voice`. */
export function voiceDetail(profile: VoiceProfile): string {
  return specOf(profile.engine).label(profile[profile.engine])
}
