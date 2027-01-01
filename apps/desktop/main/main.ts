import path from 'path'
import { app, dialog, session, type BrowserWindow } from 'electron'
// First on purpose: a --smoke run must redirect userData before config.ts reads it.
import { SMOKE } from '~/core/smokeMode'
import unhandled from 'electron-unhandled'
import { createIPCHandler } from 'electron-trpc/main'
import log from '~/core/logger'
import { createWindow } from '~/core/window'
import { serveAppDirectory } from '~/core/serve'
import { runSmoke } from '~/core/smoke'
import { initDatabase } from '~/shared/db'
import { resumeSeriesJobs } from '~/pipeline/seriesJob'
import { reclaimOrphanedRunningJobs } from '~/shared/db/repository/jobs'
import { reclaimInterruptedRenders } from '~/shared/db/repository/chapterRanges'
import { reclaimInterruptedRecaps } from '~/shared/db/repository/series'
import { reclaimInterruptedShortRenders } from '~/shared/db/repository/shorts'
import { reclaimInterruptedUploads } from '~/shared/db/repository/publishing'
import { reclaimInterruptedPublications } from '~/shared/db/repository/connectors'
import { resumeUploadQueue } from '~/features/publishing/queue'
import { initStorage } from '~/shared/storage/lifecycle'
import { startMediaServer } from '~/shared/storage/server'
import { bindElectronStorageRoot } from '~/shared/storage/electronRoot'
import { setModelSource, shutdownWorkerPools } from '~/ml/workerPool'
import { killAllFfmpeg } from '~/shared/media/ffmpeg'
import { ensurePanelAudio } from '~/features/tts/ttsSynth'
import { cleanedPanelCachedFile, cleanedPanelRaw } from '~/features/cleaning/clean'
import { startStallWatch } from '~/core/stallWatch'
import { requireAccountForPaidCall, restoreSession, onAccountChange } from '~/features/account/session'
import { flush as flushTelemetry, track } from '~/features/account/telemetry'
import { initModelStore, resolveModelSource } from '~/features/models/store'
import { initUpdater } from '~/features/updates/updater'
import { findActiveRunForChapter, listActiveRuns } from '~/pipeline/jobRunner'
import { savedPerformanceMode, setAccountGate } from '~/shared/settings'
import { setPerformanceMode } from '~/shared/settings/performance'
import { setChapterImageImportGate } from '~/shared/media/chapterImageImport'
import { setNarrationEditGate } from '~/features/narration/editing/activity'
import { TRPCError } from '@trpc/server'
import { appRouter } from '~/trpc/router'
import { setCaller as setMcpCaller } from '~/mcp/tool'
import { isEnabled as isMcpEnabled, startAgentServer, stopAgentServer } from '~/mcp/server'
import { upgradeStopHook } from '~/mcp/connect'
import { WEBTOONS_REFERER } from '~/features/sources/shared/imageHeaders'
import { initSeriesPoller, runDueChecks } from '~/features/library/syncPoller'
import { backgroundActive, initBackgroundMode, isQuitting, launchedHidden } from '~/features/library/background'

const isProd = process.env.NODE_ENV === 'production'

// Catch uncaught exceptions & unhandled rejections: always log them, and in a
// packaged build show the user a dialog instead of failing silently.
unhandled({
  logger: (error) => log.error(error),
  showDialog: app.isPackaged,
})

if (isProd) {
  serveAppDirectory('app')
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
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['*://webtoon-phinf.pstatic.net/*'] }, (details, callback) => {
    details.requestHeaders['Referer'] = WEBTOONS_REFERER
    callback({ requestHeaders: details.requestHeaders })
  })
}

/**
 * The renderer asks for no device or browser permission (no camera, clipboard, notifications,
 * geolocation), so every request is refused. Fullscreen is the exception: a <video controls>
 * fullscreen button asks for it.
 */
function denyPermissions(): void {
  const allowed = (permission: string) => permission === 'fullscreen'
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (!allowed(permission)) log.warn(`[security] denied permission request: ${permission}`)
    callback(allowed(permission))
  })
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed(permission))
}

bindElectronStorageRoot()

// One Narrator per user data dir: a login-launched instance hands off to the running one.
if (!app.requestSingleInstanceLock()) app.quit()

