import path from 'path'
import os from 'os'
import { observable } from '@trpc/server/observable'
import { z } from 'zod'
import { app, shell } from 'electron'
import log from 'electron-log/main'
import { router, publicProcedure } from './trpc'
import { config, videoConfig, chunkerConfig, thumbnailConfig } from '~/core/config'
import { getStorageRoot, storageDirs } from '~/shared/storage/paths'
import { listAssets } from '~/shared/storage'

export const systemRouter = router({
  // Request/response.
  ping: publicProcedure
    .input(z.string())
    .query(({ input }) => `${input} World!`),

  /**
   * Read-only diagnostics for the Settings page. Every tuning knob here is
   * env-backed (see main/core/config.ts) and read once at startup, so this reports
   * the *effective* values rather than offering to edit them — editing would
   * mean a restart to take effect. API keys are reported as a boolean only;
   * the values never cross the IPC boundary.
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
      llm: {
        provider: config.defaultLlmProvider,
        narrationModel: config.geminiNarrationModel,
        visionModel: config.geminiVisionModel,
        thinkingLevel: config.geminiNarrationThinkingLevel,
        googleApiKeySet: Boolean(config.googleApiKey),
        openaiFallbackEnabled: config.openaiFallbackEnabled,
        openaiApiKeySet: Boolean(config.openaiApiKey),
        openrouterApiKeySet: Boolean(config.openrouterApiKey),
        thumbnailImageModel: thumbnailConfig.imageModel,
      },
      pipeline: {
        visionBatchSize: config.panelVisionBatchSize,
        panelMaxPx: config.panelMaxPx,
        narrationBatchSize: config.narrationBatchSize,
        ttsWorkers: config.ttsParallelWorkers,
        ttsVoiceBase: config.ttsVoiceBase,
        ttsVoiceTension: config.ttsVoiceTension,
        videoWorkers: videoConfig.parallelRenders,
        yoloConf: chunkerConfig.yoloConf,
        recentWindow: config.recentWindow,
      },
      storage: {
        assetCount: assets.length,
        totalBytes: assets.reduce((sum, a) => sum + a.size, 0),
        byKind: bytesByKind,
      },
    }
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

  // Streaming subscription — the pattern for LLM tokens, agent steps, and
  // ffmpeg/model progress. Subscribing starts the stream; emit.complete() ends it.
  demoStream: publicProcedure.subscription(() =>
    observable<string>((emit) => {
      let n = 0
      const timer = setInterval(() => {
        n += 1
        emit.next(`token ${n}`)
        if (n >= 5) {
          emit.next('[done]')
          clearInterval(timer)
          emit.complete()
        }
      }, 300)
      return () => clearInterval(timer)
    }),
  ),
})
