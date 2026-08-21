import { router } from './trpc'
import { systemRouter } from './routers/system'
import { filesRouter } from './routers/files'
import { seriesRouter } from './routers/series'
import { chaptersRouter } from './routers/chapters'
import { chapterRangesRouter } from './routers/chapterRanges'
import { charactersRouter } from './routers/characters'
import { panelsRouter } from './routers/panels'
import { narrationRouter } from './routers/narration'
import { thumbnailRouter } from './routers/thumbnail'
import { pipelineRouter } from './routers/pipeline'
import { scrapersRouter } from './routers/scrapers'
import { jobsRouter } from './routers/jobs'

/**
 * Root tRPC router — the single typed contract between renderer and main.
 * Add a sub-router here per backend module as you port them from Python.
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
  thumbnail: thumbnailRouter,
  pipeline: pipelineRouter,
  scrapers: scrapersRouter,
  jobs: jobsRouter,
})

export type AppRouter = typeof appRouter
