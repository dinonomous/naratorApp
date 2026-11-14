import { assertNarrationEditable } from './editing/activity'
import { z } from 'zod'
import { router, publicProcedure } from '~/trpc/trpc'
import { refreshPanelNarration, setPanelTextOnly } from './editing/refresh'
import { cancelMemoryRebuild, editLine, editNote, editThreads, memoryForUi, rebuildMemory, rebuildStatus } from './memory/storyMemory'
import log from '~/core/logger'
import { MAX_THREADS } from './memory/prompt'
import { builtinVoice, CUSTOM_STYLE_MAX } from './prompts/personality'
import { previewNarratorStyle } from './generation/stylePreview'

export const narrationRouter = router({
  // A built-in mode's own voice, for "start from" in the custom style editor.
  builtinVoice: publicProcedure.input(z.object({ mode: z.string() })).query(({ input }) => builtinVoice(input.mode)),

  // One paid (or harness) narrate call on a stored batch, in a style that is not saved yet. Writes nothing.
  previewStyle: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        narratorMode: z.string(),
        narratorStyle: z.string().max(CUSTOM_STYLE_MAX),
        narratorHouseStyle: z.boolean(),
      }),
    )
    .mutation(({ input }) => previewNarratorStyle(input)),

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
      .input(z.object({ seriesSlug: z.string(), threads: z.array(z.string().max(300)).max(MAX_THREADS) }))
      .mutation(({ input }) => editThreads(input.seriesSlug, input.threads)),
    // Starts the rebuild and returns; it runs for minutes (one model call per chapter). Poll `rebuildStatus`.
    rebuild: publicProcedure.input(z.object({ seriesSlug: z.string() })).mutation(({ input }) => {
      assertNarrationEditable(input.seriesSlug)
      if (rebuildStatus()?.status === 'running') throw new Error('A story memory rebuild is already running')
      void rebuildMemory(input.seriesSlug).catch((err) => log.error('[narration] story memory rebuild failed:', err))
      return { started: true }
    }),
    rebuildStatus: publicProcedure.query(() => rebuildStatus()),
    cancelRebuild: publicProcedure.mutation(() => cancelMemoryRebuild()),
    setNote: publicProcedure
      .input(z.object({ seriesSlug: z.string(), castMemberId: z.number(), note: z.string().min(1).max(600) }))
      .mutation(({ input }) => editNote(input.seriesSlug, input.castMemberId, input.note)),
  }),
})
