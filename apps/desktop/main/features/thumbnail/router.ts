import fsp from 'fs/promises'
import { z } from 'zod'
import { TRPCError } from '@trpc/server'
import { observable } from '@trpc/server/observable'
import { router, publicProcedure } from '~/trpc/trpc'
import * as artifactsRepo from '~/shared/db/repository/artifacts'
import * as seriesRepo from '~/shared/db/repository/series'
import { tmpFile } from '~/shared/storage'
import { replaceAsset } from '~/shared/storage/lifecycle'
import { editThumbnailImage, generateThumbnailImage, latestChapterIdWithPanels, onThumbnailEvent } from './thumbnail'
import { MAX_EDIT_INSTRUCTION, thumbnailProgressKey, type ThumbnailEvent } from './steps'

export const thumbnailRouter = router({
  // The series cover: the same generator every chapter range uses, pointed at
  // the series' latest chapter. Always regenerates — there is no fingerprint
  // skip any more, because pressing Generate has to produce a new image.
  generate: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        titleText: z.string().optional(),
        // The creator's direction. Given = saved on the series first, so the
        // next press reuses it; omitted = the saved one.
        userPrompt: z.string().max(1000).optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const chapterId = latestChapterIdWithPanels(input.seriesSlug)
      if (chapterId === null) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: `No chapters with panels for '${input.seriesSlug}' — run the pipeline at least once.`,
        })
      }

      if (input.userPrompt !== undefined) {
        seriesRepo.updateSeries(input.seriesSlug, { thumbnailPrompt: input.userPrompt.trim() })
      }
      const series = seriesRepo.getSeries(input.seriesSlug)
      const result = await generateThumbnailImage({
        seriesSlug: input.seriesSlug,
        chapterIds: [chapterId],
        titleText: input.titleText ?? '',
        userPrompt: series?.thumbnailPrompt ?? '',
        progressKey: thumbnailProgressKey.series(input.seriesSlug),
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

  /**
   * Changes the cover the series already has — one the user uploaded, or one
   * this generated — from a plain instruction, instead of painting a new
   * picture from the chapters. One image call: see thumbnail.ts::editThumbnailImage.
   */
  edit: publicProcedure
    .input(
      z.object({
        seriesSlug: z.string(),
        instruction: z.string().trim().min(1).max(MAX_EDIT_INSTRUCTION),
      }),
    )
    .mutation(async ({ input }) => {
      const series = seriesRepo.getSeries(input.seriesSlug)
      if (!series?.thumbnailAssetId) {
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'There is no cover to edit yet — generate one or upload one first.',
        })
      }
      const bytes = await editThumbnailImage({
        seriesSlug: input.seriesSlug,
        baseAssetId: series.thumbnailAssetId,
        instruction: input.instruction,
        progressKey: thumbnailProgressKey.series(input.seriesSlug),
      })

      const tmpPath = tmpFile('.png')
      await fsp.writeFile(tmpPath, bytes)
      try {
        await replaceAsset(series.thumbnailAssetId, tmpPath, (newAssetId) => {
          artifactsRepo.deleteByEntityAndRole('series', input.seriesSlug, 'thumbnail')
          artifactsRepo.recordThumbnail(input.seriesSlug, newAssetId)
        })
      } finally {
        await fsp.rm(tmpPath, { force: true }).catch(() => {})
      }
      return { assetId: seriesRepo.getSeries(input.seriesSlug)?.thumbnailAssetId ?? undefined }
    }),

  // Live progress of one generate — a range's (`range:<id>`) or the cover's
  // (`series:<slug>`), keys from steps.ts. Subscribe BEFORE calling the
  // mutation: both ride the same IPC channel in order, so no early step is
  // missed.
  events: publicProcedure.input(z.object({ key: z.string() })).subscription(({ input }) =>
    observable<ThumbnailEvent>((emit) =>
      onThumbnailEvent((event) => {
        if (event.key === input.key) emit.next(event)
      }),
    ),
  ),
})
