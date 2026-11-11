import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as shortsRepo from '~/shared/db/repository/shorts'
import { renderShort } from '../shortsRender'

/** The render side of Shorts (plan 32). CRUD and generate: features/shorts/router.ts. */
export const shortsRouter = router({
  /** Renders both files; resolves when done (or throws with the reason, which is also in the row's `error`). */
  render: publicProcedure.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
    const short = shortsRepo.getShort(input.id)
    if (!short) throw new TRPCError({ code: 'NOT_FOUND', message: `No such short: ${input.id}` })
    if (short.status === 'rendering') throw new TRPCError({ code: 'CONFLICT', message: `Short ${input.id} is already rendering` })
    await renderShort(input.id)
    return shortsRepo.getShort(input.id)!
  }),
})
