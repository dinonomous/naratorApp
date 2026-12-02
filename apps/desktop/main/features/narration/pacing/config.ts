/**
 * Every tuning knob the pacing math reads. This is the file to edit when a
 * chapter sounds wrong — pacing.ts holds the algorithm and no numbers of its
 * own, so nothing here needs you to understand that code first.
 *
 * These are calibration values for a real voice, arrived at by listening. They
 * are not settings a user should see and not config.ts material: changing one
 * changes how every chapter sounds, so they belong in the repo under review.
 *
 * Shared shape:
 *   speed   `{ base, slope, limit }` -> base + slope * intensity, then clamped
 *           TOWARD limit. A positive slope speeds up and `limit` is the ceiling;
 *           a negative slope slows down and `limit` is the floor.
 *   tension delta applied to the baseline curve, then clamped to [floor, ceil].
 *   pause   `null` = this emotion never gets a pre-roll pause. Otherwise pause
 *           applies only from `from` upward: base + slope * intensity.
 */

/**
 * The canonical emotion set — the single source of truth. The tag schema builds
 * its zod enum from this (prompts/narration.ts), so the model can only ever
 * answer with a value that has a pacing entry below. Adding one here without a
 * `PACING.emotion` entry is a compile error, not a silent fallback to neutral.
 */
export const EMOTIONS = ['tension', 'sadness', 'hype', 'humor', 'warmth', 'neutral'] as const

export type PacingEmotion = (typeof EMOTIONS)[number]

export interface EmotionPacing {
  speed: { base: number; slope: number; limit: number }
  /** Added to the baseline tension curve. Negative softens the voice. */
  tension: number
  pause: { from: number; base: number; slope: number } | null
}

export const PACING = {
  /** Baseline voice tension before any per-emotion delta: 0.28 + 0.5 * intensity. */
  tensionCurve: { base: 0.28, slope: 0.5, floor: 0.2, ceil: 1.0 },

  emotion: {
    hype: {
      speed: { base: 1.02, slope: 0.08, limit: 1.1 },
      tension: 0.1,
      pause: null,
    },
    humor: {
      speed: { base: 0.98, slope: 0.05, limit: 1.04 },
      tension: 0,
      pause: null,
    },
    sadness: {
      speed: { base: 0.94, slope: -0.1, limit: 0.84 },
      tension: 0.08,
      pause: { from: 0.45, base: 0.13, slope: 0.29 },
    },
    tension: {
      speed: { base: 0.96, slope: -0.04, limit: 0.9 },
      tension: 0.12,
      pause: { from: 0.72, base: 0.08, slope: 0.18 },
    },
    // The inverse of tension: slower and SOFTER, not tighter. The negative
    // delta matters — voice tension selects the harder-edged voice in the
    // Kokoro blend. Lowest pause threshold of any emotion, because a charged
    // look or a blush is short and needs the room or the viewer misses it.
    warmth: {
      speed: { base: 0.93, slope: -0.06, limit: 0.86 },
      tension: -0.12,
      pause: { from: 0.4, base: 0.12, slope: 0.24 },
    },
    neutral: {
      speed: { base: 0.96, slope: -0.05, limit: 0.9 },
      tension: 0,
      pause: { from: 0.78, base: 0.1, slope: 0.16 },
    },
  } satisfies Record<PacingEmotion, EmotionPacing>,

  /**
   * Weighty short lines — land, don't race. Thresholds raised and coefficients
   * cut ~35% on 2026-08-08 (user: "pause is a bit too much"), so this now only
   * fires on genuinely high-intensity beats.
   *
   * `humor` is in the list for comic timing, not weight: a Riot punchline is a
   * short high-intensity humor line and the beat of silence before it IS the
   * joke. Without a pre-roll the punch runs out of the setup's tail.
   */
  shortLine: {
    maxWords: 8,
    fromIntensity: 0.55,
    emotions: ['sadness', 'neutral', 'tension', 'warmth', 'humor'] as string[],
    speedDrop: 0.04,
    speedFloor: 0.82,
    pause: { base: 0.1, slope: 0.13 },
  },

  /** Longer lines need air to parse. */
  longLine: { minWords: 28, speedDrop: 0.05, speedFloor: 0.86 },

  /** Hard ceiling on any pre-roll pause, whatever the rules above produce. */
  pauseCap: 0.55,

  /**
   * Most a panel's voice speed may differ from the panel before it, as a fraction (0.05 = 5%). Emotion still moves
   * the speed, but over a few panels: a jump straight from 1.08 to 0.82 (24%) sounded like the voice breaking.
   */
  maxSpeedStep: 0.05,

  /**
   * A panel with no narration. These no longer reach video (see video.ts's
   * collectValidPanels), so this is effectively informational.
   */
  skip: { holdBase: 1.2, holdSlope: 0.5, holdMin: 1.2, holdMax: 2.0, speed: 1.0, tension: 0.35 },
}
