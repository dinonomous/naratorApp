import fs from 'fs'
import path from 'path'
import { app, Menu, Tray, nativeImage } from 'electron'
import log from '~/core/logger'
import { libraryUpdateSettings, saveLibraryUpdateSettings, type LibraryUpdateSettings } from './pollSettings'

/**
 * Background mode (Settings → Library updates): close-to-tray, tray menu, and
 * launch at login. Start-at-login differs per OS — Electron only implements
 * it on macOS/Windows (app.setLoginItemSettings); Linux uses the freedesktop
 * XDG autostart file (~/.config/autostart), so that path is written here.
 */

let tray: Tray | null = null
let trayFailed = false
let startAtLoginProblem: string | null = null
let openWindow: () => void = () => {}
let checkNow: () => void = () => {}
let quitting = false

/** True while the window may close without ending the app (tray exists to reopen it). */
export function backgroundActive(): boolean {
  return tray !== null
}

/** True once this desktop refused to create a tray (some Linux sessions); stays false before the first try. */
export function trayUnavailable(): boolean {
  return trayFailed
}

/** Why the last attempt to enable start at login did not take effect, if it failed. */
export function startAtLoginUnavailableReason(): string | null {
  return startAtLoginProblem
}

export function isQuitting(): boolean {
  return quitting
}

export function initBackgroundMode(opts: { openWindow: () => void; checkNow: () => void }): void {
  openWindow = opts.openWindow
  checkNow = opts.checkNow
  app.on('before-quit', () => {
    quitting = true
  })
  applyBackgroundSettings()
}

/** Reads the stored switches and makes the OS state match (called at startup and after each Settings change). */
export function applyBackgroundSettings(): void {
  let settings: LibraryUpdateSettings
  try {
    settings = libraryUpdateSettings()
  } catch (err) {
    log.warn('[background] could not read settings:', err)
    return
  }
  if (settings.keepRunning) ensureTray()
  else destroyTray()
  if (trayFailed) {
    // This desktop has no system tray: clear the stored switches so the UI doesn't promise
    // background/login behaviour that cannot run here, and remove any earlier autostart entry.
    if (settings.keepRunning || settings.startAtLogin) saveLibraryUpdateSettings({ keepRunning: false, startAtLogin: false })
    applyStartAtLogin(false)
    return
  }
  // Login only makes sense while the app is allowed to stay hidden in the tray.
  applyStartAtLogin(backgroundActive() && settings.startAtLogin)
}

/** Whether the app was launched to start hidden (login item) rather than by the user. */
export function launchedHidden(): boolean {
  if (process.argv.includes('--hidden')) return true
  if (process.platform === 'darwin') {
    try {
      return app.getLoginItemSettings().wasOpenedAtLogin
    } catch {
      return false
    }
  }
  return false
}

function trayIconPath(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(app.getAppPath(), 'resources', 'icon.png')
}

function ensureTray(): void {
  if (tray) return
  try {
    const image = nativeImage.createFromPath(trayIconPath()).resize({ width: 16, height: 16 })
    if (image.isEmpty()) throw new Error(`tray icon missing or unreadable: ${trayIconPath()}`)
    tray = new Tray(image)
    tray.setToolTip('Narator')
    const menu = Menu.buildFromTemplate([
      { label: 'Open Narator', click: () => openWindow() },
      { label: 'Check for new chapters', click: () => checkNow() },
      { type: 'separator' },
      { label: 'Quit Narator', click: () => app.quit() },
    ])
    tray.setContextMenu(menu)
    tray.on('click', () => openWindow())
    trayFailed = false
  } catch (err) {
    // No tray on this desktop (some Linux sessions): keeping the app alive with no way to
    // reopen it would strand the process, so fall back to normal quit-on-close.
    log.warn('[background] tray unavailable, keeping normal window behaviour:', err)
    tray = null
    trayFailed = true
  }
}

function destroyTray(): void {
  if (!tray) return
  tray.destroy()
  tray = null
}

function setNativeLoginItem(openAtLogin: boolean): void {
  const args = process.platform === 'win32' ? ['--hidden'] : undefined
  app.setLoginItemSettings({ openAtLogin, args })
}

interface LoginItemProblem {
  message: string
  /** True when the OS kept the item registered and just needs the user's approval. */
  keepRegistered: boolean
}

/** Verifies the OS actually accepted the login item; null = on, otherwise what the user needs to know. */
function nativeLoginItemProblem(): LoginItemProblem | null {
  if (process.platform === 'darwin') {
    const status = app.getLoginItemSettings()
    if (status.status === 'enabled') return null
    if (status.status === 'requires-approval') {
      return {
        message: 'Approve Narrator in System Settings → General → Login Items to finish enabling this.',
        keepRegistered: true,
      }
    }
    // Older macOS without the SMAppService status field: trust openAtLogin.
    if (!status.status && status.openAtLogin) return null
    return { message: 'macOS did not register Narrator to start at login.', keepRegistered: false }
  }
  if (process.platform === 'win32') {
    const status = app.getLoginItemSettings({ path: process.execPath, args: ['--hidden'] })
    if (status.openAtLogin && status.executableWillLaunchAtLogin !== false) return null
    return { message: 'Windows did not register Narrator to start at login.', keepRegistered: false }
  }
  return null
}

function applyStartAtLogin(enabled: boolean): void {
  startAtLoginProblem = null
  // Dev launches come from the terminal/nextron; never register those as a startup app.
  if (!app.isPackaged) return
  try {
    if (process.platform === 'linux') {
      writeLinuxAutostart(enabled)
      return
    }
    setNativeLoginItem(enabled)
    if (!enabled) return
    const problem = nativeLoginItemProblem()
    if (!problem) return
    startAtLoginProblem = problem.message
    log.warn(`[background] start at login is not active: ${problem.message}`)
    // Pending approval keeps the item registered and the setting on so the next startup re-checks it.
    if (problem.keepRegistered) return
    saveLibraryUpdateSettings({ startAtLogin: false })
    setNativeLoginItem(false)
  } catch (err) {
    log.warn(`[background] could not ${enabled ? 'enable' : 'disable'} start at login:`, err)
    if (!enabled) return
    startAtLoginProblem = 'Could not register Narrator to start at login.'
    saveLibraryUpdateSettings({ startAtLogin: false })
    try {
      if (process.platform === 'linux') writeLinuxAutostart(false)
      else setNativeLoginItem(false)
    } catch (cleanupErr) {
      log.warn('[background] could not clean up failed start-at-login entry:', cleanupErr)
    }
  }
}

function linuxAutostartFile(): string {
  const configHome = process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config')
  return path.join(configHome, 'autostart', 'narator.desktop')
}

function writeLinuxAutostart(enabled: boolean): void {
  const file = linuxAutostartFile()
  if (!enabled) {
    try {
      fs.unlinkSync(file)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('[background] could not remove autostart file:', err)
    }
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // An AppImage runs from a temporary mount; APPIMAGE is the real file to launch at login.
  const target = process.env.APPIMAGE || process.execPath
  const exec = `"${target.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}" --hidden`
  const entry = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Narator',
    'Comment=Check followed series for new chapters',
    `Exec=${exec}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n')
  fs.writeFileSync(file, entry)
}
