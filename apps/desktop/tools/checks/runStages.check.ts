// D-4: the orchestration loop with stub stages: resume, review stop, failure, cancel. These decide what is re-run
// (and re-billed) after a restart, so they are pinned against the real jobs table rather than eyeballed.
import assert from 'node:assert/strict'
import { openMemoryDb } from './memoryDb'
import * as jobsRepo from '../../main/shared/db/repository/jobs'
import { runStages, type StageDeps, type StageEventPhase } from '../../main/pipeline/runStages'
import { STAGE_ORDER, type Stage, type StageHandler } from '../../main/pipeline/types'
import { CancelledError } from '../../main/shared/cancel'

// The loop logs each stage (and a failure's stack) via console; the expected failure below would read as a broken check.
const realError = console.error
console.info = () => {}
console.error = () => {}
const { sqlite } = openMemoryDb()
sqlite.exec(`
  INSERT INTO series (slug,title) VALUES ('s','S');
  INSERT INTO chapters (id,series_slug,chapter_number) VALUES (1,'s',1),(2,'s',2),(3,'s',3),(4,'s',4);
`)

/** `cleanOn` is the series' text-removal toggle: off (the default here) makes the optional `clean` stage not exist. */
function harness(overrides: Partial<Record<Stage, StageHandler>> = {}, cleanOn = false) {
  const calls: Stage[] = []
  const tracked: string[] = []
  const scopes: string[] = []
  const handlers = Object.fromEntries(
    STAGE_ORDER.map((stage) => [
      stage,
      overrides[stage] ??
        (async () => {
          calls.push(stage)
        }),
    ]),
  ) as Record<Stage, StageHandler>
  // An override still records that it ran.
  for (const stage of Object.keys(overrides) as Stage[]) {
    const inner = overrides[stage]!
    handlers[stage] = async (ctx) => {
      calls.push(stage)
      return inner(ctx)
    }
  }
  const deps: StageDeps = {
    handlers,
    enabled: (stage) => stage !== 'clean' || cleanOn,
    track: (name) => tracked.push(name),
    withScope: (scope, fn) => {
      scopes.push(`${scope.seriesSlug}#${scope.chapterNumber}:${scope.stage}`)
      return fn()
    },
  }
  return { deps, calls, tracked, scopes }
}

/** Forgets a chapter's jobs so the next run starts fresh. */
async function resetChapter(chapterId: number) {
  sqlite.exec(`DELETE FROM jobs WHERE entity_id = '${chapterId}'`)
}

const latest = (chapterId: number, stage: Stage) => jobsRepo.listLatestJobsForEntity('chapter', String(chapterId), [stage])[0]

