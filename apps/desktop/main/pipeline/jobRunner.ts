import { isNarrationBusy } from '~/features/narration/editing/activity'
import { randomUUID } from 'crypto'
import { EventEmitter } from 'events'
import { TRPCError } from '@trpc/server'
import { runChapterPipeline, type RunResult, type StageEventCallback } from './run'
import { runChunkStage } from '~/features/chunking/chunk'
import log from '~/core/logger'
import { CancelledError } from '~/shared/cancel'
import { currentAgent } from '~/shared/llm/agentQueue'
import type { ChapterStage, Stage, StageNotice } from './types'
import { getLatestJob } from '~/shared/db/repository/jobs'

export interface PipelineEvent {
  type: 'stage-start' | 'stage-progress' | 'stage-done' | 'stage-failed' | 'run-complete' | 'run-cancelled' | 'run-failed' | 'notice'
  runId: string
  seriesSlug: string
  chapterNumber: number
  stage?: ChapterStage
  message: string
  error?: string
  current?: number
  total?: number
  /** `notice` only: what to tell the person, one toast each. */
  notices?: StageNotice[]
}

export type RunStatusValue = 'running' | 'done' | 'failed' | 'cancelled'

interface ActiveRun {
  controller: AbortController
  seriesSlug: string
  chapterNumber: number
  status: RunStatusValue
  lastStage?: ChapterStage
  error?: string
  // Last progress seen for `lastStage`. This is the ONLY place a run's
  // current/total lives: the `jobs` table records per-stage pending/running/done
  // but never the within-stage counter, so without holding it here a renderer
  // that reconnects mid-run can only show a stalled 0/? bar.
  current?: number
  total?: number
  message?: string
  startedAt: number
  finishedAt?: number
  /** The agent harness that started this run over MCP; its model calls go to that harness. Unset = the app. */
  startedBy?: string
}

export interface RunStatus {
  runId: string
  seriesSlug: string
  chapterNumber: number
  status: RunStatusValue
  lastStage?: ChapterStage
  error?: string
  current?: number
  total?: number
  message?: string
  startedBy?: string
}

const bus = new EventEmitter()
bus.setMaxListeners(50)
const activeRuns = new Map<string, ActiveRun>()

/** Finished runs stay queryable this long so a late `runStatus` still resolves. */
const FINISHED_RETENTION_MS = 10 * 60 * 1000

/**
 * Drops long-finished runs. Called on each start rather than from a timer:
 * entries are tiny, but the map is process-lifetime and would otherwise grow
 * one entry per run forever.
 */
function pruneFinishedRuns(): void {
  const cutoff = Date.now() - FINISHED_RETENTION_MS
  for (const [id, run] of activeRuns) {
    if (run.finishedAt !== undefined && run.finishedAt < cutoff) activeRuns.delete(id)
  }
}

function toRunStatus(runId: string, run: ActiveRun): RunStatus {
  return {
    runId,
    seriesSlug: run.seriesSlug,
    chapterNumber: run.chapterNumber,
    status: run.status,
    lastStage: run.lastStage,
    error: run.error,
    current: run.current,
    total: run.total,
    message: run.message,
    startedBy: run.startedBy,
  }
}

function emit(event: PipelineEvent): void {
  bus.emit('event', event)
}

/** Subscribes to every pipeline event; returns an unsubscribe function. */
export function onPipelineEvent(listener: (event: PipelineEvent) => void): () => void {
  bus.on('event', listener)
  return () => bus.off('event', listener)
}

export interface StartChapterRunOptions {
  fromStage?: Stage
  /** See RunOptions.passReview. */
  passReview?: (stage: Stage) => boolean
}

/**
 * The bookkeeping every background run shares: an entry in `activeRuns`, the
 * event stream, and the terminal status. `exec` is the only part that differs —
 * the whole pipeline for `startChapterRun`, one stage for `startChunkRun`.
 */
