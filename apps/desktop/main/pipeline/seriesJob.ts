import { TRPCError } from '@trpc/server'
import log from '~/core/logger'
import { requireSignedIn } from '~/features/account/session'
import { requireModelsReady } from '~/features/models/store'
import { withAgentScope, currentAgent } from '~/shared/llm/agentQueue'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as jobsRepo from '~/shared/db/repository/jobs'
import * as seriesRepo from '~/shared/db/repository/series'
import * as repo from '~/shared/db/repository/seriesJobs'
import type { SeriesJob } from '~/shared/db/schema'
import { cancelRun, findActiveRunForChapter, listActiveRuns, onPipelineEvent, startChapterRun, startChunkRun } from './jobRunner'
import {
  awaitingReview,
  castReviewOf,
  complete,
  nextStep,
  reviewStageOf,
  selectedChapters,
  targetOf,
  withReviewDefaults,
  type ChapterFacts,
  type JobIntent,
  type RangeFacts,
  type Step,
  type StageStatus,
} from './seriesJobPlan'
import * as chapterRangesRepo from '~/shared/db/repository/chapterRanges'
import { chapterRangesRouter } from './routers/chapterRanges'
import { cancelRangeRender } from './rangeRender'
import { isCancelled } from '~/shared/cancel'
import { chapterClipPlan } from '~/features/video/chapterPlan'
import { chapterFlags, faceFlags, kindUnsureFlag, reviewCount } from './jobReport'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import { classifyChapter } from '~/features/chapterKind/check'
import { backfillChapterTitles } from '~/features/library/routers/chapters'
import { chapterKindSuspect, medianPanels } from '~/features/chapterKind/rule'
import { startFallbackMonitor } from './fallbackMonitor'
import { CHAPTER_STAGES, STAGE_ORDER, stageEnabled, type Stage } from './types'

/**
 * The series job driver (plan 37 J1). The row holds intent only; every decision is `nextStep` over facts read from
 * chapters, `jobs` and the in-memory runs. It moves on pipeline events and once at startup, and starts work only
 * through jobRunner, so a chapter never gets two runs (startRun refuses a second).
 */

const intentOf = (job: SeriesJob): JobIntent => ({
  fromChapter: job.fromChapter,
  toChapter: job.toChapter,
  skipChapters: JSON.parse(job.skipChapters) as number[],
  target: targetOf(JSON.parse(job.policy)),
})

/** R1: the job's range, from the ids it keeps in its policy. A range deleted since counts as none. */
function rangeFactsOf(job: SeriesJob): RangeFacts {
  const policy = JSON.parse(job.policy) as { rangeId?: number; rangePrepared?: boolean }
  const range = policy.rangeId === undefined ? undefined : chapterRangesRepo.getChapterRange(policy.rangeId)
  return range ? { rangeId: range.id, prepared: policy.rangePrepared === true, status: range.status } : { rangeId: null, prepared: false }
}

const patchPolicy = (jobId: number, slug: string, patch: Record<string, unknown>) => {
  const now = repo.getOpenSeriesJob(slug)
  if (now?.id === jobId) repo.updateSeriesJob(jobId, { policy: JSON.stringify({ ...JSON.parse(now.policy), ...patch }) })
}

