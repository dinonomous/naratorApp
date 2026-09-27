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
import { shutdownWorkerPools } from '~/ml/workerPool'
import { ensurePanelAudio } from '~/features/tts/ttsSynth'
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

// Make sure no worker thread (and its loaded ONNX session) outlives the app.
app.on('before-quit', () => {
  shutdownWorkerPools().catch((err) => log.error('[shutdown] worker pool teardown failed:', err))
})
