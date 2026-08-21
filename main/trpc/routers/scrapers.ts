import { z } from 'zod'
import { router, publicProcedure } from '../trpc'
import { sources, getSource } from '../../scrapers/registry'

export const scrapersRouter = router({
  listSources: publicProcedure.query(() => sources.map((s) => ({ id: s.id, name: s.name }))),

  search: publicProcedure
    .input(z.object({ sourceId: z.string(), query: z.string() }))
    .query(async ({ input }) => (await getSource(input.sourceId).search(input.query)).slice(0, 10)),

  browse: publicProcedure
    .input(z.object({ sourceId: z.string() }))
    .query(async ({ input }) => {
      const source = getSource(input.sourceId)
      return source.browseDefault ? (await source.browseDefault()).slice(0, 10) : []
    }),

  getSeries: publicProcedure
    .input(z.object({ sourceId: z.string(), externalId: z.string() }))
    .query(({ input }) => getSource(input.sourceId).getSeries(input.externalId)),

  getChapters: publicProcedure
    .input(z.object({ sourceId: z.string(), externalId: z.string() }))
    .query(({ input }) => getSource(input.sourceId).getChapters(input.externalId)),
})
