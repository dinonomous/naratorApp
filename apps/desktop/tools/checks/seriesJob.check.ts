// Plan 37 J1: the series job decides what a person would otherwise click, chapter by chapter, and a wrong step
// either re-bills a chapter (two runs), skips the castId review, or loops forever. nextStep is pure, so this drives
// it over stub chapter lists; the repository half (one open job per series) runs on the real in-memory DB.
import assert from 'node:assert/strict'
import { openMemoryDb } from './memoryDb'
import * as repo from '../../main/shared/db/repository/seriesJobs'
import {
  castReviewOf,
  nextStep,
  selectedChapters,
  targetOf,
  withReviewDefaults,
  type ChapterFacts,
  type JobIntent,
  type RangeFacts,
  type StageStatus,
} from '../../main/pipeline/seriesJobPlan'
import { STAGE_ORDER, reviewStopAfter, type Stage } from '../../main/pipeline/types'

const job = (over: Partial<JobIntent> = {}): JobIntent => ({ fromChapter: 1, toChapter: 3, skipChapters: [], ...over })

/** upTo = every stage up to and including it is done; the rest pending (clean is off, so absent). */
function ch(number: number, upTo: Stage | 'none' | 'all', over: Partial<ChapterFacts> = {}): ChapterFacts {
  const idx = upTo === 'none' ? -1 : upTo === 'all' ? STAGE_ORDER.length : STAGE_ORDER.indexOf(upTo)
  const stages: Partial<Record<Stage, StageStatus>> = {}
  STAGE_ORDER.forEach((s, i) => {
    if (s !== 'clean') stages[s] = i <= idx ? 'done' : 'pending'
  })
  return { number, registered: true, panelCount: upTo === 'none' ? 0 : 12, stages, activeRun: false, ...over }
}

// missing chapter: the job fails on it, it does not pull
assert.deepEqual(nextStep(job(), [ch(1, 'all'), ch(2, 'all')]), { kind: 'failed', chapter: 3, reason: 'chapter 3 not pulled' })
assert.deepEqual(
  nextStep(job({ toChapter: null, fromChapter: 5 }), []),
  { kind: 'done' },
  'null "to" over nothing registered = nothing to do',
)

// skipped filler: never needs pulling, chunking or running
assert.deepEqual(nextStep(job({ skipChapters: [2] }), [ch(1, 'all'), ch(3, 'none')]), { kind: 'chunk', chapter: 3 })
assert.deepEqual(nextStep(job({ skipChapters: [2, 3] }), [ch(1, 'all')]), { kind: 'done' })

// K1: a side story is skipped as if listed, whether or not it was pulled or run
assert.deepEqual(nextStep(job(), [ch(1, 'all'), ch(2, 'none', { kind: 'filler' }), ch(3, 'none')]), { kind: 'chunk', chapter: 3 })
assert.deepEqual(nextStep(job(), [ch(1, 'all'), ch(2, 'none', { kind: 'filler', registered: false }), ch(3, 'all')]), { kind: 'done' })
assert.deepEqual(selectedChapters(job(), [ch(1, 'all'), ch(2, 'all', { kind: 'filler' }), ch(3, 'all')]), [1, 3])

// K2: a suspect chapter is classified after chunk and before castId/run; never before chunk, once decided, or mid-run
assert.deepEqual(nextStep(job({ toChapter: 1 }), [ch(1, 'none', { needsKindCheck: true, panelCount: 0 })]), { kind: 'chunk', chapter: 1 })
assert.deepEqual(nextStep(job({ toChapter: 1 }), [ch(1, 'none', { needsKindCheck: true, panelCount: 12 })]), {
  kind: 'classify',
  chapter: 1,
})
assert.deepEqual(nextStep(job({ toChapter: 1 }), [ch(1, 'none', { needsKindCheck: false, panelCount: 12 })]), { kind: 'run', chapter: 1 })
assert.deepEqual(nextStep(job({ toChapter: 1 }), [ch(1, 'none', { needsKindCheck: true, activeRun: true })]), {
  kind: 'wait',
  reason: 'chapter 1 is running',
})
// the answer is a filler: the next call skips it and moves on to the next chapter
assert.deepEqual(
  nextStep(job({ toChapter: 2 }), [ch(1, 'none', { kind: 'filler', needsKindCheck: false }), ch(2, 'none', { panelCount: 12 })]),
  { kind: 'run', chapter: 2 },
)

