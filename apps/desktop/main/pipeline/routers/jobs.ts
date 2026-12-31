import { z } from 'zod'
import { router, publicProcedure } from '~/trpc/trpc'
import * as jobsRepo from '~/shared/db/repository/jobs'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'

/**
 * Read-only view over the `jobs` log for the Activity page. `pipeline.status`
 * already answers "where is this one chapter," so this deliberately answers
 * the other question — "what has this app been doing lately" across every
 * series — which nothing else exposed.
 */
export const jobsRouter = router({
  listRecent: publicProcedure
    .input(z.object({ limit: z.number().min(1).max(500).default(100), slug: z.string().optional() }).optional())
    .query(({ input }) => {
      const limit = input?.limit ?? 100
      const jobs = input?.slug ? jobsRepo.listRecentJobsForSeries(input.slug, limit) : jobsRepo.listRecentJobs(limit)

      // Resolve each job's entity to something a human can read. Chapters are
      // looked up by primary key on a local SQLite file, so the per-row cost
      // is negligible at these limits — no join needed.
      return jobs.map((job) => {
        let seriesSlug: string | null = null
        let chapterNumber: number | null = null
        let panelIndex: number | null = null

        if (job.entityType === 'series') {
          seriesSlug = job.entityId
        } else if (job.entityType === 'chapter') {
          const chapter = chaptersRepo.getChapter(Number(job.entityId))
          seriesSlug = chapter?.seriesSlug ?? null
          chapterNumber = chapter?.chapterNumber ?? null
        } else if (job.entityType === 'panel') {
          const panel = panelsRepo.getPanel(Number(job.entityId))
          panelIndex = panel?.panelIndex ?? null
          const chapter = panel ? chaptersRepo.getChapter(panel.chapterId) : undefined
          seriesSlug = chapter?.seriesSlug ?? null
          chapterNumber = chapter?.chapterNumber ?? null
        }

        return { ...job, seriesSlug, chapterNumber, panelIndex }
      })
    }),
})
