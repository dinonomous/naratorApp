import { withUsageScope } from '~/shared/llm/usageTracker'
import { track } from '~/features/account/telemetry'
import type { Stage, StageHandler } from './types'
import { runStages, type RunOptions, type RunResult } from './runStages'
import { castIdStage } from '~/features/cast/castIdentify'
import { visionStage } from '~/features/vision/vision'
import { castResolveStage } from '~/features/cast/castResolve'
import { narrationStage } from '~/features/narration/narration'
import { ttsStage } from '~/features/tts/tts'
// DISABLED with the stage below — see STAGE_ORDER in ./types.
// import { musicStage } from '~/features/music/musicStage'
import { videoStage } from '~/features/video/video'

export type { RunOptions, RunResult, StageEventCallback, StageEventPhase } from './runStages'

// The registry grows through face groups: castId writes them, castResolve names
// them from the prose, and a human can still correct either in the chapter page.
const handlers: Record<Stage, StageHandler> = {
  castId: castIdStage,
  vision: visionStage,
  // castResolve rides on narration: it reads the narration just written and
  // enrols names for the NEXT chapter's castId, so it finishes within the stage
  // that feeds it instead of waiting behind tts and video. It never fails the
  // stage — see castResolveStage. Composed here because pipeline/ is the only
  // layer allowed to know both features.
  narration: async (ctx) => {
    await narrationStage(ctx)
    await castResolveStage(ctx)
  },
  tts: ttsStage,
  // music: musicStage,
  video: videoStage,
}

/** The real pipeline: the loop in runStages.ts, bound to the real stages, telemetry and usage ledger. */
export function runChapterPipeline(
  seriesSlug: string,
  chapterNumber: number,
  options: RunOptions = {},
): Promise<RunResult> {
  return runStages({ handlers, track, withScope: withUsageScope }, seriesSlug, chapterNumber, options)
}