// chunk needed, then run
assert.deepEqual(nextStep(job(), [ch(1, 'none')]), { kind: 'chunk', chapter: 1 })
assert.deepEqual(nextStep(job({ toChapter: 1 }), [ch(1, 'none', { activeRun: true })]), { kind: 'wait', reason: 'chapter 1 is running' })
assert.deepEqual(nextStep(job({ toChapter: 1 }), [ch(1, 'none', { panelCount: 12 })]), { kind: 'run', chapter: 1 })

// review: castId or vision done, nothing after it started -> pause; a cancelled next stage is still just a run
assert.deepEqual(nextStep(job({ toChapter: 1 }), [ch(1, 'castId')]), { kind: 'review', chapter: 1 })
assert.deepEqual(nextStep(job({ toChapter: 1 }), [ch(1, 'vision')]), { kind: 'review', chapter: 1 })
assert.deepEqual(
  nextStep(job({ toChapter: 1 }), [
    ch(1, 'castId', { stages: { castId: 'done', vision: 'cancelled', narration: 'pending', tts: 'pending', video: 'pending' } }),
  ]),
  { kind: 'run', chapter: 1 },
)

// C4: a job defaults to the gate, and the gate switches the face check on unless told otherwise; an old job keeps stopping
assert.deepEqual(withReviewDefaults(), { castReview: 'gate', faceCheck: true })
assert.deepEqual(withReviewDefaults({ castReview: 'stop' }), { castReview: 'stop', faceCheck: false })
assert.deepEqual(withReviewDefaults({ faceCheck: false, modelFallback: 'notify' }), {
  castReview: 'gate',
  faceCheck: false,
  modelFallback: 'notify',
})
assert.equal(castReviewOf({}), 'stop')
assert.equal(castReviewOf(withReviewDefaults()), 'gate')
assert.equal(castReviewOf({ castReview: 'stop' }), 'stop')

// overlap: N+1 starts once N is past vision; narration still serializes in its own queue
assert.deepEqual(nextStep(job(), [ch(1, 'castId', { activeRun: true }), ch(2, 'none', { panelCount: 12 })]), {
  kind: 'wait',
  reason: 'chapter 1 is running',
})
assert.deepEqual(nextStep(job(), [ch(1, 'vision', { activeRun: true }), ch(2, 'none', { panelCount: 12 })]), { kind: 'run', chapter: 2 })
assert.deepEqual(nextStep(job(), [ch(1, 'narration', { activeRun: true }), ch(2, 'none', { panelCount: 12 })]), { kind: 'run', chapter: 2 })
assert.deepEqual(nextStep(job(), [ch(1, 'tts', { activeRun: true }), ch(2, 'castId', { activeRun: true }), ch(3, 'none')]), {
  kind: 'wait',
  reason: 'chapter 2 is running',
})
assert.deepEqual(nextStep(job(), [ch(1, 'video', { activeRun: true }), ch(2, 'narration', { activeRun: true }), ch(3, 'none')]), {
  kind: 'chunk',
  chapter: 3,
})

// A chapters job is not done when its last chapter is still running past vision (e.g. narration or video).
assert.deepEqual(nextStep(job({ toChapter: 1 }), [ch(1, 'vision', { activeRun: true })]), {
  kind: 'wait',
  reason: 'the last chapters are still rendering',
})
assert.deepEqual(nextStep(job({ toChapter: 2 }), [ch(1, 'all'), ch(2, 'narration', { activeRun: true })]), {
  kind: 'wait',
  reason: 'the last chapters are still rendering',
})

// failed run: the job stops on it, even when later chapters could go
const failed = ch(1, 'castId', { lastRunFailed: 'vision failed: 429' })
assert.deepEqual(nextStep(job(), [failed, ch(2, 'none')]), { kind: 'failed', chapter: 1, reason: 'chapter 1: vision failed: 429' })
assert.equal(nextStep(job(), [{ ...failed, activeRun: true }, ch(2, 'none')]).kind, 'wait', 'a retry in flight is not a failure')

// restart mid-job: nothing is remembered, so the same input gives the same step, and an interrupted chapter is simply run again
const mid = [ch(1, 'all'), ch(2, 'narration'), ch(3, 'none')]
assert.deepEqual(nextStep(job(), mid), nextStep(job(), structuredClone(mid)))
assert.deepEqual(nextStep(job(), mid), { kind: 'run', chapter: 2 })