let startupError: unknown = null
let mainWindow: BrowserWindow | null = null
let ipcHandler: ReturnType<typeof createIPCHandler> | null = null
let windowReady = false
let showRequested = false
let startHidden = false
let deferredResume = false
let sessionRestored = false

/** A hidden login launch must not run pipelines or uploads; resume them once the window first opens. */
function resumeDeferredStartupWork(): void {
  if (!deferredResume || !sessionRestored || !mainWindow || mainWindow.isDestroyed()) return
  deferredResume = false
  resumeUploadQueue()
  resumeSeriesJobs()
}

function requestMainWindow(): void {
  if (!windowReady) {
    showRequested = true
    return
  }
  showRequested = false
  void openMainWindow().catch((err) => log.error('[window] could not open the main window:', err))
}

async function openMainWindow(): Promise<BrowserWindow> {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
    resumeDeferredStartupWork()
    return mainWindow
  }
  const win = createWindow('main', {
    width: 1000,
    height: 600,
    show: !SMOKE,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
    },
  })
  mainWindow = win
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  ipcHandler!.attachWindow(win)

  if (isProd) {
    await win.loadURL('app://./home')
  } else {
    const port = process.argv[2]
    await win.loadURL(`http://localhost:${port}/home`)
    if (!SMOKE) win.webContents.openDevTools()
  }
  resumeDeferredStartupWork()
  return win
}

app.on('second-instance', () => requestMainWindow())

