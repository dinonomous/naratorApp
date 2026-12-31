import { OPTIONAL_STAGES, REVIEW_AFTER, STAGE_ORDER, type Stage } from './types'

/**
 * The series job's brain (plan 37 J1): what to do next, from the job's intent and what the chapter rows say now.
 * Pure and import-free of electron/DB, so tools/checks/seriesJob.check.ts runs it. It stores nothing: the same input
 * gives the same step, which is what makes a restart mid-job safe.
 */

/**
 * C4: what a review checkpoint does inside a job. Under `gate` the run goes past vision and past castId unless a face
 * is still `unsure` after the face check; `stop` always pauses (a chapter run by hand always stops at every checkpoint,
 * whatever a job says).
 */
export const CAST_REVIEWS = ['gate', 'stop'] as const
export type CastReview = (typeof CAST_REVIEWS)[number]
/** A job stored before C4 has no field: it keeps stopping. */
export const castReviewOf = (policy: Record<string, unknown>): CastReview => (policy.castReview === 'gate' ? 'gate' : 'stop')
/** A new job's policy: gate by default, and a gate defaults the face check on (a gate without it would pass unchecked faces). */
export function withReviewDefaults(policy: Record<string, unknown> = {}): Record<string, unknown> {
  const castReview = policy.castReview === 'stop' ? 'stop' : 'gate'
  return { ...policy, castReview, faceCheck: policy.faceCheck ?? castReview === 'gate' }
}

/** R1: what the job ends with. `range` also makes one video of every main chapter in it (intro and outro on). */
export const JOB_TARGETS = ['chapters', 'range'] as const
export type JobTarget = (typeof JOB_TARGETS)[number]
export const targetOf = (policy: Record<string, unknown>): JobTarget => (policy.target === 'range' ? 'range' : 'chapters')

/** R1: the job's range, from policy.rangeId / rangePrepared (the job stores the id so it never makes or renders a second). */
export interface RangeFacts {
  rangeId: number | null
  /** Intro, outro and (policy.thumbnail) thumbnail are written; only the render is left. */
  prepared: boolean
  status?: 'pending' | 'rendering' | 'complete' | 'failed'
}

export type StageStatus = 'pending' | 'running' | 'done' | 'failed' | 'cancelled'

export interface JobIntent {
  fromChapter: number
  /** Null = every registered chapter from `fromChapter` on. */
  toChapter: number | null
  skipChapters: number[]
  /** Absent = 'chapters'. */
  target?: JobTarget
}

export interface ChapterFacts {
  number: number
  /** A chapter row exists. Pulling a missing one is plan stage T1, not the job's. */
  registered: boolean
  panelCount: number
  /** Latest job status of every ENABLED stage of STAGE_ORDER (a stage the series switched off is absent). */
  stages: Partial<Record<Stage, StageStatus>>
  /** A run (chunk or pipeline) is in flight for it. */
  activeRun: boolean
  /** Why its newest run failed, when it did and nothing has re-run since. */
  lastRunFailed?: string
  /** K1: a side story is skipped like a chapter in the skip list. Absent = main. */
  kind?: 'main' | 'filler'
  /** K2: the free rule found a reason to ask a model whether it is a side story, and nobody has decided yet. */
  needsKindCheck?: boolean
  /** K2: the check was unsure and kept it as main: a person may want to look. */
  kindUnsure?: string | null
}

export type Step =
  | { kind: 'chunk'; chapter: number }
  | { kind: 'run'; chapter: number }
  /** K2: ask the `chapterKind` check about this chunked chapter before castId. */
  | { kind: 'classify'; chapter: number }
  /** R1: after the last chapter's video. `create` once, `prepare` (intro/outro/thumbnail), then `render`. */
  | { kind: 'range'; phase: 'create' | 'prepare' | 'render'; rangeId?: number }
  | { kind: 'wait'; reason: string }
  | { kind: 'review'; chapter: number }
  | { kind: 'failed'; chapter?: number; reason: string }
  | { kind: 'done' }