function gatherFacts(seriesSlug: string): ChapterFacts[] {
  const series = seriesRepo.getSeries(seriesSlug)
  const rows = chaptersRepo.listChaptersBySeries(seriesSlug)
  const median = medianPanels(rows.map((c) => c.panelCount))
  const latest = jobsRepo.listLatestJobsForEntities(
    'chapter',
    rows.map((c) => String(c.id)),
    [...CHAPTER_STAGES],
  )
  return rows.map((c) => {
    const mine = new Map(latest.filter((j) => j.entityId === String(c.id)).map((j) => [j.type, j]))
    // A stage the app's own restart cut off (jobs.reclaimOrphanedRunningJobs) was not a failure: it just needs a run.
    const interrupted = (type: string) => mine.get(type as never)?.error?.startsWith('Interrupted')
    const stages: Partial<Record<Stage, StageStatus>> = {}
    for (const stage of STAGE_ORDER) {
      if (!stageEnabled(stage, series)) continue
      stages[stage] = interrupted(stage) ? 'pending' : (mine.get(stage)?.status ?? 'pending')
    }
    // A failed chunk only matters while the chapter has no panels (hand-drawn boxes also make panels).
    const failedStage = CHAPTER_STAGES.find(
      (s) => mine.get(s)?.status === 'failed' && !interrupted(s) && (s !== 'chunk' || c.panelCount === 0),
    )
    // K2: asked once, after chunk and before castId, and never about a chapter a person decided or one already under way.
    const needsKindCheck =
      c.panelCount > 0 &&
      c.kindSource === 'auto' &&
      c.kindCheckedAt === null &&
      (stages.castId ?? 'pending') === 'pending' &&
      chapterKindSuspect({ title: c.title, panelCount: c.panelCount, seriesMedianPanels: median }).length > 0
    return {
      number: c.chapterNumber,
      registered: true,
      panelCount: c.panelCount,
      kind: c.kind,
      needsKindCheck,
      kindUnsure: c.kindUnsure,
      stages,
      activeRun: findActiveRunForChapter(seriesSlug, c.chapterNumber) !== undefined,
      lastRunFailed: failedStage ? `${failedStage} failed: ${mine.get(failedStage)?.error ?? 'unknown error'}` : undefined,
    }
  })
}

/** Runs `fn` as the harness that started the job, so the run's model calls go to its queue (same as mcp/tools/actions.ts asAgent). */
const inScope = <T>(job: SeriesJob, fn: () => T): T => (job.startedBy ? withAgentScope({ harness: job.startedBy }, fn) : fn())

const setState = (job: SeriesJob, state: SeriesJob['state'], pausedReason: string | null = null) => {
  log.info(`[series job ${job.id}] ${job.seriesSlug} ${state}${pausedReason ? `: ${pausedReason}` : ''}`)
  repo.updateSeriesJob(job.id, { state, pausedReason })
}

/** The last thing started per series, so a run that ends without moving its chapter on fails the job instead of looping. */
const lastStart = new Map<string, { kind: 'chunk' | 'run'; chapter: number }>()

/** Starts a chunk or pipeline run for the job. Pauses (never fails) the job when the app is not ready to. */
function start(job: SeriesJob, kind: 'chunk' | 'run', chapter: number): void {
  try {
    requireSignedIn()
  } catch {
    return setState(job, 'paused', 'sign-in needed')
  }
  try {
    requireModelsReady()
    lastStart.set(job.seriesSlug, { kind, chapter })
    // C4: under a gate the run goes past review checkpoints; castId stops only when the face check left a face unsure.
    const gate = castReviewOf(JSON.parse(job.policy)) === 'gate'
    const chapterId = chaptersRepo.getChapterByNumber(job.seriesSlug, chapter)?.id
    const passReview =
      gate && chapterId !== undefined
        ? (stage: Stage) => stage !== 'castId' || panelFacesRepo.countCheckVerdicts(chapterId).unsure === 0
        : undefined
    inScope(job, () =>
      kind === 'chunk' ? startChunkRun(job.seriesSlug, chapter) : startChapterRun(job.seriesSlug, chapter, { passReview }),
    )
  } catch (err) {
    setState(job, 'paused', err instanceof Error ? err.message : String(err))
  }
}

/** The chapterKind checks in flight, one per series; the controller is how cancelling the job stops its request. */
const classifying = new Map<string, AbortController>()

