/**
 * Chunking is deliberately absent: it is a one-off pre-stage run before this
 * loop, not part of it. See main/features/chunking/chunk.ts.
 */
// `castEnroll` is gone entirely, not disabled: the registry now grows through
// the face groups castId writes, resolved in the chapter workspace.
// `music` is still disabled — it belongs after tts, since a cue is placed in
// absolute chapter seconds that only exist once the panels have been voiced.
// Put the name back in this list and re-enable its handler in run.ts.
// `castResolve` names the face groups castId left unresolved, from the prose, so
// a new character enrols without a human pressing Auto-resolve. It needs
// narration's text, but it is LAST rather than straight after narration: its
// only reader is the next chapter's castId, so a failed resolver call must not
// hold back this chapter's tts and video.
// castResolve is not a stage of its own: it runs as a side step at the end of
// narration (pipeline/run.ts), because all it needs is the narration and all it
// feeds is the NEXT chapter's castId — tts and video have nothing to do with it.
// `clean` (text removal, features/cleaning) sits right before video: it only cleans panels that became
// clips, which is known once narration ran, and video is its one reader. It is an OPTIONAL stage.
export const STAGE_ORDER = ['castId', 'vision', 'narration', 'tts', 'clean', 'video'] as const

export type Stage = (typeof STAGE_ORDER)[number]

/**
 * Stages a series can switch off. An off stage is not run, gets no `jobs` row, is skipped when
 * working out where a run resumes, and is absent from every status the renderer is sent, which
 * is the renderer's whole rule for showing it: an optional stage is in play iff it has a status.
 */
/**
 * The stages that call a chat model (castResolve and the story summaries run inside narration). The rest are local
 * work, so a harness answering a run's model calls is free to stop once the run is past the last of these
 * (mcp/tools/queue.ts).
 */
export const MODEL_STAGES: ReadonlySet<Stage> = new Set<Stage>(['vision', 'narration'])

export const OPTIONAL_STAGES: ReadonlySet<string> = new Set<Stage>(['clean'])

/** `clean` runs only while the series removes text (series.remove_text, the Settings toggle). */
export function stageEnabled(stage: string, series: { removeText?: string | null } | undefined): boolean {
  return stage !== 'clean' || (series?.removeText ?? 'off') !== 'off'
}

/**
 * Stages a run stops after, so a person checks the work before anything paid
 * builds on it. Chunk is one by construction (it is its own run); castId is
 * one because vision and narration are told these names, and a wrong face is
 * cheapest to fix before they are. The next run resumes from the stage after.
 */
export const REVIEW_AFTER: ReadonlySet<Stage> = new Set<Stage>(['castId'])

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
  /** Something a person should hear about now (a toast), not just a progress tick. */
  onNotice?: (notices: StageNotice[]) => void
}

export interface StageNotice {
  title: string
  description?: string
}

export type StageHandler = (ctx: StageRunContext) => Promise<void>