async function main() {
  // ── fresh chapter: runs to the review checkpoint (castId) and stops there ──
  let h = harness()
  const events: string[] = []
  let r = await runStages(h.deps, 's', 1, { onStageEvent: (stage, phase: StageEventPhase) => events.push(`${stage}:${phase}`) })
  assert.deepEqual(h.calls, ['castId'])
  assert.equal(r.status, 'done')
  assert.equal(r.pausedAfter, 'castId', 'a person reviews faces before anything paid builds on them')
  assert.deepEqual(events, ['castId:start', 'castId:done'])
  assert.equal(latest(1, 'castId').status, 'done')
  assert.deepEqual(h.scopes, ['s#1:castId'], 'model calls are booked to the chapter and stage')
  assert.deepEqual(h.tracked, ['stage_completed'])

  // ── C4: a series job's gate passes review checkpoints: the run goes on to the end, with no pause ──
  h = harness()
  r = await runStages(h.deps, 's', 3, { passReview: (stage) => stage === 'castId' || stage === 'vision' })
  assert.deepEqual(h.calls, ['castId', 'vision', 'narration', 'tts', 'video'])
  assert.equal(r.pausedAfter, undefined)
  // ── ...and a gate that does not pass (an unsure face) stops exactly like a hand run ──
  await resetChapter(3)
  h = harness()
  r = await runStages(h.deps, 's', 3, { passReview: () => false })
  assert.deepEqual(h.calls, ['castId'])
  assert.equal(r.pausedAfter, 'castId')
  await resetChapter(3)

  // ── the next run resumes AFTER the castId checkpoint and stops at vision ──
  h = harness()
  r = await runStages(h.deps, 's', 1)
  assert.deepEqual(h.calls, ['vision'])
  assert.equal(r.status, 'done')
  assert.equal(r.pausedAfter, 'vision', 'a person reviews vision before narration builds on it')
  // ── ...then resumes after vision to the end ──
  h = harness()
  r = await runStages(h.deps, 's', 1)
  assert.deepEqual(h.calls, ['narration', 'tts', 'video'])
  assert.equal(r.status, 'done')
  assert.equal(r.pausedAfter, undefined)

  // ── everything done: a plain re-run starts over from the first stage ──
  h = harness()
  await runStages(h.deps, 's', 1)
  assert.equal(h.calls[0], 'castId')

  // ── an optional stage that is OFF has no job, and a finished chapter must not read as "resume at clean" ──
  assert.equal(latest(1, 'clean'), undefined, 'a switched-off stage writes no job row')

  // ── switched ON for that finished chapter: it is the one stage missing, so the run resumes there ──
  h = harness({}, true)
  r = await runStages(h.deps, 's', 1)
  assert.deepEqual(h.calls, ['clean', 'video'])
  assert.equal(latest(1, 'clean').status, 'done')

  // ── and switched OFF again: its old job row is ignored, everything else is done, so a re-run starts over ──
  h = harness()
  await runStages(h.deps, 's', 1)
  assert.equal(h.calls[0], 'castId')
  assert.ok(!h.calls.includes('clean'))
  h = harness()
  await runStages(h.deps, 's', 1)

  // ── an explicit fromStage wins over what the jobs table says ──
  h = harness()
  r = await runStages(h.deps, 's', 1, { fromStage: 'tts' })
  assert.deepEqual(h.calls, ['tts', 'video'])

  // ── failure: the stage's job is failed with the message, later stages never run, resume lands ON the failed stage ──
  await runStages(harness().deps, 's', 2) // castId, paused
  h = harness()
  r = await runStages(h.deps, 's', 2) // vision, paused
  assert.deepEqual(h.calls, ['vision'])
  assert.equal(r.pausedAfter, 'vision')
  h = harness({
    tts: async () => {
      throw new Error('boom: provider down')
    },
  })
  const failEvents: string[] = []
  r = await runStages(h.deps, 's', 2, {
    onStageEvent: (stage, phase, error) => failEvents.push(`${stage}:${phase}${error ? `:${error}` : ''}`),
  })
  assert.equal(r.status, 'failed')
  assert.equal(r.failedStage, 'tts')
  assert.equal(r.error, 'boom: provider down')
  assert.deepEqual(h.calls, ['narration', 'tts'], 'nothing after the failed stage runs')
  assert.deepEqual(r.ranStages, ['narration'])
  assert.equal(latest(2, 'tts').status, 'failed')
  assert.equal(latest(2, 'tts').error, 'boom: provider down')
  assert.ok(failEvents.includes('tts:failed:boom: provider down'))
  assert.ok(h.tracked.includes('stage_failed'))
  h = harness()
  await runStages(h.deps, 's', 2)
  assert.deepEqual(h.calls, ['tts', 'video'], 'resume re-runs the failed stage, not the finished ones')

  // ── Stop mid-stage: cancelled job, no later stage ──
  const stop = new AbortController()
  h = harness({
    vision: async () => {
      stop.abort(new CancelledError())
      stop.signal.throwIfAborted()
    },
  })
  r = await runStages(h.deps, 's', 3, { fromStage: 'vision', signal: stop.signal })
  assert.equal(r.status, 'cancelled')
  assert.deepEqual(h.calls, ['vision'])
  assert.equal(latest(3, 'vision').status, 'cancelled')
  assert.equal(h.tracked.includes('stage_failed'), false, 'a Stop is not a failure')

  // ── Stop while a stage happens to finish: the stage is still booked as cancelled, and the run stops ──
  const late = new AbortController()
  h = harness({
    vision: async () => {
      late.abort(new CancelledError())
    },
  })
  r = await runStages(h.deps, 's', 4, { fromStage: 'vision', signal: late.signal })
  assert.equal(r.status, 'cancelled')
  assert.deepEqual(h.calls, ['vision'])
  assert.equal(latest(4, 'vision').status, 'cancelled')

  // ── already stopped before it starts: no job row is even created ──
  const before = jobsRepo.listRecentJobs(1000).length
  const done = new AbortController()
  done.abort(new CancelledError())
  h = harness()
  r = await runStages(h.deps, 's', 4, { signal: done.signal })
  assert.equal(r.status, 'cancelled')
  assert.equal(h.calls.length, 0)
  assert.equal(jobsRepo.listRecentJobs(1000).length, before)

  // ── unknown chapter ──
  await assert.rejects(runStages(harness().deps, 's', 99), /No such chapter/)

  console.log('runStages.check.ts: all assertions passed')
}
main().catch((e) => {
  realError(e)
  process.exit(1)
})
