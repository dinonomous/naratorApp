/**
 * Chunking is deliberately absent: it is a one-off pre-stage run before this
 * loop, not part of it. See main/features/chunking/chunk.ts.
 */
// castEnroll sits AFTER narration: it names faces using the prose that was
// just written, so it cannot run before it exists.
// DISABLED: castEnroll (auto cast enrolment) and music are switched off while
// chapters are being released. Both features are intact — put the stage names
// back in this list and re-enable their handlers in run.ts to turn them on.
// (music belongs after tts: a cue is placed in absolute chapter seconds, which
// only exist once the panels have been voiced.)
// `castEnroll` is deliberately NOT here — it runs as the tail of `narration`,
// see narrationThenEnroll in ./run.ts for why. `music` is still disabled.
export const STAGE_ORDER = ['castId', 'vision', 'narration', 'tts', 'video'] as const

export type Stage = (typeof STAGE_ORDER)[number]

/**
 * What the chapter's stage timeline SHOWS, which is not what `runChapterPipeline`
 * runs. `chunk` is a job like any other (it writes a `jobs` row, it can fail,
 * the Activity feed lists it) but it must never be part of a resumed run: a
 * re-chunk deletes every panel and with it the boxes the user corrected by
 * hand. So it is displayed and triggered on its own, and STAGE_ORDER — the
 * execution list — stays untouched.
 */
export const CHAPTER_STAGES = ['chunk', ...STAGE_ORDER] as const

export type ChapterStage = (typeof CHAPTER_STAGES)[number]

export interface StageRunContext {
  chapterId: number
  seriesSlug: string
  chapterNumber: number
  signal: AbortSignal
  onProgress?: (current: number, total: number, message?: string) => void
}

export type StageHandler = (ctx: StageRunContext) => Promise<void>