/** K2: asks the model about a chapter inside the job's agent scope, then moves the job on. Fails by pausing, never by looping. */
function classify(job: SeriesJob, chapter: number): void {
  if (classifying.has(job.seriesSlug)) return
  const controller = new AbortController()
  classifying.set(job.seriesSlug, controller)
  void inScope(job, () => classifyChapter(job.seriesSlug, chapter, controller.signal))
    .then(
      () => undefined,
      (err) => {
        if (controller.signal.aborted) return
        log.error(`[series job ${job.id}] chapter ${chapter} kind check failed:`, err)
        const now = repo.getOpenSeriesJob(job.seriesSlug)
        if (now?.state === 'running')
          setState(now, 'paused', `chapter ${chapter} kind check failed: ${err instanceof Error ? err.message : String(err)}`)
      },
    )
    .finally(() => {
      classifying.delete(job.seriesSlug)
      if (!controller.signal.aborted) advance(job.seriesSlug)
    })
}

/** The ranges being made or rendered, one per series: the guard that keeps a second event from starting a second render. */
const ranging = new Set<string>()

/**
 * R1: makes the job's range once (every main chapter in it), writes its intro and outro (and the thumbnail when
 * policy.thumbnail is true: it bills OpenRouter), then renders it. Goes through the range router, so it is the same
 * code as the buttons. A range that already exists is used as the person left it; only what is missing is made.
 */
function buildRange(job: SeriesJob, phase: 'create' | 'prepare' | 'render'): void {
  const slug = job.seriesSlug
  if (ranging.has(slug)) return
  ranging.add(slug)
  const policy = JSON.parse(job.policy) as { thumbnail?: boolean }
  void inScope(job, async () => {
    const api = chapterRangesRouter.createCaller({})
    let id = rangeFactsOf(job).rangeId
    if (phase === 'create' || id === null) {
      const chapterIds = selectedChapters(intentOf(job), gatherFacts(slug)).map((n) => chaptersRepo.getChapterByNumber(slug, n)!.id)
      id = (await api.create({ seriesSlug: slug, chapterIds })).id
      patchPolicy(job.id, slug, { rangeId: id })
    }
    if (phase !== 'render') {
      const range = chapterRangesRepo.getChapterRange(id)!
      // A range that cannot carry an intro or outro (too few hook lines) still renders without it, as renderRange does.
      const optional = async (what: string, fn: () => Promise<unknown>) => {
        try {
          await fn()
        } catch (err) {
          if (!(err instanceof TRPCError && err.code === 'BAD_REQUEST')) throw err
          log.warn(`[series job ${job.id}] range ${id}: no ${what}: ${err.message}`)
        }
      }
      if (range.introScript === null) await optional('intro', () => api.generateIntro({ id: id! }))
      if (range.outroText === null && seriesRepo.getSeries(slug)?.endCreditsAssetId)
        await optional('outro', () => api.generateOutro({ id: id! }))
      if (policy.thumbnail === true && !range.thumbnailAssetId) await api.generateThumbnail({ id })
      patchPolicy(job.id, slug, { rangePrepared: true })
    }
    await api.render(id)
  })
    .catch((err) => {
      const now = repo.getOpenSeriesJob(slug)
      // A Stop on the range (or the job's own cancel, which already left `running`) must not start the render again.
      if (isCancelled(err)) return now?.state === 'running' ? setState(now, 'paused', 'range render stopped') : undefined
      log.error(`[series job ${job.id}] range failed:`, err)
      if (now?.state === 'running') setState(now, 'failed', `range: ${err instanceof Error ? err.message : String(err)}`)
    })
    .finally(() => {
      ranging.delete(slug)
      advance(slug)
    })
}

