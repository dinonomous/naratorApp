import { PACING, type EmotionPacing } from './pacing.config'

/**
 * Backend pacing: TTS speed, voice tension and pre-roll pause from emotion +
 * intensity. Video clip length follows the WAV; slower speed + pre-roll pause
 * give beats room. Only hype/humor stay brisk — high-intensity emotional lines
 * slow down.
 *
 * All tuning values live in pacing.config.ts. Nothing here is a magic number.
 */

export interface ChunkPacing {
  voiceSpeed: number
  voiceTension: number
  voicePause: number
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n))
}

/**
 * The user's side of pacing: overall coefficients and per-emotion rows (features/tts/voiceProfile.ts
 * holds the full profile; this is the part pacing reads, structurally, so narration needn't import tts).
 * Omitted = the reviewed defaults in pacing.config.ts, unscaled.
 */
export interface PacingProfile {
  speed: number
  pause: number
  emotions: Record<string, EmotionPacing>
}

const DEFAULT_PACING_PROFILE: PacingProfile = { speed: 1, pause: 1, emotions: PACING.emotion }

export function applyChunkPacing(
  emotion: string,
  intensity: number,
  narration = '',
  profile: PacingProfile = DEFAULT_PACING_PROFILE,
): ChunkPacing {
  const em = (emotion || 'neutral').toLowerCase()
  const t = clamp(Number(intensity), 0, 1)
  const trimmed = (narration || '').trim()

  if (!trimmed) {
    const { holdBase, holdSlope, holdMin, holdMax, speed, tension } = PACING.skip
    const hold = round2(clamp(holdBase + t * holdSlope, holdMin, holdMax))
    return { voiceSpeed: speed, voiceTension: tension, voicePause: hold }
  }

  const words = trimmed.split(/\s+/).length
  const tuning = profile.emotions[em] ?? profile.emotions.neutral ?? PACING.emotion.neutral

  // Positive slope speeds up and clamps at a ceiling; negative slows down and
  // clamps at a floor. One expression covers both.
  const raw = tuning.speed.base + t * tuning.speed.slope
  let speed = tuning.speed.slope >= 0 ? Math.min(tuning.speed.limit, raw) : Math.max(tuning.speed.limit, raw)

  const curve = PACING.tensionCurve
  const tension = clamp(curve.base + t * curve.slope + tuning.tension, curve.floor, curve.ceil)

  let pause = tuning.pause && t >= tuning.pause.from ? round2(tuning.pause.base + t * tuning.pause.slope) : 0

  const short = PACING.shortLine
  if (words <= short.maxWords && short.emotions.includes(em) && t >= short.fromIntensity) {
    speed = Math.max(short.speedFloor, speed - short.speedDrop)
    pause = Math.max(pause, round2(short.pause.base + t * short.pause.slope))
  }

  const long = PACING.longLine
  if (words >= long.minWords) speed = Math.max(long.speedFloor, speed - long.speedDrop)

  return {
    voiceSpeed: round2(speed * profile.speed),
    voiceTension: round2(tension),
    // The cap scales with the coefficient: it bounds the pacing rules, not the user's own choice.
    voicePause: round2(Math.min(pause, PACING.pauseCap) * profile.pause),
  }
}