// done, and an optional stage the series left off does not hold a chapter open
assert.deepEqual(nextStep(job(), [ch(1, 'all'), ch(2, 'all'), ch(3, 'all')]), { kind: 'done' })
assert.deepEqual(
  nextStep(job({ fromChapter: 2, toChapter: null }), [ch(1, 'none'), ch(2, 'all'), ch(3, 'all')]),
  { kind: 'done' },
  'a range starts at "from"',
)

// R1: target 'range' ends with one range: made once, prepared, rendered once, and the job is done only after it
const ranged = job({ target: 'range' })
const all = [ch(1, 'all'), ch(2, 'all'), ch(3, 'all')]
const rf = (over: Partial<RangeFacts> = {}): RangeFacts => ({ rangeId: 7, prepared: true, status: 'pending', ...over })
assert.equal(targetOf({}), 'chapters')
assert.equal(targetOf({ target: 'range' }), 'range')
assert.deepEqual(nextStep(job(), all), { kind: 'done' }, 'default target: done at the last chapter')
assert.deepEqual(nextStep(ranged, all), { kind: 'range', phase: 'create' })
assert.deepEqual(nextStep(ranged, all, { rangeId: null, prepared: false }), { kind: 'range', phase: 'create' })
assert.deepEqual(
  nextStep(ranged, all, rf({ prepared: false })),
  { kind: 'range', phase: 'prepare', rangeId: 7 },
  'an existing range is used, not made again',
)
assert.deepEqual(nextStep(ranged, all, rf()), { kind: 'range', phase: 'render', rangeId: 7 })
assert.deepEqual(
  nextStep(ranged, all, rf({ status: 'failed' })),
  { kind: 'range', phase: 'render', rangeId: 7 },
  'a resume retries the render',
)
assert.deepEqual(
  nextStep(ranged, all, rf({ status: 'rendering' })),
  { kind: 'wait', reason: 'the range is rendering' },
  'never rendered twice',
)
assert.deepEqual(nextStep(ranged, all, rf({ status: 'complete' })), { kind: 'done' })
assert.equal(nextStep(ranged, [ch(1, 'all'), ch(2, 'all'), ch(3, 'narration')]).kind, 'run', 'chapters first')
assert.deepEqual(
  nextStep(ranged, [ch(1, 'all'), ch(2, 'all'), ch(3, 'narration', { activeRun: true })]),
  { kind: 'wait', reason: 'the last chapters are still rendering' },
  'a range needs the last video',
)
assert.deepEqual(nextStep(job({ target: 'range', skipChapters: [1, 2, 3] }), all), { kind: 'done' }, 'nothing to range')
assert.deepEqual(nextStep(ranged, [ch(1, 'all'), ch(2, 'all', { kind: 'filler' }), ch(3, 'all')], { rangeId: null, prepared: false }), {
  kind: 'range',
  phase: 'create',
})

// one open job per series, on the real table
const { sqlite } = openMemoryDb()
sqlite.exec(`INSERT INTO series (slug,title) VALUES ('s','S'),('t','T');`)
const first = repo.insertSeriesJob({ seriesSlug: 's', fromChapter: 1, state: 'running' })
assert.throws(() => repo.insertSeriesJob({ seriesSlug: 's', fromChapter: 5 }), /already has a series job/)
assert.ok(repo.insertSeriesJob({ seriesSlug: 't', fromChapter: 1 }), 'another series is independent')
assert.equal(repo.listRunningSeriesJobs().length, 1)
repo.updateSeriesJob(first.id, { state: 'done' })
assert.equal(repo.getOpenSeriesJob('s'), undefined)
assert.equal(repo.getLatestSeriesJob('s')?.state, 'done')
assert.ok(repo.insertSeriesJob({ seriesSlug: 's', fromChapter: 5 }), 'a finished job frees the series')

// review stop vs failure: only a done checkpoint followed by a pending stage is a review wait.
{
  const row = (stage: Stage, status: string) => ({ stage, status })
  assert.equal(reviewStopAfter([row('castId', 'done'), row('vision', 'pending')], false), 'castId')
  assert.equal(reviewStopAfter([row('castId', 'done'), row('vision', 'done'), row('narration', 'pending')], false), 'vision')
  assert.equal(reviewStopAfter([row('castId', 'done'), row('vision', 'failed')], false), null, 'failed vision is not a review')
  assert.equal(
    reviewStopAfter([row('castId', 'done'), row('vision', 'done'), row('narration', 'cancelled')], false),
    null,
    'cancelled narration is not a review',
  )
  assert.equal(reviewStopAfter([row('castId', 'done'), row('vision', 'pending')], true), null, 'an active run is not waiting')
}

console.log('seriesJob.check OK')
