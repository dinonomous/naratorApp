// Relative, not `~/`: tools/checks compiles this under plain tsc, which has no alias (see CLAUDE.md import rules).
import { getChapterByNumber } from '../shared/db/repository/chapters'
import * as jobsRepo from '../shared/db/repository/jobs'
import { classifyError } from '../features/account/telemetryEvents'
import {
  REVIEW_AFTER,
  STAGE_ORDER,
  type ChapterStage,
  type Stage,
  type StageHandler,
  type StageNotice,
  type StageRunContext,
} from './types'
import { CONTINUITY_STAGES, isQueueBusy, runInOrder } from './stageQueue'

/**
 * The orchestration loop: which stages run, in what order, where a run resumes,
 * what Stop and a failure leave behind in `jobs`, and where it pauses for review.
 *
 * Everything with a side effect outside the DB arrives through `StageDeps`, so this runs
 * under plain node with stub stages (tools/checks/runStages.check.ts). run.ts binds the real ones.
 */
export interface StageDeps {
  handlers: Record<Stage, StageHandler>
  /** False for an optional stage this series has switched off (types.ts stageEnabled). Omitted = every stage runs. */
  enabled?: (stage: Stage, seriesSlug: string) => boolean
  /** Telemetry. */
  track: (name: string, props?: Record<string, unknown>) => void
  /**
   * A review stop decided by what the stage produced, on top of REVIEW_AFTER's fixed ones: narration
   * stops while a name question waits on a person (docs/plans/desktop/18). Omitted = fixed stops only.
   */
  pauseAfter?: (stage: Stage, chapterId: number) => boolean
  /** Books every model call the stage makes to this chapter (llm_calls ledger). */
  withScope: <T>(scope: { seriesSlug: string; chapterNumber: number; stage: Stage }, fn: () => Promise<T>) => Promise<T>
}

export type StageEventPhase = 'start' | 'progress' | 'done' | 'failed' | 'notice'
export type StageEventCallback = (
  stage: ChapterStage,
  phase: StageEventPhase,
  error?: string,
  progress?: { current: number; total: number; message?: string },
  notices?: StageNotice[],
) => void

export interface RunOptions {
  fromStage?: Stage
  signal?: AbortSignal
  /** Fired around each stage — feeds the in-memory job runner's event stream. */
  onStageEvent?: StageEventCallback
}

export interface RunResult {
  status: 'done' | 'failed' | 'cancelled'
  ranStages: Stage[]
  failedStage?: Stage
  error?: string
  /** Set when the run stopped at a review checkpoint rather than the end. */
  pausedAfter?: Stage
}

export async function runStages(deps: StageDeps, seriesSlug: string, chapterNumber: number, options: RunOptions = {}): Promise<RunResult> {
  const chapter = getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) throw new Error(`No such chapter: ${seriesSlug} #${chapterNumber}`)

  const signal = options.signal ?? new AbortController().signal
  const enabled = (stage: Stage) => deps.enabled?.(stage, seriesSlug) ?? true
  const startIdx = computeStartIndex(chapter.id, options.fromStage, enabled)

  const ranStages: Stage[] = []
  for (const stage of STAGE_ORDER.slice(startIdx)) {
    if (signal.aborted) return { status: 'cancelled', ranStages }
    // Switched off for this series: not run, no job row, no event.
    if (!enabled(stage)) continue

    const job = jobsRepo.createJob({ type: stage, entityType: 'chapter', entityId: String(chapter.id) })
    options.onStageEvent?.(stage, 'start')

    // vision/narration read what the previous chapter wrote, so they take a
    // per-series turn; everything else runs as soon as its chapter reaches it.
    const queueKey = CONTINUITY_STAGES.has(stage) ? `${seriesSlug}:${stage}` : null
    if (queueKey && isQueueBusy(queueKey)) {
      options.onStageEvent?.(stage, 'progress', undefined, {
        current: 0,
        total: 0,
        message: `queued — another chapter is in ${stage}`,
      })
    }

    const ctx: StageRunContext = {
      chapterId: chapter.id,
      seriesSlug,
      chapterNumber,
      signal,
      onProgress: (current, total, message) => {
        options.onStageEvent?.(stage, 'progress', undefined, { current, total, message })
      },
      onNotice: (notices) => {
        if (notices.length) options.onStageEvent?.(stage, 'notice', undefined, undefined, notices)
      },
    }

    const runStage = async () => {
      signal.throwIfAborted()
      jobsRepo.markRunning(job.id)
      // Every model call the stage makes is booked to this chapter.
      await deps.withScope({ seriesSlug, chapterNumber, stage }, () => deps.handlers[stage](ctx))
    }

    const stageStartedAt = Date.now()
    try {
      await (queueKey ? runInOrder(queueKey, runStage) : runStage())
    } catch (err) {
      if (signal.aborted) {
        jobsRepo.markCancelled(job.id)
        return { status: 'cancelled', ranStages }
      }
      const message = err instanceof Error ? err.message : String(err)
      console.error(
        `[pipeline] ${seriesSlug} #${chapterNumber} ${stage} FAILED after ${Math.round((Date.now() - stageStartedAt) / 100) / 10}s:`,
        err,
      )
      jobsRepo.markFailed(job.id, message)
      options.onStageEvent?.(stage, 'failed', message)
      deps.track('stage_failed', { stage, errorClass: classifyError(message) })
      return { status: 'failed', ranStages, failedStage: stage, error: message }
    }

    if (signal.aborted) {
      jobsRepo.markCancelled(job.id)
      return { status: 'cancelled', ranStages }
    }

    jobsRepo.markDone(job.id)
    console.info(`[pipeline] ${seriesSlug} #${chapterNumber} ${stage} done in ${Math.round((Date.now() - stageStartedAt) / 100) / 10}s`)
    options.onStageEvent?.(stage, 'done')
    deps.track('stage_completed', { stage, seconds: Math.round((Date.now() - stageStartedAt) / 100) / 10 })
    ranStages.push(stage)

    const isLast = stage === STAGE_ORDER[STAGE_ORDER.length - 1]
    if ((REVIEW_AFTER.has(stage) || deps.pauseAfter?.(stage, chapter.id)) && !isLast)
      return { status: 'done', ranStages, pausedAfter: stage }
  }

  return { status: 'done', ranStages }
}

function computeStartIndex(chapterId: number, fromStage: Stage | undefined, enabled: (stage: Stage) => boolean): number {
  if (fromStage) {
    const idx = STAGE_ORDER.indexOf(fromStage)
    return idx >= 0 ? idx : 0
  }

  const latest = jobsRepo.listLatestJobsForEntity('chapter', String(chapterId), [...STAGE_ORDER])
  const byType = new Map(latest.map((job) => [job.type, job]))
  for (let i = 0; i < STAGE_ORDER.length; i++) {
    // A switched-off stage never ran and never will: it is not where a run resumes.
    if (!enabled(STAGE_ORDER[i])) continue
    const job = byType.get(STAGE_ORDER[i])
    if (!job || job.status !== 'done') return i
  }
  return 0
}
