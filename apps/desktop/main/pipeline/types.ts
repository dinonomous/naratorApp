/**
 * Chunking is deliberately absent: it is a one-off pre-stage run before this
 * loop, not part of it. See main/features/chunking/chunk.ts.
 */
// `castEnroll` is gone entirely, not disabled: the registry now grows through
// the face groups castId writes, resolved in the chapter workspace.
// `music` is still disabled — it belongs after tts, since a cue is placed in
// absolute chapter seconds that only exist once the panels have been voiced.
// Put the name back in this list and re-enable its handler in run.ts.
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
 * The stages that call a chat model (the story summaries run inside narration). The rest are local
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
 * cheapest to fix before they are; vision is one so its reading of the panels
 * can be checked before narration builds the script on it. The next run
 * resumes from the stage after.
 */
export const REVIEW_AFTER: ReadonlySet<Stage> = new Set<Stage>(['castId', 'vision'])

/**
 * The checkpoint a chapter is waiting at from its stage-status rows, or null. Only a done review stage whose
 * next stage is still pending counts; a failed/cancelled/running next stage is not a review wait.
 */
export function reviewStopAfter(stages: readonly { stage: string; status: string }[], activeRun: boolean): Stage | null {
  if (activeRun) return null
  const status = new Map(stages.map((s) => [s.stage, s.status]))
  const nextIdx = STAGE_ORDER.findIndex((stage) => status.has(stage) && status.get(stage) !== 'done')
  if (nextIdx <= 0) return null
  const previous = STAGE_ORDER[nextIdx - 1]
  const next = STAGE_ORDER[nextIdx]
  return REVIEW_AFTER.has(previous) && status.get(previous) === 'done' && status.get(next) === 'pending' ? previous : null
}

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
