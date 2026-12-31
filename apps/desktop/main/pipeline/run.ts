import { withUsageScope } from '~/shared/llm/usageTracker'
import { track } from '~/features/account/telemetry'
import { stageEnabled, type Stage, type StageHandler } from './types'
import { runStages, type RunOptions, type RunResult } from './runStages'
import { castIdStage } from '~/features/cast/castIdentify'
import { faceCheckChapter, reconcileDisputes } from '~/features/cast/faceCheck'
import { frameCheckChapter } from '~/features/cast/frameCheck'
import { visionStage } from '~/features/vision/vision'
import { castResolveStage } from '~/features/cast/castResolve'
import { finalizeNarrationMemory, narrationStage } from '~/features/narration/generation/narration'
import { ttsStage } from '~/features/tts/tts'
// DISABLED with the stage below — see STAGE_ORDER in ./types.
// import { musicStage } from '~/features/music/musicStage'
import { videoStage } from '~/features/video/video'
import { cleanStage } from '~/features/cleaning/cleanStage'
import { getSeries } from '~/shared/db/repository/series'
import { getOpenSeriesJob } from '~/shared/db/repository/seriesJobs'
import { listPanelsByChapter } from '~/shared/db/repository/panels'
import { frameChapter } from '~/features/chunking/frame'

export type { RunOptions, RunResult, StageEventCallback, StageEventPhase } from './runStages'

/** The open series job's `policy.faceCheck` (plan 37 C2; C4 decides whether it becomes the default). */
function faceCheckOn(seriesSlug: string): boolean {
  const job = getOpenSeriesJob(seriesSlug)
  return job ? (JSON.parse(job.policy) as { faceCheck?: unknown }).faceCheck === true : false
}

/** The open series job's `policy.frameCheck` (plan 37 B2): off unless the job asks, since the eval gate is not met yet. */
function frameCheckOn(seriesSlug: string): boolean {
  const job = getOpenSeriesJob(seriesSlug)
  return job ? (JSON.parse(job.policy) as { frameCheck?: unknown }).frameCheck === true : false
}

// The registry grows through face groups: castId writes them, castResolve names them from the prose, and a person can
// still correct either in the chapter page.
const handlers: Record<Stage, StageHandler> = {
  // A box moved or drawn in the chunk canvas has no frame and no detection yet (the save leaves both to this run,
  // so it returns at once). The frame model goes first: castId's rule only fills a frame the model could not draw.
  castId: async (ctx) => {
    const unframed = listPanelsByChapter(ctx.chapterId)
      .filter((p) => p.bubblesModel == null && p.autoTrimBbox == null)
      .map((p) => p.id)
    if (unframed.length > 0) {
      await frameChapter(ctx.chapterId, {
        panelIds: unframed,
        signal: ctx.signal,
        onProgress: (current, total) => ctx.onProgress?.(current, total, `framing ${current}/${total} changed panels`),
      }).catch((err) => {
        ctx.signal.throwIfAborted()
        console.warn(`[castId] frame model skipped for chapter ${ctx.chapterId}: ${err instanceof Error ? err.message : String(err)}`)
      })
    }
    await castIdStage(ctx)
    // C2, off unless the series job's policy asks: a chapter run by hand, or a re-identify button, never starts a request.
    if (faceCheckOn(ctx.seriesSlug)) await faceCheckChapter(ctx)
    if (frameCheckOn(ctx.seriesSlug)) await frameCheckChapter(ctx)
  },
  // C3: the same policy switch as the face check; without it vision's disputes are only logged.
  vision: (ctx) => visionStage(ctx, faceCheckOn(ctx.seriesSlug) ? { reconcile: (disputes) => reconcileDisputes(ctx, disputes) } : {}),
  // castResolve rides on narration: it reads the narration just written (where the narrator connected names to
  // people) and enrols names for the NEXT chapter's castId, so it finishes within the stage that feeds it instead
  // of waiting behind tts and video. It never fails the stage — see castResolveStage. Composed here because
  // pipeline/ is the only layer allowed to know both features. Then story memory, from the same text.
  narration: async (ctx) => {
    await narrationStage(ctx)
    await castResolveStage(ctx)
    await finalizeNarrationMemory(ctx)
  },
  tts: ttsStage,
  // music: musicStage,
  clean: cleanStage,
  video: videoStage,
}

/** The real pipeline: the loop in runStages.ts, bound to the real stages, telemetry and usage ledger. */
export function runChapterPipeline(seriesSlug: string, chapterNumber: number, options: RunOptions = {}): Promise<RunResult> {
  return runStages(
    {
      handlers,
      track,
      withScope: withUsageScope,
      enabled: (stage, slug) => stageEnabled(stage, getSeries(slug)),
    },
    seriesSlug,
    chapterNumber,
    options,
  )
}
