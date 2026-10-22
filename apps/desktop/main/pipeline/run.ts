import { withUsageScope } from '~/shared/llm/usageTracker'
import { track } from '~/features/account/telemetry'
import { stageEnabled, type Stage, type StageHandler } from './types'
import { runStages, type RunOptions, type RunResult } from './runStages'
import { castIdStage } from '~/features/cast/castIdentify'
import { visionStage } from '~/features/vision/vision'
import { castResolveStage } from '~/features/cast/castResolve'
import { finalizeNarrationMemory, narrationStage } from '~/features/narration/narration'
import { ttsStage } from '~/features/tts/tts'
// DISABLED with the stage below — see STAGE_ORDER in ./types.
// import { musicStage } from '~/features/music/musicStage'
import { videoStage } from '~/features/video/video'
import { cleanStage } from '~/features/cleaning/cleanStage'
import { getSeries } from '~/shared/db/repository/series'
import * as chapterTagsRepo from '~/shared/db/repository/chapterTags'

export type { RunOptions, RunResult, StageEventCallback, StageEventPhase } from './runStages'

// The registry grows through face groups: castId writes them, castResolve names
// them from the prose, and a human can still correct either in the chapter page.
const handlers: Record<Stage, StageHandler> = {
  castId: castIdStage,
  vision: visionStage,
  // castResolve rides on narration: it reads the narration just written, decides
  // this chapter's name tags, and enrols names for the NEXT chapter's castId, so it finishes within the stage
  // that feeds it instead of waiting behind tts and video. It never fails the
  // stage — see castResolveStage. Composed here because pipeline/ is the only
  // layer allowed to know both features.
  // Then story memory, written from the RENDERED text: after castResolve, so a name it found is in the
  // summary and no `{#3}` tag leaves the chapter (docs/plans/desktop/18-chapter-name-tags.md).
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
      // A name question waits on a person: nothing voices the chapter until it is answered.
      pauseAfter: (stage, chapterId) => stage === 'narration' && chapterTagsRepo.countQuestions(chapterId) > 0,
    },
    seriesSlug,
    chapterNumber,
    options,
  )
}
