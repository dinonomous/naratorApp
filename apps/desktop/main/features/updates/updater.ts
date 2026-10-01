import { EventEmitter } from 'node:events'
import { app, shell } from 'electron'
import { autoUpdater } from 'electron-updater'
import log from '~/core/logger'
import { UPDATES_MAC_AUTO, WEB_URL } from '~/core/config'
import { installRefusal, statusForAvailable, type UpdateStatus } from './status'

/**
 * App self-update from the R2 feed baked in at build time (electron-builder.yml `publish`).
 * Packaged builds only; dev never checks. What a user can do next is in status.ts.
 */

const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

let status: UpdateStatus = { state: 'idle' }
const bus = new EventEmitter()
let pipelineBusy: () => boolean = () => false

function set(next: UpdateStatus): void {
  status = next
  bus.emit('change', status)
}

export function getUpdateStatus(): UpdateStatus {
  return status
}

export function onUpdateChange(listener: (status: UpdateStatus) => void): () => void {
  bus.on('change', listener)
  return () => bus.off('change', listener)
}

/** Called once from main.ts. `isBusy` is injected because features may not import pipeline/. */
export function initUpdater(opts: { isBusy: () => boolean }): void {
  if (!app.isPackaged) return
  pipelineBusy = opts.isBusy
  autoUpdater.logger = log
  autoUpdater.autoDownload = process.platform !== 'darwin' || UPDATES_MAC_AUTO

  autoUpdater.on('checking-for-update', () => {
    if (status.state === 'idle' || status.state === 'error') set({ state: 'checking' })
  })
  autoUpdater.on('update-not-available', () => set({ state: 'idle' }))
  autoUpdater.on('update-available', (info) => set(statusForAvailable(info.version, process.platform, UPDATES_MAC_AUTO)))
  autoUpdater.on('download-progress', (p) => {
    if (status.state === 'downloading') set({ ...status, percent: Math.round(p.percent) })
  })
  autoUpdater.on('update-downloaded', (info) => set({ state: 'ready', version: info.version }))
  autoUpdater.on('error', (err) => {
    log.warn('[updates] check or download failed:', err?.message ?? err)
    // A failed background check (offline, feed down) must not undo a finished download.
    if (status.state !== 'ready') set({ state: 'error', message: err?.message ?? String(err) })
  })

  setTimeout(checkForUpdates, 10_000).unref()
  setInterval(checkForUpdates, CHECK_EVERY_MS).unref()
}

export function checkForUpdates(): void {
  if (!app.isPackaged || status.state === 'downloading' || status.state === 'ready') return
  autoUpdater.checkForUpdates().catch((err) => log.warn('[updates] check failed:', err?.message ?? err))
}

export function installUpdate(): { ok: boolean; message?: string } {
  const refusal = installRefusal(status, pipelineBusy())
  if (refusal) return { ok: false, message: refusal }
  // Starts the installer, then app.quit(): main.ts's guarded before-quit still tears down pools first.
  autoUpdater.quitAndInstall()
  return { ok: true }
}

/** Fixed to the web download page: the renderer never supplies a URL. */
export function openDownloadPage(): void {
  void shell.openExternal(`${WEB_URL}/download`)
}
