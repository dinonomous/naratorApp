import { z } from 'zod'
import { router, publicProcedure } from '~/trpc/trpc'
import * as llmCallsRepo from '~/shared/db/repository/llmCalls'
import { openCodeAllowance } from './opencodeAllowance'

/**
 * Read side of the model-call ledger (shared/llm/usageTracker.ts writes it).
 * `days` omitted = all time.
 */
const days = z.number().int().positive().optional()

export const usageRouter = router({
  summary: publicProcedure.input(z.object({ days })).query(({ input }) => llmCallsRepo.usageSummary(input.days)),

  calls: publicProcedure
    .input(
      z.object({
        days,
        chapter: z.object({ seriesSlug: z.string().nullable(), chapterNumber: z.number().nullable() }).optional(),
        limit: z.number().int().min(1).max(200).default(50),
        offset: z.number().int().min(0).default(0),
      }),
    )
    .query(({ input }) => llmCallsRepo.listLlmCalls(input)),

  /** Current OpenCode Go rolling/weekly/monthly allowance meters; null without a Go key. */
  opencodeAllowance: publicProcedure.query(() => openCodeAllowance()),
})
