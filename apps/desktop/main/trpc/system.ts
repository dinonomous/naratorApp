import path from 'path'
import os from 'os'
import { z } from 'zod'
import { app, shell } from 'electron'
import { observable } from '@trpc/server/observable'
import log from 'electron-log/main'
import { router, publicProcedure } from './trpc'
import { consumePendingNavigation, onNavigate } from '~/core/navigation'
import { config, chunkerConfig } from '~/core/config'
import { effectiveTtsWorkers } from '~/ml/workerPool'
import { performanceProfile } from '~/shared/settings/performance'
import { getStorageRoot, storageDirs } from '~/shared/storage/paths'
import { listAssets } from '~/shared/storage'
import { cacheSummary, clearDerivedCache, DERIVED_CACHE_MAX_BYTES } from '~/shared/storage/cache'
import { listActiveRuns } from '~/pipeline/jobRunner'

export const systemRouter = router({
  /**
   * Read-only diagnostics for the Settings page. Every tuning knob here is
   * env-backed (see main/core/config.ts) and read once at startup, so this reports
   * the *effective* values rather than offering to edit them — editing would
   * mean a restart to take effect. Keys and models are NOT here: they are
   * editable, and live in features/settings (the `settings` router).
   */
  info: publicProcedure.query(() => {
    const assets = listAssets()
    const bytesByKind: Record<string, { count: number; bytes: number }> = {}
    for (const asset of assets) {
      const bucket = (bytesByKind[asset.kind] ??= { count: 0, bytes: 0 })
      bucket.count += 1
      bucket.bytes += asset.size
    }

    return {
      app: {
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        platform: `${process.platform} ${process.arch}`,
        cpus: os.cpus().length,
        packaged: app.isPackaged,
      },
      paths: {
        userData: app.getPath('userData'),
        database: path.join(app.getPath('userData'), 'app.db'),
        storageRoot: getStorageRoot(),
        media: storageDirs().media,
        cache: storageDirs().cache,
        logFile: log.transports.file.getFile().path,
      },
      pipeline: {
        visionBatchSize: config.panelVisionBatchSize,
        panelMaxPx: config.panelMaxPx,
        narrationBatchSize: config.narrationBatchSize,
        ttsWorkers: effectiveTtsWorkers(),
        videoWorkers: performanceProfile().ffmpegSlots,
        yoloConf: chunkerConfig.yoloConf,
        recentWindow: config.recentWindow,
      },
      storage: {
        assetCount: assets.length,
        totalBytes: assets.reduce((sum, a) => sum + a.size, 0),
        byKind: bytesByKind,
        derivedCache: cacheSummary(),
        derivedCacheMaxBytes: DERIVED_CACHE_MAX_BYTES,
      },
    }
  }),

  clearDerivedCache: publicProcedure.mutation(async () => {
    if (listActiveRuns().length > 0) throw new Error('Wait for active video or pipeline work to finish before clearing derived cache')
    return clearDerivedCache()
  }),

  /**
   * The renderer's way into main.log: a packaged build has no DevTools console, so an error that only
   * reaches `console.error` in the page is lost. Fire-and-forget from renderer/lib/report.ts.
   */
  log: publicProcedure
    .input(z.object({ level: z.enum(['error', 'warn', 'info']), message: z.string().max(4000) }))
    .mutation(({ input }) => {
      log[input.level](`[renderer] ${input.message}`)
    }),

  /** Reveals one of the diagnostic paths above in the OS file manager. */
  openPath: publicProcedure
    .input(z.object({ target: z.enum(['userData', 'storageRoot', 'logFile', 'database']) }))
    .mutation(async ({ input }) => {
      const targets = {
        userData: app.getPath('userData'),
        storageRoot: getStorageRoot(),
        logFile: log.transports.file.getFile().path,
        database: path.join(app.getPath('userData'), 'app.db'),
      }
      // showItemInFolder for files (opening app.db in the default handler is
      // never what you want), openPath for directories.
      const target = targets[input.target]
      if (input.target === 'logFile' || input.target === 'database') {
        shell.showItemInFolder(target)
      } else {
        await shell.openPath(target)
      }
      return { opened: target }
    }),

  /** In-app routes main wants the window to open (a new-chapter notification → that series' Chapters tab). */
  navigateEvents: publicProcedure.subscription(() =>
    observable<string>((emit) => {
      const pendingPath = consumePendingNavigation()
      if (pendingPath) emit.next(pendingPath)
      return onNavigate((path) => emit.next(path))
    }),
  ),
})
