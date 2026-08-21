import { z } from 'zod'
import { router, publicProcedure } from '../trpc'
import { generateThumbnail } from '../../pipeline/stages/thumbnail'

export const thumbnailRouter = router({
  // Mirrors Python's thumbnail CLI/job route: builds a series-level prompt +
  // Pollinations image (main/pipeline/stages/thumbnail.ts). Skips the LLM + image
  // request entirely when the content fingerprint is unchanged, unless
  // `force` is set.
  generate: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        force: z.boolean().optional(),
        promptOverride: z.string().optional(),
      }),
    )
    .mutation(({ input }) =>
      generateThumbnail(input.seriesSlug, { force: input.force, promptOverride: input.promptOverride }),
    ),
})