// Absent = pending, except an optional stage the series switched off, which never runs.
const isDone = (f: ChapterFacts, stages: Iterable<Stage>) =>
  [...stages].every((s) => (f.stages[s] ?? (OPTIONAL_STAGES.has(s) ? 'done' : 'pending')) === 'done')

/** Past vision: the next chapter's castId/vision may start, while its narration queues behind this one's. */
export const visionDone = (f: ChapterFacts) => (f.stages.vision ?? 'pending') === 'done'
export const complete = (f: ChapterFacts) => f.panelCount > 0 && isDone(f, STAGE_ORDER)
/** The review checkpoint a chapter is waiting at: a REVIEW_AFTER stage done and the next stage not started. */
export function reviewStageOf(f: ChapterFacts): Stage | null {
  for (let i = 0; i < STAGE_ORDER.length - 1; i++) {
    const stage = STAGE_ORDER[i]
    if (!REVIEW_AFTER.has(stage)) continue
    if ((f.stages[stage] ?? 'pending') === 'done' && (f.stages[STAGE_ORDER[i + 1]] ?? 'pending') === 'pending') return stage
  }
  return null
}
export const awaitingReview = (f: ChapterFacts) => reviewStageOf(f) !== null

/** The chapter numbers the job covers, ascending, fillers removed (the skip list and K1's side stories). */
export function selectedChapters(job: JobIntent, chapters: ChapterFacts[]): number[] {
  const to = job.toChapter ?? Math.max(job.fromChapter - 1, ...chapters.map((c) => c.number))
  const skip = new Set([...job.skipChapters, ...chapters.filter((c) => c.kind === 'filler').map((c) => c.number)])
  const out: number[] = []
  for (let n = job.fromChapter; n <= to; n++) if (!skip.has(n)) out.push(n)
  return out
}

export function nextStep(job: JobIntent, chapters: ChapterFacts[], range?: RangeFacts): Step {
  const byNumber = new Map(chapters.map((c) => [c.number, c]))
  const selected = selectedChapters(job, chapters)
  let overlapped = false
  for (const n of selected) {
    const c = byNumber.get(n) ?? { number: n, registered: false, panelCount: 0, stages: {}, activeRun: false }
    if (!c.registered) return { kind: 'failed', chapter: n, reason: `chapter ${n} not pulled` }
    if (complete(c)) continue
    if (c.activeRun) {
      // The next chapter overlaps once this one is past vision: its castId/vision run beside voice/video, and its narration queues behind this one's.
      if (c.panelCount > 0 && visionDone(c)) {
        overlapped = true
        continue
      }
      return { kind: 'wait', reason: `chapter ${n} is running` }
    }
    if (c.lastRunFailed) return { kind: 'failed', chapter: n, reason: `chapter ${n}: ${c.lastRunFailed}` }
    if (c.panelCount === 0) return { kind: 'chunk', chapter: n }
    if (c.needsKindCheck) return { kind: 'classify', chapter: n }
    if (awaitingReview(c)) return { kind: 'review', chapter: n }
    return { kind: 'run', chapter: n }
  }
  // An overlapped chapter is still running past vision: a chapters job is not done until it finishes either.
  if (overlapped) return { kind: 'wait', reason: 'the last chapters are still rendering' }
  if (job.target !== 'range' || selected.length === 0) return { kind: 'done' }
  // The range concatenates chapter videos: the last chapters' voice and video must have finished.
  if (range?.rangeId == null) return { kind: 'range', phase: 'create' }
  if (!range.prepared) return { kind: 'range', phase: 'prepare', rangeId: range.rangeId }
  if (range.status === 'complete') return { kind: 'done' }
  if (range.status === 'rendering') return { kind: 'wait', reason: 'the range is rendering' }
  return { kind: 'range', phase: 'render', rangeId: range.rangeId }
}
