import { z } from 'zod'
import { router, publicProcedure } from '~/trpc/trpc'
import { MODEL_FALLBACKS } from '../fallbackPolicy'
import { CAST_REVIEWS, JOB_TARGETS } from '../seriesJobPlan'
import { cancelSeriesJob, getSeriesJobView, pauseSeriesJob, resumeSeriesJob, startSeriesJob } from '../seriesJob'

const slug = z.object({ seriesSlug: z.string() })
/** J4: what happens to a request no agent answers. `api` bills the user's own key. */
/** C2: `faceCheck` asks a model about castId's uncertain names after castId. C4: `castReview` gate (default) / stop applies to every review checkpoint (castId, vision); a gate turns faceCheck on unless told otherwise. */
export const policy = z.object({
  modelFallback: z.enum(MODEL_FALLBACKS).optional(),
  fallbackMinutes: z.number().int().min(1).max(240).optional(),
  faceCheck: z.boolean().optional(),
  /** B2: `frameCheck` asks a model to pick among a panel's candidate frames after castId. Off unless true. */
  frameCheck: z.boolean().optional(),
  castReview: z.enum(CAST_REVIEWS).optional(),
  /** R1: 'range' ends the job with one video of every main chapter in it. `thumbnail` also makes that range's thumbnail (bills OpenRouter). */
  target: z.enum(JOB_TARGETS).optional(),
  thumbnail: z.boolean().optional(),
})

export const seriesJobsRouter = router({
  start: publicProcedure
    .input(
      slug.extend({
        from: z.number().int().min(1),
        to: z.number().int().min(1).nullish(),
        skip: z.array(z.number().int()).optional(),
        policy: policy.optional(),
      }),
    )
    .mutation(({ input: { seriesSlug, ...opts } }) => startSeriesJob(seriesSlug, opts)),
  get: publicProcedure.input(slug).query(({ input }) => getSeriesJobView(input.seriesSlug)),
  pause: publicProcedure.input(slug).mutation(({ input }) => pauseSeriesJob(input.seriesSlug)),
  resume: publicProcedure.input(slug).mutation(({ input }) => resumeSeriesJob(input.seriesSlug)),
  cancel: publicProcedure.input(slug).mutation(({ input }) => cancelSeriesJob(input.seriesSlug)),
})
