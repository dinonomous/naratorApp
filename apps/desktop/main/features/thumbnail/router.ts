import fsp from 'fs/promises'
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as artifactsRepo from '~/shared/db/repository/artifacts'
import * as seriesRepo from '~/shared/db/repository/series'
import { tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { generateThumbnailImage, latestChapterIdWithPanels } from './thumbnail'

export const thumbnailRouter = router({
  // The series cover: the same generator every chapter range uses, pointed at
  // the series' latest chapter. Always regenerates — there is no fingerprint
  // skip any more, because pressing Generate has to produce a new image.
  generate: publicProcedure
    .input(z.object({ seriesSlug: z.string(), titleText: z.string().optional() }))
    .mutation(async ({ input }) => {
      const chapterId = latestChapterIdWithPanels(input.seriesSlug)
      if (chapterId === null) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `No chapters with panels for '${input.seriesSlug}' — run the pipeline at least once.`,
        })
      }

      const series = seriesRepo.getSeries(input.seriesSlug)
      const result = await generateThumbnailImage({
        seriesSlug: input.seriesSlug,
        chapterIds: [chapterId],
        titleText: input.titleText ?? '',
      })

      const tmpPath = tmpFile('.png')
      await fsp.writeFile(tmpPath, result.bytes)
      try {
        await replaceAsset(series?.thumbnailAssetId, tmpPath, (newAssetId) => {
          artifactsRepo.deleteByEntityAndRole('series', input.seriesSlug, 'thumbnail')
          artifactsRepo.recordThumbnail(input.seriesSlug, newAssetId)
        })
      } finally {
        await fsp.rm(tmpPath, { force: true }).catch(() => {})
      }

      return {
        assetId: seriesRepo.getSeries(input.seriesSlug)?.thumbnailAssetId ?? undefined,
        hook: result.hook,
        prompt: result.prompt,
      }
    }),
})
