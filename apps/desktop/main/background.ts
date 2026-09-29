import path from 'path'
import { app, session } from 'electron'
import serve from 'electron-serve'
import unhandled from 'electron-unhandled'
import { createIPCHandler } from 'electron-trpc/main'
import log from '~/core/logger'
import { createWindow } from '~/core/window'
import { initDatabase } from '~/shared/db'
import { reclaimOrphanedRunningJobs } from '~/shared/db/repository/jobs'
import { initStorage } from '~/shared/storage/lifecycle'
import { startMediaServer } from '~/shared/storage/server'
import { setModelSource, shutdownWorkerPools } from '~/ml/workerPool'
import { ensurePanelAudio } from '~/features/tts/ttsSynth'
import { requireAccountForPaidCall, restoreSession, onAccountChange } from '~/features/account/session'
import { flush as flushTelemetry, track } from '~/features/account/telemetry'
import { initModelStore, resolveModelSource } from '~/features/models/store'
import { setAccountGate } from '~/shared/settings'
import { appRouter } from '~/trpc/router'

const isProd = process.env.NODE_ENV === 'production'

// Catch uncaught exceptions & unhandled rejections: always log them, and in a
// packaged build show the user a dialog instead of failing silently.
unhandled({
  logger: (error) => log.error(error),
  showDialog: app.isPackaged,
})

if (isProd) {
  serve({ directory: 'app' })
} else {
  app.setPath('userData', `${app.getPath('userData')} (development)`)
}

/**
 * webtoons.com's CDN (`webtoon-phinf.pstatic.net`) hotlink-protects every image
 * variant behind an exact `Referer: https://www.webtoons.com/` check — verified
 * live, a bare `<img src>` request (no referer, or the app's own origin as
 * referer) gets a 403 regardless of the `?type=` query variant. Rewriting the
 * header at the session level fixes every `<img>` tag pointing at that CDN
 * app-wide, rather than patching each place a cover/thumbnail is rendered.
 */
function patchWebtoonsCdnReferer(): void {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['*://webtoon-phinf.pstatic.net/*'] },
    (details, callback) => {
      details.requestHeaders['Referer'] = 'https://www.webtoons.com/'
      callback({ requestHeaders: details.requestHeaders })
    },
  )
}

;(async () => {
  await app.whenReady()
  patchWebtoonsCdnReferer()

  try {
    initDatabase()
    // Must run before anything reads stage status: rows left `running` by a
    // previous process can never finish, and would otherwise show as live work
    // forever. Ordered after migrate() so the column set is current.
    const reclaimed = reclaimOrphanedRunningJobs()
    if (reclaimed > 0) log.info(`[startup] reclaimed ${reclaimed} interrupted job(s)`)
    await initStorage()
    await startMediaServer({ panelAudio: (panelId) => ensurePanelAudio(panelId) })
    setAccountGate(requireAccountForPaidCall)
    setModelSource(resolveModelSource)
    initModelStore()
    track('app_started', { appVersion: app.getVersion(), platform: process.platform, arch: process.arch })
    // Flush on every sign-in (including the restore below) and every 5 minutes; unref so it never holds the app open on its own.
    onAccountChange((status) => {
      if (status.state === 'signed_in') void flushTelemetry()
    })
    setInterval(() => void flushTelemetry(), 5 * 60 * 1000).unref()
    // Not awaited: the window must not wait on the network. Failure leaves
    // the account in `signed_out`/`offline`, which the renderer already shows.
    void restoreSession().catch((err) => log.error('[startup] account session restore failed:', err))
  } catch (err) {
    // Don't die silently — a native-module / migration failure is fatal to the
    // backend, so log it clearly. The window still opens so the failure is visible.
    log.error('[startup] backend initialization failed:', err)
  }

  const mainWindow = createWindow('main', {
    width: 1000,
    height: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
    },
  })

  // Attach the tRPC router to this window's IPC transport.
  createIPCHandler({ router: appRouter, windows: [mainWindow] })

  if (isProd) {
    await mainWindow.loadURL('app://./home')
  } else {
    const port = process.argv[2]
    await mainWindow.loadURL(`http://localhost:${port}/home`)
    mainWindow.webContents.openDevTools()
  }
})()

app.on('window-all-closed', () => {
  app.quit()
})

// One quit pass: best-effort telemetry flush (capped so a slow network never hangs
// quit) alongside worker-pool teardown, so no ONNX worker outlives the app. The
// guard matters: app.quit() below re-fires before-quit, which must not tear down twice.
let quitting = false
app.on('before-quit', (event) => {
  if (quitting) return
  quitting = true
  event.preventDefault()
  const flushCapped = Promise.race([flushTelemetry(), new Promise((resolve) => setTimeout(resolve, 3000))])
  Promise.allSettled([
    flushCapped.catch((err) => log.warn('[shutdown] telemetry flush failed:', err)),
    shutdownWorkerPools().catch((err) => log.error('[shutdown] worker pool teardown failed:', err)),
  ]).finally(() => app.quit())
})