function advance(seriesSlug: string, finished?: number): void {
  const job = repo.getOpenSeriesJob(seriesSlug)
  if (!job || job.state !== 'running') return
  const facts = gatherFacts(seriesSlug)
  const step = nextStep(intentOf(job), facts, rangeFactsOf(job))
  switch (step.kind) {
    case 'wait':
      return
    case 'done':
      return setState(job, 'done')
    case 'failed':
      return setState(job, 'failed', step.reason)
    case 'review': {
      const gate = castReviewOf(JSON.parse(job.policy)) === 'gate'
      const reviewStage = (() => {
        const chapter = facts.find((c) => c.number === step.chapter)
        return chapter ? reviewStageOf(chapter) : null
      })()
      // Under a gate a review checkpoint passes automatically unless castId has an unsure face.
      if (reviewStage === 'vision' && gate) return start(job, 'run', step.chapter)
      const unsure = reviewStage === 'castId' && gate ? countUnsure(job.seriesSlug, step.chapter) : 0
      if (reviewStage === 'castId' && gate && !unsure) return start(job, 'run', step.chapter)
      const reason =
        reviewStage === 'castId'
          ? unsure
            ? `castId review: ${unsure} unsure faces`
            : 'castId review'
          : reviewStage === 'vision'
            ? 'vision review'
            : 'review'
      return setState(job, 'paused', reason)
    }
    case 'classify':
      return classify(job, step.chapter)
    case 'range':
      return buildRange(job, step.phase)
    default: {
      const prev = lastStart.get(seriesSlug)
      if (finished === step.chapter && prev?.kind === step.kind && prev.chapter === step.chapter)
        return setState(job, 'failed', `chapter ${step.chapter}: the ${step.kind} finished but the chapter is not further along`)
      start(job, step.kind, step.chapter)
    }
  }
}

const countUnsure = (seriesSlug: string, chapter: number) => {
  const id = chaptersRepo.getChapterByNumber(seriesSlug, chapter)?.id
  return id === undefined ? 0 : panelFacesRepo.countCheckVerdicts(id).unsure
}

const inJob = (job: SeriesJob, chapter: number) => selectedChapters(intentOf(job), gatherFacts(job.seriesSlug)).includes(chapter)

let listening = false

/** Startup: follow pipeline events, and resume every job left `running`. Call after the account session is restored. */
export function resumeSeriesJobs(): void {
  if (!listening) {
    listening = true
    startFallbackMonitor()
    onPipelineEvent((e) => {
      if (e.type !== 'stage-done' && e.type !== 'run-complete' && e.type !== 'run-failed' && e.type !== 'run-cancelled') return
      try {
        const job = repo.getOpenSeriesJob(e.seriesSlug)
        if (!job || job.state !== 'running') return
        if (e.type === 'run-failed' || e.type === 'run-cancelled') {
          // Not the job's chapter (a run the person started by hand elsewhere): its failure is not ours.
          if (!inJob(job, e.chapterNumber)) return
          return e.type === 'run-failed'
            ? setState(job, 'failed', `chapter ${e.chapterNumber}: ${e.error ?? e.message}`)
            : setState(job, 'paused', `chapter ${e.chapterNumber} run cancelled`)
        }
        // A run-complete with a `stage` stopped at a checkpoint, which is the review rule's business, not a finished step.
        advance(e.seriesSlug, e.type === 'run-complete' && !e.stage ? e.chapterNumber : undefined)
      } catch (err) {
        log.error('[series job] event handling failed:', err)
      }
    })
  }
  for (const job of repo.listRunningSeriesJobs()) {
    try {
      advance(job.seriesSlug)
    } catch (err) {
      log.error(`[series job ${job.id}] resume failed:`, err)
    }
  }
}

export interface StartSeriesJobOptions {
  from: number
  to?: number | null
  skip?: number[]
  policy?: Record<string, unknown>
  /** Default: the agent whose scope this is called in (J2's MCP tool), else the app. */
  startedBy?: string
}

