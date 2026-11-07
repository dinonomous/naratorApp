import { z } from 'zod'
import { router, publicProcedure } from '~/trpc/trpc'
import { refreshPanelNarration, setPanelTextOnly } from './narrationRefresh'
import { editLine, editNote, editThreads, memoryForUi, rebuildMemory, rebuildStatus } from './storyMemory'
import log from '~/core/logger'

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
    .mutation(({ input }) => refreshPanelNarration(input.seriesSlug, input.chapterNumber, input.panelIndex, input.narration)),

  // Marks a panel as only lettering (no clip) or takes that back. The caller re-renders the video.
  setTextOnly: publicProcedure
    .input(z.object({ seriesSlug: z.string(), chapterNumber: z.number(), panelIndex: z.number(), textOnly: z.boolean() }))
    .mutation(({ input }) => setPanelTextOnly(input.seriesSlug, input.chapterNumber, input.panelIndex, input.textOnly)),

  // Story memory (plan 31): what the narrator remembers going into the next chapter, and a person's edits to it.
  memory: router({
    get: publicProcedure.input(z.object({ seriesSlug: z.string() })).query(({ input }) => memoryForUi(input.seriesSlug)),
    setLine: publicProcedure
      .input(z.object({ seriesSlug: z.string(), chapterNumber: z.number(), line: z.string().min(1).max(600) }))
      .mutation(({ input }) => editLine(input.seriesSlug, input.chapterNumber, input.line)),
    setThreads: publicProcedure
      .input(z.object({ seriesSlug: z.string(), threads: z.array(z.string().max(300)).max(20) }))
      .mutation(({ input }) => editThreads(input.seriesSlug, input.threads)),
    // Starts the rebuild and returns; it runs for minutes (one model call per chapter). Poll `rebuildStatus`.
    rebuild: publicProcedure.input(z.object({ seriesSlug: z.string() })).mutation(({ input }) => {
      if (rebuildStatus()) throw new Error('A story memory rebuild is already running')
      void rebuildMemory(input.seriesSlug).catch((err) => log.error('[narration] story memory rebuild failed:', err))
      return { started: true }
    }),
    rebuildStatus: publicProcedure.query(() => rebuildStatus()),
    setNote: publicProcedure
      .input(z.object({ seriesSlug: z.string(), castMemberId: z.number(), note: z.string().min(1).max(600) }))
      .mutation(({ input }) => editNote(input.seriesSlug, input.castMemberId, input.note)),
  }),
})
