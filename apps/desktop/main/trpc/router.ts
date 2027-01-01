import { mergeRouters, router } from './trpc'
import { systemRouter } from './system'
import { filesRouter } from '~/features/library/routers/files'
import { seriesRouter } from '~/features/library/routers/series'
import { libraryUpdatesRouter } from '~/features/library/routers/updates'
import { chaptersRouter } from '~/features/library/routers/chapters'
import { chapterRangesRouter } from '~/pipeline/routers/chapterRanges'
import { fullRecapRouter } from '~/pipeline/routers/fullRecap'
import { seriesJobsRouter } from '~/pipeline/routers/seriesJobs'
import { shortsRouter } from '~/pipeline/routers/shorts'
import { shortsWriterRouter } from '~/features/shorts/router'
import { charactersRouter } from '~/features/cast/router'
import { panelsRouter } from '~/features/library/routers/panels'
import { narrationRouter } from '~/features/narration/router'
import { thumbnailRouter } from '~/features/thumbnail/router'
import { videoRouter } from '~/features/video/router'
import { musicRouter } from '~/features/music/router'
import { pipelineRouter } from '~/pipeline/routers/pipeline'
import { scrapersRouter } from '~/features/sources/router'
import { jobsRouter } from '~/pipeline/routers/jobs'
import { settingsRouter } from '~/features/settings/router'
import { usageRouter } from '~/features/usage/router'
import { accountRouter } from '~/features/account/router'
import { modelsRouter } from '~/features/models/router'
import { updatesRouter } from '~/features/updates/router'
import { ttsRouter } from '~/features/tts/router'
import { mcpRouter } from '~/mcp/router'
import { labellingRouter } from '~/features/labelling/router'
import { connectorsRouter } from '~/features/connectors/router'
import { publishingRouter } from '~/features/publishing/router'

/**
 * Root tRPC router — the single typed contract between renderer and main.
 * Add a sub-router here per backend module.
 */
export const appRouter = router({
  system: systemRouter,
  files: filesRouter,
  series: seriesRouter,
  libraryUpdates: libraryUpdatesRouter,
  chapters: chaptersRouter,
  chapterRanges: chapterRangesRouter,
  fullRecap: fullRecapRouter,
  seriesJobs: seriesJobsRouter,
  shorts: mergeRouters(shortsRouter, shortsWriterRouter),
  characters: charactersRouter,
  panels: panelsRouter,
  narration: narrationRouter,
  tts: ttsRouter,
  thumbnail: thumbnailRouter,
  video: videoRouter,
  music: musicRouter,
  pipeline: pipelineRouter,
  scrapers: scrapersRouter,
  jobs: jobsRouter,
  settings: settingsRouter,
  usage: usageRouter,
  account: accountRouter,
  models: modelsRouter,
  updates: updatesRouter,
  mcp: mcpRouter,
  connectors: connectorsRouter,
  publish: publishingRouter,
  // dev builds only: every route refuses in a packaged app (features/labelling/dev.ts)
  labelling: labellingRouter,
})

export type AppRouter = typeof appRouter