export async function startSeriesJob(seriesSlug: string, opts: StartSeriesJobOptions) {
  const series = seriesRepo.getSeries(seriesSlug)
  if (!series) throw new TRPCError({ code: 'NOT_FOUND', message: `No such series: ${seriesSlug}` })
  if (opts.to != null && opts.to < opts.from) throw new TRPCError({ code: 'BAD_REQUEST', message: 'to must not be below from' })
  // K2's title rule needs titles; chapters registered before K1 have none. One source read, best effort.
  if (series.sourceId && chaptersRepo.listChaptersBySeries(seriesSlug).some((c) => c.title === null))
    await backfillChapterTitles(seriesSlug).then(
      ({ updated }) => log.info(`[series job] ${seriesSlug}: stored ${updated} chapter titles`),
      (err) => log.warn(`[series job] ${seriesSlug}: chapter titles not read, the filler check goes by panel count only:`, err),
    )
  if (repo.getOpenSeriesJob(seriesSlug))
    throw new TRPCError({ code: 'CONFLICT', message: `${seriesSlug} already has a series job in progress` })
  repo.insertSeriesJob({
    seriesSlug,
    fromChapter: opts.from,
    toChapter: opts.to ?? null,
    skipChapters: JSON.stringify(opts.skip ?? []),
    policy: JSON.stringify(withReviewDefaults(opts.policy)),
    startedBy: opts.startedBy ?? currentAgent()?.harness ?? null,
    state: 'running',
  })
  lastStart.delete(seriesSlug)
  advance(seriesSlug)
  return getSeriesJobView(seriesSlug)
}

export function pauseSeriesJob(seriesSlug: string) {
  const job = repo.getOpenSeriesJob(seriesSlug)
  if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: `${seriesSlug} has no series job in progress` })
  // Runs already going finish their chapter; only the starting of new work stops.
  if (job.state === 'running') setState(job, 'paused', 'paused by you')
  return getSeriesJobView(seriesSlug)
}

/** Continues a paused job. Also retries a failed one, and is how a castId review is cleared: it runs that chapter's next stages. */
export function resumeSeriesJob(seriesSlug: string) {
  const job = repo.getOpenSeriesJob(seriesSlug) ?? repo.getLatestSeriesJob(seriesSlug)
  if (!job || (job.state !== 'paused' && job.state !== 'failed'))
    throw new TRPCError({ code: 'NOT_FOUND', message: `${seriesSlug} has no paused or failed series job` })
  if (job.state === 'failed' && repo.getOpenSeriesJob(seriesSlug))
    throw new TRPCError({ code: 'CONFLICT', message: `${seriesSlug} already has a newer series job` })
  setState(job, 'running')
  lastStart.delete(seriesSlug)
  const facts = gatherFacts(seriesSlug)
  const step = nextStep(intentOf(job), facts, rangeFactsOf(job))
  const f =
    (step.kind === 'review' || step.kind === 'failed') && step.chapter !== undefined
      ? facts.find((c) => c.number === step.chapter)
      : undefined
  // The person reviewed it or chose to retry it: run that chapter instead of stopping on the same verdict again.
  if (f && !f.activeRun) start({ ...job, state: 'running' }, f.panelCount === 0 ? 'chunk' : 'run', f.number)
  else advance(seriesSlug)
  return getSeriesJobView(seriesSlug)
}

export function cancelSeriesJob(seriesSlug: string) {
  const job = repo.getOpenSeriesJob(seriesSlug)
  if (!job) throw new TRPCError({ code: 'NOT_FOUND', message: `${seriesSlug} has no series job in progress` })
  // State first, so the cancelled runs' events find no running job.
  setState(job, 'failed', 'cancelled by you')
  classifying.get(seriesSlug)?.abort()
  const rangeId = rangeFactsOf(job).rangeId
  if (rangeId !== null) cancelRangeRender(rangeId)
  for (const run of listActiveRuns()) if (run.seriesSlug === seriesSlug && inJob(job, run.chapterNumber)) cancelRun(run.runId)
  return getSeriesJobView(seriesSlug)
}

/** The step a running job is on, without the view's per-chapter report (the MCP wait loop reads this every few seconds). */
export function currentJobStep(seriesSlug: string): Step | undefined {
  const job = repo.getOpenSeriesJob(seriesSlug)
  return job ? nextStep(intentOf(job), gatherFacts(seriesSlug), rangeFactsOf(job)) : undefined
}

export type ChapterJobStatus = 'not pulled' | 'complete' | 'running' | 'failed' | 'review' | 'pending'

