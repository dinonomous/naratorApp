/**
 * Chunking is deliberately absent: it is a one-off pre-stage run before this
 * loop, not part of it. See main/features/chunking/chunk.ts.
 */
// `castEnroll` is gone entirely, not disabled: the registry now grows through
// the face groups castId writes, resolved in the chapter workspace.
// `music` is still disabled — it belongs after tts, since a cue is placed in
// absolute chapter seconds that only exist once the panels have been voiced.
// Put the name back in this list and re-enable its handler in run.ts.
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
