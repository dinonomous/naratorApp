/**
 * Every tuning number for a range's cold-open intro (plan 22), in one reviewed file like music.config.ts.
 * Import-free: introScript.ts and its check read it under plain node.
 *
 * The shape follows a reference recap channel's cold open the user picked (docs/plans/desktop/22-range-intro.md):
 * one scene from inside the video told as story for ~50 s, then a line naming the question and rewinding into
 * chapter one. One panel per line, so a line's word cap is also the longest a panel stays on screen (~9 s).
 */
export const INTRO = {
  /** Most words in one spoken line, per part. Story-length, not trailer-length: the reference intro reads as narration. */
  // `total` is the whole script's budget told to the model, about `maxSeconds` at Kokoro's 164 wpm less the pauses.
  maxWords: { hook: 26, ask: 18, pivot: 24, recap: 22, total: 140 },
  /** Lines per part. The rewind line is required: without it the intro stops instead of handing into the story. */
  beats: { hook: { min: 3, max: 9 }, ask: { min: 0, max: 1 }, pivot: { min: 1, max: 1 }, recap: { min: 0, max: 4 } },
  /** Cap on the whole intro's estimated spoken length (the reference channel's cold open runs ~50 s). */
  maxSeconds: 55,
  /** Silence between lines: each clip opens on it (renderPanelClip's `pause`), so lines never run together. */
  beatPadSeconds: 0.25,
  /** Chapters before the range whose story summaries feed a "previously" recap. */
  recapChapters: 8,
  /**
   * The most characters of each panel field in pickScene's prompt. It reads every panel of every chapter (no
   * sampling), so this keeps a 6-chapter range around 30k tokens. The writer reads its scene uncapped.
   */
  pickPanelChars: 360,
  /** How long a chosen scene may be, in panels. */
  scenePanels: { min: 4, max: 16 },
  /** Panels on either side of the scene the writer also sees, for its lead-in and reactions. */
  sceneContextPanels: 3,
  /** Panels per earlier chapter the writer sees for the recap (evenly spread). */
  recapPanelsPerChapter: 20,
  /** Rewrites after `check` finds a broken rule (introGraph.ts). Each is one more call. */
  reviseRounds: 1,
  /** The most of a creator's direction that reaches the model. */
  maxDirection: 500,
} as const
