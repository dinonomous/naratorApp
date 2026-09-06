import fsp from 'fs/promises'
import path from 'path'
import { z } from 'zod'
import { dialog, shell } from 'electron'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure } from '~/trpc/trpc'
import * as storage from '~/shared/storage'
import { listAssetUsage } from '~/shared/db/repository/assetUsage'
import { assetThumbUrl, mediaUrl } from '~/shared/storage/server'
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
    // `.map(storage.importFile)` would hand the array index in as `origin`.
    const imported = await Promise.all(filePaths.map((p) => storage.importFile(p)))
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

  /**
   * The asset manager's read model: stored files with their urls and everything
   * that points at them. Usage is derived from the owning rows rather than a
   * column on `assets` — see repository/assetUsage.ts for why.
   *
   * Filtered and PAGED in main, not in the renderer. A library of a few hundred
   * files is a few hundred rows and a few hundred media elements; handing the
   * whole list over and slicing it in React still builds every row. `total` and
   * `counts` come from the filtered/whole set so the UI can page without a
   * second round trip.
   */
  library: publicProcedure
    .input(
      z
        .object({
          kind: z.enum(['image', 'audio', 'video', 'file']).optional(),
          origin: z.enum(['import', 'generated']).optional(),
          search: z.string().optional(),
          unusedOnly: z.boolean().optional(),
          limit: z.number().int().min(1).max(200).default(50),
          offset: z.number().int().min(0).default(0),
        })
        .default({ limit: 50, offset: 0 }),
    )
    .query(({ input }) => {
      const usage = listAssetUsage()
      const search = input.search?.trim().toLowerCase()

      const all = storage.listAssets()
      const matched = all
        .filter((a) => {
          if (input.kind && a.kind !== input.kind) return false
          if (input.origin && a.origin !== input.origin) return false
          if (input.unusedOnly && (usage.get(a.id)?.length ?? 0) > 0) return false
          if (search) return (a.originalName ?? '').toLowerCase().includes(search) || a.id.includes(search)
          return true
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

      return {
        items: matched.slice(input.offset, input.offset + input.limit).map((asset) => ({
          ...withUrl(asset),
          thumbUrl: asset.kind === 'image' ? assetThumbUrl(asset.id) : null,
          uses: usage.get(asset.id) ?? [],
        })),
        total: matched.length,
        offset: input.offset,
        limit: input.limit,
        /** Whole-library figures for the header, unaffected by the current filter. */
        totals: {
          count: all.length,
          bytes: all.reduce((n, a) => n + a.size, 0),
          unused: all.filter((a) => (usage.get(a.id)?.length ?? 0) === 0).length,
          imported: all.filter((a) => a.origin === 'import').length,
        },
      }
    }),

  /** Opens the containing folder and highlights the file, for a user who wants the original. */
  reveal: publicProcedure.input(z.string()).mutation(({ input }) => {
    const abs = storage.resolvePath(input)
    if (!abs) return false
    shell.showItemInFolder(abs)
    return true
  }),

  /**
   * Deletes a stored file. Refuses while anything still points at it — the
   * caller has to detach it first — because the FK would be left dangling and
   * the next render of that chapter would fail on a missing input.
   */
  remove: publicProcedure
    .input(z.union([z.string(), z.object({ assetId: z.string(), force: z.boolean().optional() })]))
    .mutation(async ({ input }) => {
      const { assetId, force } = typeof input === 'string' ? { assetId: input, force: false } : input
      const uses = listAssetUsage().get(assetId) ?? []
      if (uses.length > 0 && !force) {
        throw new TRPCError({
          code: 'CONFLICT',
          message: `Still in use by: ${uses.map((u) => u.label).join(', ')}`,
        })
      }
      return storage.deleteAsset(assetId)
    }),
})
