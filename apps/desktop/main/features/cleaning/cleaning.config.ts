/**
 * Every number text removal tunes by. Same split as music/music.config.ts. Bump `version` whenever
 * a number or the algorithm changes: it is in the cache key, so old cleaned crops are simply never
 * asked for again.
 */
export const CLEANING = {
  version: 7,

  /** The OCR detector's per-pixel text probability at or above which a pixel is text. */
  detectorThreshold: 0.3,

  /**
   * Text that no bubble or free-text box covers (a sound effect the facebubble model did not box,
   * in any script) is removed only when the detector is sure of it: the region's mean probability
   * is at least `unboxedScore` and both its sides are at least `unboxedMinSide` of the panel width.
   * That is what keeps hatching and screentone, which the detector half-fires on, in the picture.
   */
  unboxedScore: 0.6,
  unboxedMinSide: 0.015,

  /**
   * Confidence alone is not enough for unboxed text: the detector scores fingers, cloth folds and
   * debris 0.7-0.95. Measured on 244 cleaned panels (2026-10-15), unboxed hits made ~157 false
   * regions against ~134 real. So an unboxed WORD (hits within `groupGap` of the width of each
   * other) is kept only when the Korean recognizer reads any character in it at `readConfidence`
   * (art reads as nothing: 1 of 59 false hits passed), or when it is big and near-certain, the
   * bold outlined SFX no recognizer reads: mean score >= `rescueScore` and longest side >=
   * `rescueSide` of the width (rescued 13/17 such SFX, let back 9/63 false ones). Together: ~37
   * false regions, ~92% of the real ones kept.
   */
  groupGap: 0.03,
  readConfidence: 0.2,
  rescueScore: 0.95,
  rescueSide: 0.08,

  /**
   * Leftover strokes: a sound effect's tail, dot or circle is often a weaker detector piece that
   * fails the rules above on its own and was left behind for the inpainter to smear. A piece of at
   * least `joinMinPixels` within `joinNear` of the width of kept text joins it.
   */
  joinNear: 0.025,
  joinMinPixels: 6,

  /**
   * The detector marks the body of each line, not the letters' full edges or glow, so every region
   * is grown before inpainting or the edges stay behind as ghosts. Radius = the larger of `growFrac`
   * of the panel width and `growBySize` of the region's short side, so bubble lettering gets a
   * small margin and a big sound effect a proportionally big one.
   * Measured on real panels at 800px: 12px leaves ghost letters in every bubble; 24px clears them
   * and keeps a caption box's border; a flat 64px tints large white bubbles and eats those borders.
   */
  growFrac: 0.03,
  growBySize: 0.6,
  /** ...but never past this share of the width: a large false hit grown by 0.6 of its side became a blob the size of a character. */
  growCap: 0.05,

  /** A text region covering this share of a face's centre is a false positive, and the centre (inset by `faceCoreInset` per side) is never painted. */
  faceCoreInset: 0.22,
  faceOverlapFraction: 0.35,

  /** Pixels of surrounding picture each masked region is shown to LaMa with (ml/lamaInpaint.ts). */
  lamaContext: 96,
}
