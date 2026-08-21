import { randomUUID } from 'crypto'
import { EventEmitter } from 'events'
import { runChapterPipeline, type RunResult } from './run'
import type { Stage } from './types'

export interface PipelineEvent {
  type:
    | 'stage-start'
    | 'stage-progress'
    | 'stage-done'
    | 'stage-failed'
    | 'run-complete'
    | 'run-cancelled'
    | 'run-failed'
  runId: string
  seriesSlug: string
  chapterNumber: number
  stage?: Stage
  message: string
  error?: string
  current?: number
  total?: number
}

export type RunStatusValue = 'running' | 'done' | 'failed' | 'cancelled'

interface ActiveRun {
  controller: AbortController
  seriesSlug: string
  chapterNumber: number
  status: RunStatusValue
  lastStage?: Stage
  error?: string
}

export interface RunStatus {
  runId: string
  seriesSlug: string
  chapterNumber: number
  status: RunStatusValue
  lastStage?: Stage
  error?: string
}

const bus = new EventEmitter()
bus.setMaxListeners(50)
const activeRuns = new Map<string, ActiveRun>()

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
}

/** Starts a chapter pipeline run in the background and returns its runId immediately. */
export function startChapterRun(
  seriesSlug: string,
  chapterNumber: number,
  options: StartChapterRunOptions = {},
): string {
  const runId = randomUUID()
  const controller = new AbortController()
  const run: ActiveRun = { controller, seriesSlug, chapterNumber, status: 'running' }
  activeRuns.set(runId, run)

  runChapterPipeline(seriesSlug, chapterNumber, {
    fromStage: options.fromStage,
    signal: controller.signal,
    onStageEvent: (stage, phase, error, progress) => {
      run.lastStage = stage
      if (phase === 'start') {
        emit({ type: 'stage-start', runId, seriesSlug, chapterNumber, stage, message: `${stage} started` })
      } else if (phase === 'progress') {
        emit({
          type: 'stage-progress',
          runId,
          seriesSlug,
          chapterNumber,
          stage,
          message: progress?.message || `${stage} in progress`,
          current: progress?.current,
          total: progress?.total,
        })
      } else if (phase === 'done') {
        emit({ type: 'stage-done', runId, seriesSlug, chapterNumber, stage, message: `${stage} done` })
      } else {
        emit({ type: 'stage-failed', runId, seriesSlug, chapterNumber, stage, message: `${stage} failed`, error })
      }
    },
  })
    .then((result: RunResult) => {
      run.status = result.status
      run.error = result.error
      if (result.status === 'done') {
        emit({ type: 'run-complete', runId, seriesSlug, chapterNumber, message: 'Pipeline complete' })
      } else if (result.status === 'cancelled') {
        emit({ type: 'run-cancelled', runId, seriesSlug, chapterNumber, message: 'Pipeline cancelled' })
      } else {
        emit({
          type: 'run-failed',
          runId,
          seriesSlug,
          chapterNumber,
          message: `Pipeline failed at ${result.failedStage}`,
          error: result.error,
        })
      }
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err)
      run.status = 'failed'
      run.error = message
      emit({
        type: 'run-failed',
        runId,
        seriesSlug,
        chapterNumber,
        message: 'Pipeline failed unexpectedly',
        error: message,
      })
    })

  return runId
}

/** Aborts an in-flight run. Returns false if the run is unknown or already finished. */
export function cancelRun(runId: string): boolean {
  const run = activeRuns.get(runId)
  if (!run || run.status !== 'running') return false
  run.controller.abort()
  return true
}

export function getRunStatus(runId: string): RunStatus | undefined {
  const run = activeRuns.get(runId)
  if (!run) return undefined
  return {
    runId,
    seriesSlug: run.seriesSlug,
    chapterNumber: run.chapterNumber,
    status: run.status,
    lastStage: run.lastStage,
    error: run.error,
  }
}
