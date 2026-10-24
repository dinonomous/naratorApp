import { router } from './trpc'
import { systemRouter } from './system'
import { filesRouter } from '~/features/library/routers/files'
import { seriesRouter } from '~/features/library/routers/series'
import { chaptersRouter } from '~/features/library/routers/chapters'
import { chapterRangesRouter } from '~/pipeline/routers/chapterRanges'
import { charactersRouter } from '~/features/cast/router'
import { panelsRouter } from '~/features/library/routers/panels'
import { narrationRouter } from '~/features/narration/router'
import { thumbnailRouter } from '~/features/thumbnail/router'
import { videoRouter } from '~/features/video/router'
import { musicRouter } from '~/features/music/router'
import { pipelineRouter } from '~/pipeline/routers/pipeline'
import { scrapersRouter } from '~/features/sources/router'
import { jobsRouter } from '~/pipeline/routers/jobs'
import { chapterTagsRouter } from '~/pipeline/routers/chapterTags'
import { settingsRouter } from '~/features/settings/router'
import { usageRouter } from '~/features/usage/router'
import { accountRouter } from '~/features/account/router'
import { modelsRouter } from '~/features/models/router'
import { updatesRouter } from '~/features/updates/router'
import { ttsRouter } from '~/features/tts/router'
import { mcpRouter } from '~/mcp/router'

/**
 * Root tRPC router — the single typed contract between renderer and main.
 * Add a sub-router here per backend module.
 */
export const appRouter = router({
  system: systemRouter,
  files: filesRouter,
  series: seriesRouter,
  chapters: chaptersRouter,
  chapterRanges: chapterRangesRouter,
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
  chapterTags: chapterTagsRouter,
  settings: settingsRouter,
  usage: usageRouter,
  account: accountRouter,
  models: modelsRouter,
  updates: updatesRouter,
  mcp: mcpRouter,
})

export type AppRouter = typeof appRouter
