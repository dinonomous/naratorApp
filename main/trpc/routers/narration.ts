import { z } from 'zod'
import { router, publicProcedure } from '../trpc'
import { refreshPanelNarration } from '../../pipeline/narrationRefresh'

export const narrationRouter = router({
  // Mirrors Python's panel-narration-refresh job route: edits one panel's
  // narration and re-synthesizes just that panel's audio (main/pipeline/
  // narrationRefresh.ts). Queues the video stage as pending; the caller is
  // responsible for triggering the actual re-render.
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
