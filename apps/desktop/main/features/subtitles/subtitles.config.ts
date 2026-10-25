/** Tuning for the subtitle aligner (plan 25), measured by `pnpm eval:align-timing`. Same role as pacing.config.ts. */
export const SUBTITLES = {
  /**
   * Seconds taken off every aligned word START. Signed median start error (aligner - Kokoro's own phoneme durations,
   * int8, 84 panels / 1324 words, 24 kHz -> TS resampler) was +25 ms, so the median start lands on zero. Ends are not
   * shifted: they run 25 ms EARLY, the other way (and cues take their end from the next cue's start anyway).
   */
  startOffsetSec: 0.025,
  /** Audio shorter than this has no frames worth aligning (the empty-text clip is 1 sample). */
  minAudioSec: 0.1,
} as const

/** Tuning for cue building (cues.ts). Same role as pacing.config.ts: numbers arrived at by looking at real cues. */
export const CUES = {
  /** A split point just before a clause word (and/but/…) counts this many characters closer to the middle. */
  clauseBonusChars: 8,
  /** Line-wrap cost of breaking after an article/preposition or between two names; large = only when nothing else fits. */
  badBreakCost: 1_000_000,
  /** Line-wrap reward for breaking at sentence/clause punctuation or before a clause word (the cost unit is chars squared). */
  goodBreakBonus: 200,
} as const
