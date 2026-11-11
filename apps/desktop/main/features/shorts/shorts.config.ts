/** Every tuning number for Shorts mode (plan 32), in one reviewed file. Import-free: script.ts and its check read it under plain node. */
export const SHORTS = {
  /**
   * Words in the SENTENCES (the cta adds ~8). Since sentence breaks were trimmed to ~0.3 s (kokoro.worker
   * CHUNK_GAP_SAMPLES; they had been ~0.85-0.9 s), one-pass voice runs ~4 words/s: short #3, 161 words with the cta,
   * voiced in 39.8 s. 160-195 words is then ~45-55 s with pauses and the tail; a slower text at 3.5 words/s still
   * lands under a minute. A problem when outside, never a silent trim.
   */
  words: { min: 160, max: 195 },
  /**
   * Voicing rate (words a second) for length estimates; the rules text quotes it. Measured 4.05 after the
   * sentence-break fix (short #3); 3.8 keeps estimates slightly long.
   */
  wordsPerSecond: 3.8,
  /** The writer (S7): scope picks at most this many chapters; a script with problems is revised this many times. */
  writer: { maxChapters: 8, reviseRounds: 1, sceneWords: 14, narrationWords: 20, maxFlashes: 6, maxDirection: 600, maxPauses: 3 },
  /** Longest held silence before a sentence (s). */
  pauseMaxSeconds: 1.5,
  voice: {
    /**
     * Times the profile's neutral speed (0.96 by default, so 1.075 effective). A long-video narrator at 0.96 voiced
     * 164 words + cta in 68.7 s; the approved prototype ran ~1.08 raw and took 54.3 s, under the minute a short needs.
     */
    speed: 1.12,
  },
  timeline: {
    /** The last shot holds this long past the end of the voice. */
    tailSeconds: 0.6,
    /** One beat (s) when the track has no steady tempo: the drop lands this long before its sentence's first word. */
    defaultBeatSeconds: 0.55,
    /** A cut moves to the nearest beat only if it is this close (s). */
    snapWindowSeconds: 0.12,
    /** No snap may leave a shot shorter than this (s). */
    minShotSeconds: 0.2,
  },
  /**
   * The music under the voice. The duck is a compressor keyed by the narration: ratio 4 and threshold 0.05 (the
   * v5 reel the user approved: the bed audibly yields on every word and comes back in the gaps), a quick attack so
   * a word's first syllable is not buried, a release long enough not to pump between words. They live here and not
   * in audioMix because they are Shorts' taste; the long video passes its own (or none) to the same function.
   */
  mix: {
    duck: { threshold: 0.05, ratio: 4, attackMs: 20, releaseMs: 350 },
    /** The bed steps up this much (dB) at the drop: v5's 0.12 -> 0.16. */
    dropBoostDb: 2.5,
  },
  /**
   * Burned-in captions (S6), drawn on the 1080x1920 frame. The safe area is the platforms' UI: nothing in the bottom
   * 20 % (caption, buttons) or the right 15 % (like/share column), so the box is centred and capped at
   * 2 * (frame * (1 - safeRight) - frame / 2) wide, and shrunk to fit. The halo is a dark outline (alpha far over 1
   * saturates a blur of the text's own shape; see renderTextPng), thick enough to read on white panel art.
   */
  captions: {
    maxWords: 3,
    maxChars: 14,
    /** A silence longer than this between two words shows no caption (s); a shorter one holds the last word. */
    gapSeconds: 0.6,
    white: '#FFFFFF',
    yellow: '#FFD60A',
    red: '#FF3B30',
    centreY: 1190,
    fontPx: 84,
    outline: { pad: 24, blur: 5, alpha: 16 },
    safeBottom: 0.2,
    safeRight: 0.15,
    /** Bump when the look changes without a number above changing (it is part of render_key). */
    version: 1,
  },
  /** The call to action when the writer gives none (or names the series, which a short never does). */
  defaultCta: "Full recap's on my channel. Link in description.",
}