export function getSeriesJobView(seriesSlug: string) {
  const job = repo.getLatestSeriesJob(seriesSlug)
  if (!job) return null
  const intent = intentOf(job)
  const facts = gatherFacts(seriesSlug)
  const byNumber = new Map(facts.map((c) => [c.number, c]))
  const policy = JSON.parse(job.policy) as Record<string, unknown>
  const gate = castReviewOf(policy) === 'gate'
  const chapters = selectedChapters(intent, facts).map((number) => {
    const c = byNumber.get(number)
    const status: ChapterJobStatus = !c
      ? 'not pulled'
      : c.activeRun
        ? 'running'
        : complete(c)
          ? 'complete'
          : c.lastRunFailed
            ? 'failed'
            : c.panelCount > 0 && awaitingReview(c)
              ? 'review'
              : 'pending'
    const flags = [
      ...(c?.kindUnsure ? [kindUnsureFlag(c.kindUnsure)] : []),
      ...(policy.faceCheck === true && c?.stages.castId === 'done' ? faceFlagsFor(seriesSlug, number, gate) : []),
      ...(policy.frameCheck === true && c?.stages.castId === 'done' ? frameFlagsFor(seriesSlug, number) : []),
      ...(status === 'complete' ? flagsFor(seriesSlug, number) : []),
    ]
    return { number, status, error: c?.lastRunFailed ?? null, flags }
  })
  // Reviews are derived, not stored: a `stop` job stops once per chapter. A gate's stops are the unsure-face flags above.
  const reviews = gate
    ? 0
    : reviewCount(
        selectedChapters(intent, facts).flatMap((n) => {
          const c = byNumber.get(n)
          return c && c.panelCount > 0
            ? [{ inReview: awaitingReview(c), pastReview: c.stages.castId === 'done' && (c.stages.vision ?? 'pending') !== 'pending' }]
            : []
        }),
      )
  const step: Step = job.state === 'running' || job.state === 'paused' ? nextStep(intent, facts, rangeFactsOf(job)) : { kind: 'done' }
  return {
    id: job.id,
    seriesSlug,
    state: job.state,
    pausedReason: job.pausedReason,
    startedBy: job.startedBy,
    from: job.fromChapter,
    to: job.toChapter,
    skip: intent.skipChapters,
    /** K1: side stories in the job's span, left out of `chapters`. */
    sideStories: facts
      .filter((c) => c.kind === 'filler' && c.number >= intent.fromChapter && (intent.toChapter === null || c.number <= intent.toChapter))
      .map((c) => c.number),
    policy,
    chapters,
    interventions: chapters.reduce((n, c) => n + c.flags.length, 0) + reviews,
    step,
  }
}

function faceFlagsFor(seriesSlug: string, chapterNumber: number, gate: boolean): string[] {
  const id = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)?.id
  return id === undefined ? [] : faceFlags(panelFacesRepo.countCheckVerdicts(id), gate)
}

/** B2: panels whose frame check answered `none` (no candidate fits): a person picks their frame. */
function frameFlagsFor(seriesSlug: string, chapterNumber: number): string[] {
  const id = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)?.id
  if (id === undefined) return []
  const none = panelsRepo
    .listPanelsByChapter(id)
    .filter((p) => p.frameCheck && (JSON.parse(p.frameCheck) as { choice?: string }).choice === 'none')
    .map((p) => p.panelIndex)
  return none.length ? [`no frame fits panel${none.length > 1 ? 's' : ''} ${none.join(', ')}: pick one by hand`] : []
}

/** J5: model-free flags on a finished chapter, derived on read from stored rows (a few statements per chapter). */
function flagsFor(seriesSlug: string, chapterNumber: number): string[] {
  const chapter = chaptersRepo.getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) return []
  const { plan, narration } = chapterClipPlan(chapter.id)
  return chapterFlags({
    hasVideo: chapter.videoAssetId !== null,
    clips: plan.clips.map((c) => ({ panelIndex: c.panelIndex, hasAudio: !c.estimated, text: narration.get(c.panelId)?.text ?? '' })),
  })
}
