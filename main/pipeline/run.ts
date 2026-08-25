import { getChapterByNumber } from '~/shared/db/repository/chapters'
import * as jobsRepo from '~/shared/db/repository/jobs'
import { STAGE_ORDER, type Stage, type StageHandler, type StageRunContext } from './types'
import { visionStage } from '~/features/vision/vision'
import { castIdStage } from '~/features/cast/castIdentify'
import { narrationStage } from '~/features/narration/narration'
import { ttsStage } from '~/features/tts/tts'
import { videoStage } from '~/features/video/video'

const handlers: Record<Stage, StageHandler> = {
  castId: castIdStage,
  vision: visionStage,
  narration: narrationStage,
  tts: ttsStage,
  video: videoStage,
}

export type StageEventPhase = 'start' | 'progress' | 'done' | 'failed'
export type StageEventCallback = (
  stage: Stage,
  phase: StageEventPhase,
  error?: string,
  progress?: { current: number; total: number; message?: string },
) => void

export interface RunOptions {
  fromStage?: Stage
  signal?: AbortSignal
  /** Fired around each stage — feeds the in-memory job runner's event stream (Phase 10). */
  onStageEvent?: StageEventCallback
}

export interface RunResult {
  status: 'done' | 'failed' | 'cancelled'
  ranStages: Stage[]
  failedStage?: Stage
  error?: string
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
    jobsRepo.markRunning(job.id)
    options.onStageEvent?.(stage, 'start')

    const ctx: StageRunContext = {
      chapterId: chapter.id,
      seriesSlug,
      chapterNumber,
      signal,
      onProgress: (current, total, message) => {
        options.onStageEvent?.(stage, 'progress', undefined, { current, total, message })
      },
    }

    try {
      await handlers[stage](ctx)
    } catch (err) {
      if (signal.aborted) {
        jobsRepo.markCancelled(job.id)
        return { status: 'cancelled', ranStages }
      }
      const message = err instanceof Error ? err.message : String(err)
      jobsRepo.markFailed(job.id, message)
      options.onStageEvent?.(stage, 'failed', message)
      return { status: 'failed', ranStages, failedStage: stage, error: message }
    }

    if (signal.aborted) {
      jobsRepo.markCancelled(job.id)
      return { status: 'cancelled', ranStages }
    }

    jobsRepo.markDone(job.id)
    options.onStageEvent?.(stage, 'done')
    ranStages.push(stage)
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
