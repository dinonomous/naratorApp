import { z } from 'zod'
import { router, publicProcedure } from '~/trpc/trpc'
import { refreshPanelNarration } from './narrationRefresh'

export const narrationRouter = router({
  // Queues the video stage as pending; the caller triggers the actual re-render.
  refreshPanel: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        chapterNumber: z.number(),
        panelIndex: z.number(),
        narration: z.string(),
      }),
    )
    .mutation(({ input }) =>
      refreshPanelNarration(input.seriesSlug, input.chapterNumber, input.panelIndex, input.narration),
    ),
})