function startRun(
  seriesSlug: string,
  chapterNumber: number,
  exec: (signal: AbortSignal, onStageEvent: StageEventCallback) => Promise<RunResult>,
): string {
  if (isNarrationBusy(seriesSlug))
    throw new TRPCError({ code: 'CONFLICT', message: 'Wait for the narration edit or memory rebuild to finish before starting a run.' })
  pruneFinishedRuns()

  // One run per chapter: a second pipeline run pays for every model call twice,
  // and a chunk run deletes the panels a running pipeline is working on.
  const existing = findActiveRunForChapter(seriesSlug, chapterNumber)
  if (existing) {
    throw new TRPCError({
      code: 'CONFLICT',
      message: `${seriesSlug} #${chapterNumber} already has a run in progress (${existing.lastStage ?? 'starting'})`,
    })
  }

  const runId = randomUUID()
  const controller = new AbortController()
  const run: ActiveRun = {
    controller,
    seriesSlug,
    chapterNumber,
    status: 'running',
    startedAt: Date.now(),
    startedBy: currentAgent()?.harness,
  }
  activeRuns.set(runId, run)
  const at = { runId, seriesSlug, chapterNumber }
  log.info(`[run ${runId.slice(0, 8)}] ${seriesSlug} #${chapterNumber} started${run.startedBy ? ` by ${run.startedBy}` : ''}`)

  exec(controller.signal, (stage, phase, error, progress, notices) => {
    // A notice is news, not run state: it must not move lastStage or the counter.
    if (phase === 'notice') {
      emit({ type: 'notice', ...at, stage, message: notices?.[0]?.title ?? '', notices })
      return
    }
    run.lastStage = stage
    if (phase !== 'progress') {
      log.info(`[run ${runId.slice(0, 8)}] ${seriesSlug} #${chapterNumber} ${stage} ${phase}${error ? `: ${error}` : ''}`)
    }
    if (phase === 'start') {
      // New stage, new counter — carrying the previous stage's numbers over
      // would render a full bar the instant the next stage begins.
      run.current = 0
      run.total = undefined
      run.message = `${stage} started`
      emit({ type: 'stage-start', ...at, stage, message: `${stage} started` })
    } else if (phase === 'progress') {
      run.current = progress?.current
      run.total = progress?.total
      run.message = progress?.message || `${stage} in progress`
      emit({
        type: 'stage-progress',
        ...at,
        stage,
        message: progress?.message || `${stage} in progress`,
        current: progress?.current,
        total: progress?.total,
      })
    } else if (phase === 'done') {
      run.current = undefined
      run.total = undefined
      run.message = `${stage} done`
      emit({ type: 'stage-done', ...at, stage, message: `${stage} done` })
    } else {
      emit({ type: 'stage-failed', ...at, stage, message: `${stage} failed`, error })
    }
  })
    .then((result: RunResult) => {
      run.status = result.status
      run.error = result.error
      log.info(
        `[run ${runId.slice(0, 8)}] ${seriesSlug} #${chapterNumber} ${result.status.toUpperCase()} ` +
          `${Math.round((Date.now() - run.startedAt) / 100) / 10}s ran=[${result.ranStages.join(',')}]` +
          `${result.pausedAfter ? ` paused-after=${result.pausedAfter}` : ''}${result.failedStage ? ` failed-at=${result.failedStage}` : ''}`,
      )
      run.finishedAt = Date.now()
      run.current = undefined
      run.total = undefined
      if (result.status === 'done') {
        // `stage` on a run-complete names the checkpoint it stopped at, if any.
        emit({
          type: 'run-complete',
          ...at,
          stage: result.pausedAfter,
          message: result.pausedAfter ? `Paused after ${result.pausedAfter} for review` : 'Pipeline complete',
        })
      } else if (result.status === 'cancelled') {
        emit({ type: 'run-cancelled', ...at, message: 'Pipeline cancelled' })
      } else {
        emit({
          type: 'run-failed',
          ...at,
          message: `Pipeline failed at ${result.failedStage}`,
          error: result.error,
        })
      }
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err)
      log.error(`[run ${runId.slice(0, 8)}] ${seriesSlug} #${chapterNumber} crashed outside a stage:`, err)
      run.status = 'failed'
      run.error = message
      run.finishedAt = Date.now()
      run.current = undefined
      run.total = undefined
      emit({
        type: 'run-failed',
        ...at,
        message: 'Pipeline failed unexpectedly',
        error: message,
      })
    })
    .finally(() => startQueuedCastId(seriesSlug, chapterNumber, run.status === 'done'))

  return runId
}

/** Starts a chapter pipeline run in the background and returns its runId immediately. */
export function startChapterRun(seriesSlug: string, chapterNumber: number, options: StartChapterRunOptions = {}): string {
  return startRun(seriesSlug, chapterNumber, (signal, onStageEvent) =>
    runChapterPipeline(seriesSlug, chapterNumber, { fromStage: options.fromStage, passReview: options.passReview, signal, onStageEvent }),
  )
}

