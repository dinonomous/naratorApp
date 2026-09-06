/**
 * Every number the music feature tunes by; the algorithms hold none of their
 * own. Same split as narration/pacing.config.ts: calibration arrived at by
 * listening, changed in one reviewed file rather than buried in a branch.
 */

export const MUSIC = {
  /** Shorter runs are absorbed into a neighbour. ~6-10 panels: a mood, not a sting. */
  minCueSeconds: 25,

  /** At each cue's own edges. A bed that cuts dead is worse than no bed. */
  fadeSeconds: 1.5,

  /**
   * Where a bed sits, in LUFS — the whole point of measuring. Every track is
   * scaled to hit this from its OWN loudness: the first real track measured
   * -7.5 LUFS and needs gain 0.075, where a quiet piece might need 0.6.
   * (-16 LUFS is the assumed narration level; measure a render before trusting it.)
   */
  targetLufs: -30,

  gain: {
    min: 0.02,
    max: 1,
    /** Only when a track has no analysis yet. */
    fallback: 0.18,
  },

  /**
   * The measurements collapsed into one 0-1 "energy", to compare against
   * narration's own intensity. Calibration, not science. Each `from`/`to` maps
   * that range onto 0-1 and clamps outside it; the weights sum to 1.
   */
  energy: {
    /** Louder masters are usually busier ones. */
    loudnessLufs: { from: -30, to: -8, weight: 0.45 },
    /** Crest (peak - RMS) INVERTED: a small crest is dense and compressed. */
    crestDb: { from: 18, to: 6, weight: 0.35 },
    /** Broadband/percussive scores high, a held pad low. */
    entropy: { from: 0.5, to: 0.98, weight: 0.2 },
  },

  /** Silence quieter than this, lasting at least this long, is a lead-in or a tail. */
  silence: { noiseDb: -50, minSeconds: 0.2 },

  /** Never loop a shorter region — it reads as a stutter, not a bed. */
  loop: { minRegionSeconds: 8 },
} as const

/** Bump when the measurements change meaning; older rows re-measure on next use. */
export const MUSIC_ANALYZER_VERSION = 1
