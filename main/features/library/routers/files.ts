import fsp from 'fs/promises'
import path from 'path'
import { z } from 'zod'
import { dialog } from 'electron'
import { router, publicProcedure } from '~/trpc/trpc'
import * as storage from '~/shared/storage'
import { mediaUrl } from '~/shared/storage/server'
import type { Asset } from '~/shared/db/schema'

/** Attaches the media server url so the renderer can drop it into a src. */
const withUrl = (asset: Asset) => ({ ...asset, url: mediaUrl(asset.id) })

export const filesRouter = router({
  // Native file picker → import selected files.
  pick: publicProcedure.mutation(async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
    })
    if (canceled) return []
    const imported = await Promise.all(filePaths.map(storage.importFile))
    return imported.map(withUrl)
  }),

  // Native file picker WITHOUT importing — for call sites (e.g.
  // characters.create's `referenceImagePath`, chapters.register's
  // `rawImagePath`) that take a raw source path and import it themselves.
  // Using `pick` (which imports immediately) there would double-import the
  // same file under two different asset ids.
  pickPath: publicProcedure.mutation(async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({ properties: ['openFile'] })
    return canceled ? null : filePaths[0]
  }),

  // Import a path the renderer already has (drag & drop / <input>) via
  // window.native.getPathForFile(file).
  import: publicProcedure
    .input(z.string())
    .mutation(async ({ input }) => withUrl(await storage.importFile(input))),

  // Native "Save As" for any stored asset — generic on purpose: a range
  // thumbnail today, a rendered chapter/range video or a raw chapter image
  // tomorrow, without a new mutation per asset type.
  saveAs: publicProcedure
    .input(z.object({ assetId: z.string(), suggestedName: z.string().optional() }))
    .mutation(async ({ input }) => {
      const asset = storage.getAsset(input.assetId)
      const srcPath = asset ? storage.resolvePath(input.assetId) : null
      if (!asset || !srcPath) return { saved: false as const }

      const ext = path.extname(asset.relPath)
      const defaultName = input.suggestedName?.trim() || asset.originalName || `download${ext}`
      const defaultPath = defaultName.toLowerCase().endsWith(ext.toLowerCase()) ? defaultName : `${defaultName}${ext}`

      const { canceled, filePath } = await dialog.showSaveDialog({ defaultPath })
      if (canceled || !filePath) return { saved: false as const }

      await fsp.copyFile(srcPath, filePath)
      return { saved: true as const, path: filePath }
    }),

  list: publicProcedure.query(() => storage.listAssets().map(withUrl)),

  remove: publicProcedure
    .input(z.string())
    .mutation(({ input }) => storage.deleteAsset(input)),
})