/** Chapters whose boxes changed while a run was going: each gets a castId run once that run ends. */
const castIdAfterRun = new Set<string>()

/**
 * Boxes moved or added in the chunk canvas: a castId run frames and detects just those panels (castId skips every
 * panel it already detected), in the background, with the stage's usual progress. Only for a chapter castId already
 * finished: before that, the chapter's own run does it. Busy chapter: queued for when its run ends, since that run
 * read the panels before the save. Returns the run the caller should follow, `queued` when it is the busy one.
 */
export function startCastIdRefresh(
  seriesSlug: string,
  chapterNumber: number,
  chapterId: number,
): { runId: string | null; queued: boolean } {
  if (getLatestJob('chapter', String(chapterId), 'castId')?.status !== 'done') return { runId: null, queued: false }
  const active = findActiveRunForChapter(seriesSlug, chapterNumber)
  if (active) {
    castIdAfterRun.add(`${seriesSlug}#${chapterNumber}`)
    return { runId: active.runId, queued: true }
  }
  return { runId: startChapterRun(seriesSlug, chapterNumber, { fromStage: 'castId' }), queued: false }
}

/**
 * The queued castId run, once the chapter's run has ended. Not after a Stop or a failure: starting work right after
 * the person stopped it would surprise them, and the panels stay marked undetected for the next castId run.
 */
function startQueuedCastId(seriesSlug: string, chapterNumber: number, ok: boolean): void {
  if (!castIdAfterRun.delete(`${seriesSlug}#${chapterNumber}`) || !ok) return
  try {
    startChapterRun(seriesSlug, chapterNumber, { fromStage: 'castId' })
  } catch (err) {
    log.warn(`[castId] ${seriesSlug} #${chapterNumber}: queued run for changed boxes did not start:`, err)
  }
}

/**
 * Chunking as a background run, so it reports progress and can be cancelled
 * like every other stage instead of blocking one tRPC call for minutes.
 *
 * It is NOT `runChapterPipeline({ fromStage: 'chunk' })` — chunk deliberately
 * isn't in STAGE_ORDER (see types.ts), and it writes its own `jobs` row, so the
 * only thing it needs from here is the event stream.
 */
export function startChunkRun(seriesSlug: string, chapterNumber: number): string {
  return startRun(seriesSlug, chapterNumber, async (signal, onStageEvent) => {
    onStageEvent('chunk', 'start')
    try {
      await runChunkStage(seriesSlug, chapterNumber, {
        signal,
        onProgress: (current, total, message) => onStageEvent('chunk', 'progress', undefined, { current, total, message }),
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (signal.aborted) return { status: 'cancelled', ranStages: [] }
      log.error(`[chunk] ${seriesSlug} #${chapterNumber} FAILED:`, err)
      onStageEvent('chunk', 'failed', message)
      return { status: 'failed', ranStages: [], error: message }
    }
    onStageEvent('chunk', 'done')
    return { status: 'done', ranStages: [] }
  })
}

/** Aborts an in-flight run. Returns false if the run is unknown or already finished. */
export function cancelRun(runId: string): boolean {
  const run = activeRuns.get(runId)
  if (!run || run.status !== 'running') return false
  log.info(`[run ${runId.slice(0, 8)}] ${run.seriesSlug} #${run.chapterNumber} cancel requested`)
  run.controller.abort(new CancelledError())
  return true
}

export function getRunStatus(runId: string): RunStatus | undefined {
  const run = activeRuns.get(runId)
  return run ? toRunStatus(runId, run) : undefined
}

/**
 * Every run still in flight, oldest first — the snapshot a renderer needs to
 * re-attach after a remount. The event stream alone can't do this: it only
 * carries what happens NEXT, so a client that reconnects between two progress
 * ticks would sit blank until the stage advanced.
 */
export function listActiveRuns(): RunStatus[] {
  return [...activeRuns.entries()]
    .filter(([, run]) => run.status === 'running')
    .sort(([, a], [, b]) => a.startedAt - b.startedAt)
    .map(([runId, run]) => toRunStatus(runId, run))
}

/** The in-flight run for one chapter, if any. */
export function findActiveRunForChapter(seriesSlug: string, chapterNumber: number): RunStatus | undefined {
  return listActiveRuns().find((run) => run.seriesSlug === seriesSlug && run.chapterNumber === chapterNumber)
}
