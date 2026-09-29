import { getChapterByNumber } from '~/shared/db/repository/chapters'
import * as jobsRepo from '~/shared/db/repository/jobs'
import { withUsageScope } from '~/shared/llm/usageTracker'
import { track } from '~/features/account/telemetry'
import { classifyError } from '~/features/account/telemetryEvents'
import { REVIEW_AFTER, STAGE_ORDER, type ChapterStage, type Stage, type StageHandler, type StageRunContext } from './types'
import log from '~/core/logger'
import { CONTINUITY_STAGES, isQueueBusy, runInOrder } from './stageQueue'
import { visionStage } from '~/features/vision/vision'
import { castIdStage } from '~/features/cast/castIdentify'
import { castResolveStage } from '~/features/cast/castResolve'
import { narrationStage } from '~/features/narration/narration'
import { ttsStage } from '~/features/tts/tts'
// DISABLED with the stage below — see STAGE_ORDER in ./types.
// import { musicStage } from '~/features/music/musicStage'
import { videoStage } from '~/features/video/video'

// The registry grows through face groups: castId writes them, castResolve names
// them from the prose, and a human can still correct either in the chapter page.
const handlers: Record<Stage, StageHandler> = {
  castId: castIdStage,
  vision: visionStage,
  narration: narrationStage,
  tts: ttsStage,
  // music: musicStage,
  video: videoStage,
  castResolve: castResolveStage,
}

export type StageEventPhase = 'start' | 'progress' | 'done' | 'failed'
export type StageEventCallback = (
  stage: ChapterStage,
  phase: StageEventPhase,
  error?: string,
  progress?: { current: number; total: number; message?: string },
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

export async function runChapterPipeline(
  seriesSlug: string,
  chapterNumber: number,
  options: RunOptions = {},
): Promise<RunResult> {
  const chapter = getChapterByNumber(seriesSlug, chapterNumber)
  if (!chapter) throw new Error(`No such chapter: ${seriesSlug} #${chapterNumber}`)

  const signal = options.signal ?? new AbortController().signal
  const startIdx = computeStartIndex(chapter.id, options.fromStage)

  const ranStages: Stage[] = []
  for (const stage of STAGE_ORDER.slice(startIdx)) {
    if (signal.aborted) return { status: 'cancelled', ranStages }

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
    }

    const runStage = async () => {
      if (signal.aborted) throw new Error('cancelled')
      jobsRepo.markRunning(job.id)
      // Every model call the stage makes is booked to this chapter.
      await withUsageScope({ seriesSlug, chapterNumber, stage }, () => handlers[stage](ctx))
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
      jobsRepo.markFailed(job.id, message)
      options.onStageEvent?.(stage, 'failed', message)
      track('stage_failed', { stage, errorClass: classifyError(message) })
      return { status: 'failed', ranStages, failedStage: stage, error: message }
    }

    if (signal.aborted) {
      jobsRepo.markCancelled(job.id)
      return { status: 'cancelled', ranStages }
    }

    jobsRepo.markDone(job.id)
    options.onStageEvent?.(stage, 'done')
    track('stage_completed', { stage, seconds: Math.round((Date.now() - stageStartedAt) / 100) / 10 })
    ranStages.push(stage)

    const isLast = stage === STAGE_ORDER[STAGE_ORDER.length - 1]
    if (REVIEW_AFTER.has(stage) && !isLast) return { status: 'done', ranStages, pausedAfter: stage }
  }

  return { status: 'done', ranStages }
}

function computeStartIndex(chapterId: number, fromStage?: Stage): number {
  if (fromStage) {
    const idx = STAGE_ORDER.indexOf(fromStage)
    return idx >= 0 ? idx : 0
  }

  const latest = jobsRepo.listLatestJobsForEntity('chapter', String(chapterId), [...STAGE_ORDER])
  const byType = new Map(latest.map((job) => [job.type, job]))
  for (let i = 0; i < STAGE_ORDER.length; i++) {
    const job = byType.get(STAGE_ORDER[i])
    if (!job || job.status !== 'done') return i
  }
  return 0
}