;(async () => {
  if (!app.hasSingleInstanceLock()) return
  await app.whenReady()
  ipcHandler = createIPCHandler({ router: appRouter, windows: [] })
  startStallWatch()
  log.info(
    `[startup] Narrator ${app.getVersion()} electron=${process.versions.electron} ${process.platform}/${process.arch} ` +
      `packaged=${app.isPackaged} smoke=${SMOKE} userData=${app.getPath('userData')} log=${log.transports.file.getFile().path}`,
  )
  patchWebtoonsCdnReferer()
  denyPermissions()

  try {
    initDatabase()
    // Before any render or inference can start: ffmpeg and the GPU queue read it per process.
    setPerformanceMode(savedPerformanceMode())
    // Must run before anything reads stage status: rows left `running` by a
    // previous process can never finish, and would otherwise show as live work
    // forever. Ordered after migrate() so the column set is current.
    const reclaimed = reclaimOrphanedRunningJobs()
    if (reclaimed > 0) log.info(`[startup] reclaimed ${reclaimed} interrupted job(s)`)
    const renders = reclaimInterruptedRenders()
    if (renders > 0) log.info(`[startup] marked ${renders} interrupted range render(s) failed`)
    const recaps = reclaimInterruptedRecaps()
    if (recaps > 0) log.info(`[startup] marked ${recaps} interrupted full recap render(s) failed`)
    const shortRenders = reclaimInterruptedShortRenders()
    if (shortRenders > 0) log.info(`[startup] marked ${shortRenders} interrupted short render(s) failed`)
    const interruptedUploads = reclaimInterruptedUploads()
    if (interruptedUploads > 0) log.info(`[startup] marked ${interruptedUploads} interrupted upload(s) failed`)
    reclaimInterruptedPublications()
    // Background/tray mode first: it decides whether this launch starts hidden, which in turn
    // decides whether queued uploads and series jobs may resume below.
    if (!SMOKE) {
      initBackgroundMode({
        openWindow: () => requestMainWindow(),
        checkNow: () => void runDueChecks(true).catch((err) => log.warn('[sync] check now failed:', err)),
      })
      initSeriesPoller({ openWindow: () => requestMainWindow() })
    }
    startHidden = !SMOKE && !showRequested && launchedHidden() && backgroundActive()
    await initStorage()
    await startMediaServer({
      panelAudio: (panelId) => ensurePanelAudio(panelId),
      panelClean: (panel, opts) => cleanedPanelCachedFile(panel, opts),
    })
    // Resume any uploads left queued (interrupted in-flight ones were marked failed above) on a
    // visible launch only — a hidden login start must not run background pipeline/upload work.
    if (startHidden) deferredResume = true
    else resumeUploadQueue()
    // A re-import discards geometry-dependent work, so it must not race a
    // pipeline run that is reading or writing those same pixels.
    setChapterImageImportGate(({ seriesSlug, chapterNumber }) => {
      const active = findActiveRunForChapter(seriesSlug, chapterNumber)
      if (active) throw new Error(`Cancel the active ${active.lastStage ?? 'pipeline'} run before replacing this chapter image`)
    })
    setNarrationEditGate((seriesSlug) => {
      const active = listActiveRuns().find((run) => run.seriesSlug === seriesSlug)
      if (active)
        throw new TRPCError({
          code: 'CONFLICT',
          message: `Cancel the active ${active.lastStage ?? 'pipeline'} run before editing its narration`,
        })
    })
    setAccountGate(requireAccountForPaidCall)
    setModelSource(resolveModelSource)
    initModelStore()
    if (!SMOKE) initUpdater({ isBusy: () => listActiveRuns().length > 0 })
    // The agent server's tools call the same procedures the window does.
    setMcpCaller(appRouter.createCaller({}))
    if (!SMOKE && isMcpEnabled()) upgradeStopHook()
    if (!SMOKE && isMcpEnabled()) void startAgentServer().catch((err) => log.error('[startup] agent server failed to start:', err))
    track('app_started', { appVersion: app.getVersion(), platform: process.platform, arch: process.arch })
    // Flush on every sign-in (including the restore below) and every 5 minutes; unref so it never holds the app open on its own.
    onAccountChange((status) => {
      if (status.state === 'signed_in') void flushTelemetry()
    })
    setInterval(() => void flushTelemetry(), 5 * 60 * 1000).unref()
    // Not awaited: the window must not wait on the network. Failure leaves
    // the account in `signed_out`/`offline`, which the renderer already shows.
    // Resume series jobs once the session is known, so a signed-in app does not pause them for 'sign-in needed'.
    void restoreSession()
      .catch((err) => log.error('[startup] account session restore failed:', err))
      .then(() => {
        sessionRestored = true
        if (!deferredResume) resumeSeriesJobs()
        else resumeDeferredStartupWork()
      })
  } catch (err) {
    startupError = err
    startHidden = false
    // Don't die silently — a native-module / migration failure is fatal to the
    // backend, so log it clearly. The window still opens so the failure is visible.
    log.error('[startup] backend initialization failed:', err)
    // The window still opens, but every call into a dead backend would fail with no explanation.
    if (app.isPackaged && !SMOKE) {
      dialog.showErrorBox(
        'Narrator could not start',
        `${err instanceof Error ? err.message : String(err)}\n\nThe log file has the details: ${log.transports.file.getFile().path}`,
      )
    }
  }

  windowReady = true
  // Background mode + a login launch start with no window in RAM; the tray or a second launch opens it.
  // A show request that arrived during startup still counts.
  if (startHidden && !showRequested) {
    log.info('[startup] started hidden in the background')
  } else {
    showRequested = false
    const win = await openMainWindow()
    if (SMOKE) await runSmoke(win, startupError, cleanedPanelRaw)
  }
  // Registered only after the startup decision: macOS emits activate during launch, which must
  // not override a hidden start at login. Later Dock clicks still reach this handler.
  app.on('activate', () => requestMainWindow())
})()

app.on('window-all-closed', () => {
  // Background mode (tray) keeps the app alive so the poller can keep checking; otherwise quit as before.
  if (isQuitting() || !backgroundActive()) app.quit()
})

app.on('child-process-gone', (_e, d) => log.error(`[process] ${d.type} process gone: ${d.reason} (exit ${d.exitCode})`))

// One quit pass: best-effort telemetry flush (capped so a slow network never hangs
// quit) alongside worker-pool teardown, so no ONNX worker outlives the app. The
// guard matters: app.quit() below re-fires before-quit, which must not tear down twice.
let quitting = false
app.on('before-quit', (event) => {
  if (quitting) return
  quitting = true
  event.preventDefault()
  log.info(`[shutdown] quitting; ${listActiveRuns().length} run(s) in flight`)
  killAllFfmpeg()
  void stopAgentServer()
  const flushCapped = Promise.race([flushTelemetry(), new Promise((resolve) => setTimeout(resolve, 3000))])
  Promise.allSettled([
    flushCapped.catch((err) => log.warn('[shutdown] telemetry flush failed:', err)),
    shutdownWorkerPools().catch((err) => log.error('[shutdown] worker pool teardown failed:', err)),
  ]).finally(() => app.quit())
})
