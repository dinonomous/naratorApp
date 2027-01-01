import * as settingsRepo from '~/shared/db/repository/appSettings'

/**
 * Settings → Library updates, and the background/tray switches it drives
 * (features/library/background.ts, syncPoller.ts). Stored as '1'/'0' rows in
 * app_settings like every other user-edited preference.
 */
export interface LibraryUpdateSettings {
  /** Periodic chapter check while the app is running (default on). */
  autoCheck: boolean
  /** Closing the window keeps the app in the tray and the poller alive. */
  keepRunning: boolean
  /** Launch hidden when the user signs in (only meaningful with keepRunning). */
  startAtLogin: boolean
  /** Skip background checks while the machine is on battery. */
  pauseOnBattery: boolean
}

const DEFAULTS: LibraryUpdateSettings = { autoCheck: true, keepRunning: false, startAtLogin: false, pauseOnBattery: true }

const KEYS: Record<keyof LibraryUpdateSettings, string> = {
  autoCheck: 'library.autoCheck',
  keepRunning: 'library.keepRunning',
  startAtLogin: 'library.startAtLogin',
  pauseOnBattery: 'library.pauseOnBattery',
}

function readBool(key: keyof LibraryUpdateSettings): boolean {
  const raw = settingsRepo.getSetting(KEYS[key])
  if (raw === '1') return true
  if (raw === '0') return false
  return DEFAULTS[key]
}

export function libraryUpdateSettings(): LibraryUpdateSettings {
  return {
    autoCheck: readBool('autoCheck'),
    keepRunning: readBool('keepRunning'),
    startAtLogin: readBool('startAtLogin'),
    pauseOnBattery: readBool('pauseOnBattery'),
  }
}

export function saveLibraryUpdateSettings(patch: Partial<LibraryUpdateSettings>): LibraryUpdateSettings {
  for (const key of Object.keys(KEYS) as Array<keyof LibraryUpdateSettings>) {
    const value = patch[key]
    if (value !== undefined) settingsRepo.setSetting(KEYS[key], value ? '1' : '0')
  }
  return libraryUpdateSettings()
}
