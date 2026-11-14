import { z } from 'zod'
import { router, publicProcedure } from '~/trpc/trpc'
import { cancelFullRecap, recapStatus, renderFullRecap } from '~/pipeline/recapRender'

export const fullRecapRouter = router({
  status: publicProcedure.input(z.string()).query(({ input: slug }) => recapStatus(slug)),

  /** Resolves when the file is saved (seconds), so the caller can also just watch `status`. */
  render: publicProcedure.input(z.string()).mutation(async ({ input: slug }) => {
    await renderFullRecap(slug)
    return recapStatus(slug)
  }),

  cancel: publicProcedure.input(z.string()).mutation(({ input: slug }) => cancelFullRecap(slug)),
})
