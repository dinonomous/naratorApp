import { CHAPTER_STAGES, MODEL_STAGES, type ChapterStage } from '../pipeline/types'

/**
 * Whether a model request can still come for a caller that takes only some kinds (`labels`) of one chapter's
 * requests. queue.ts feeds it the live queue and runs; pure, so tools/checks/agentQueue.check.ts pins it.
 *
 * A worker that takes only vision must hear "done" once its chapter is past vision, not wait out every chain
 * reply while narration runs (and never be handed a narrate request: the chain filters by the same labels).
 */

/** The pipeline stage whose run asks for each kind. castResolve and the memory summary ride on narration. */
const LABEL_STAGE: Partial<Record<string, ChapterStage>> = {
  // Plan 37 X0: the checks. The auto frame is final once castId's bubbles exist; chapterKind is asked by the series
  // job between chunk and castId.
  panelCheck: 'chunk',
  faceCheck: 'castId',
  frameCheck: 'castId',
  chapterKind: 'chunk',
  vision: 'vision',
  narrate: 'narration',
  tag: 'narration',
  castResolve: 'narration',
  summary: 'narration',
}

// The checks' stages (chunk, castId) come before vision and narration, so no check changes this: a caller that takes
// every kind is done once the run is past narration, as before.
const LAST_MODEL_STAGE = Math.max(...[...MODEL_STAGES].map((stage) => CHAPTER_STAGES.indexOf(stage)))

export interface WorkAheadInput {
  waiting: { label: string; scope: { seriesSlug?: string; chapterNumber?: number } }[]
  /** Runs an agent started, and the chapter an agent's running series job is on (no `lastStage`: it may still ask anything). */
  runs: { seriesSlug: string; chapterNumber: number; lastStage?: string }[]
  runningTasks: number
  chapter?: { seriesSlug: string; chapterNumber: number }
  labels?: string[]
}

export function workAhead({ waiting, runs, runningTasks, chapter, labels }: WorkAheadInput): boolean {
  const mine = (r: { seriesSlug?: string; chapterNumber?: number }) =>
    !chapter || (r.seriesSlug === chapter.seriesSlug && r.chapterNumber === chapter.chapterNumber)
  const wanted = (label: string) => !labels?.length || labels.includes(label)
  if (waiting.some((r) => wanted(r.label) && mine(r.scope))) return true
  if (!chapter && runningTasks > 0) return true
  // The last stage that can still ask for one of these kinds. A kind not listed above (intro, thumbnail…) may come
  // from any model stage, as before.
  const stages = (labels ?? []).map((label) => LABEL_STAGE[label])
  const last =
    stages.length && !stages.includes(undefined)
      ? Math.max(...stages.map((stage) => CHAPTER_STAGES.indexOf(stage as ChapterStage)))
      : LAST_MODEL_STAGE
  return runs.some((run) => mine(run) && (!run.lastStage || CHAPTER_STAGES.indexOf(run.lastStage as ChapterStage) <= last))
}
