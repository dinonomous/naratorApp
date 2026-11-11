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
   * A bed's level is not here: it is `MIX_LEVELS.below.music` LU under the narration (shared/media/loudness.ts),
   * reached from each track's OWN measured loudness. These clamp the gain that produces.
   */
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

  /** Beats and drops (beats.ts), from the bass alone. Tuned on Montagem Alquimia (shorts prototype v2). */
  beats: {
    /** The bass is decoded at this rate (it has nothing above 150 Hz), low-passed here. */
    sampleRate: 11025,
    lowpassHz: 150,
    /** Envelope hop. Every other time below is in seconds and converted with this. */
    frameSeconds: 0.01,
    tempo: {
      minBpm: 60,
      maxBpm: 200,
      /** Best-lag autocorrelation over zero-lag below this = no steady pulse, bpm null. */
      minPeriodicity: 0.1,
    },
    onset: {
      /** A beat must rise at least `thresholdShare` of the rise at this percentile (the track's strong hits). */
      referencePercentile: 0.01,
      thresholdShare: 0.5,
      /**
       * A beat is the biggest rise within this share of a beat period either side, so a kick's own off-beat
       * ripples don't count twice (Alquimia: 84 % of gaps then land on whole beats, against 3 % at ±2 frames).
       */
      neighbourBeatShare: 0.25,
      /** When there is no tempo to take a share of. */
      neighbourFallbackSeconds: 0.08,
    },
    drop: {
      afterSeconds: 0.5,
      beforeSeconds: 1,
      /** After/before bass ratio. 2 = +6 dB. */
      minRatio: 2,
      /** The section after must reach this share of the track's loudest half-second (not a tick in the intro). */
      minLoudShare: 0.5,
      minGapSeconds: 4,
      /** Enough for the picker to offer every section start: Alquimia has seven drops within 1.5 dB of each other. */
      max: 8,
    },
  },
} as const

/** Bump when the measurements change meaning; older rows re-measure on next use. 2: beats, drops, bpm. */
export const MUSIC_ANALYZER_VERSION = 2
