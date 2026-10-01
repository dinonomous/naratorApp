import {
  screen,
  BrowserWindow,
  BrowserWindowConstructorOptions,
  Rectangle,
} from 'electron'
import Store from 'electron-store'
import path from 'path'
import log from './logger'

interface WindowState {
  x?: number
  y?: number
  width: number
  height: number
}

export const createWindow = (
  windowName: string,
  options: BrowserWindowConstructorOptions,
): BrowserWindow => {
  const key = 'window-state'
  const name = `window-state-${windowName}`
  const store = new Store<{ [key: string]: WindowState }>({ name })
  const defaultSize: WindowState = {
    width: options.width ?? 1000,
    height: options.height ?? 600,
  }
  let state: WindowState = defaultSize

  const restore = (): WindowState => store.get(key, defaultSize)

  const getCurrentPosition = (): WindowState => {
    const position = win.getPosition()
    const size = win.getSize()
    return {
      x: position[0],
      y: position[1],
      width: size[0],
      height: size[1],
    }
  }

  const windowWithinBounds = (windowState: WindowState, bounds: Rectangle) => {
    if (windowState.x === undefined || windowState.y === undefined) {
      return false
    }
    return (
      windowState.x >= bounds.x &&
      windowState.y >= bounds.y &&
      windowState.x + windowState.width <= bounds.x + bounds.width &&
      windowState.y + windowState.height <= bounds.y + bounds.height
    )
  }

  const resetToDefaults = (): WindowState => {
    const bounds = screen.getPrimaryDisplay().bounds
    return {
      ...defaultSize,
      x: (bounds.width - defaultSize.width) / 2,
      y: (bounds.height - defaultSize.height) / 2,
    }
  }

  const ensureVisibleOnSomeDisplay = (windowState: WindowState): WindowState => {
    const visible = screen.getAllDisplays().some((display) => {
      return windowWithinBounds(windowState, display.bounds)
    })
    if (!visible) {
      // Window is partially or fully not visible now.
      // Reset it to safe defaults.
      return resetToDefaults()
    }
    return windowState
  }

  const saveState = () => {
    if (!win.isMinimized() && !win.isMaximized()) {
      Object.assign(state, getCurrentPosition())
    }
    store.set(key, state)
  }

  state = ensureVisibleOnSomeDisplay(restore())

  const win = new BrowserWindow({
    ...state,
    ...options,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // The preload is bundled down to `require('electron')` alone (electron-trpc
      // included), so it runs sandboxed. Never import a Node builtin into main/preload.ts:
      // nextron keeps builtins external, and a sandboxed preload cannot load them.
      sandbox: true,
      ...options.webPreferences,
    },
  })

  win.on('close', saveState)

  // Beta audit trail: what the page itself reports (a packaged build has no DevTools console), and the
  // ways a window dies without any code of ours running.
  const wc = win.webContents
  wc.on('console-message', ({ level, message, lineNumber, sourceId }) => {
    if (level !== 'error' && level !== 'warning') return
    log[level === 'error' ? 'error' : 'warn'](`[renderer console] ${message.slice(0, 2000)} (${path.basename(sourceId)}:${lineNumber})`)
  })
  wc.on('render-process-gone', (_e, d) => log.error(`[window] renderer process gone: ${d.reason} (exit ${d.exitCode})`))
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3) log.error(`[window] page failed to load: ${desc} (${code}) ${url}`) // -3 = aborted by a newer navigation
  })
  win.on('unresponsive', () => log.warn('[window] unresponsive'))
  win.on('responsive', () => log.info('[window] responsive again'))

  // The preload hands every page in this window the whole tRPC surface (delete
  // files, import any path, open folders). So nothing but the app may load here:
  // no popups — a child window inherits the preload — and no navigation off
  // the app's own origin. In-app routing is pushState and never fires this.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => {
    // Not `.origin`: it is "null" for every custom scheme, so app:// (the packaged
    // build) would compare equal to file:// or any other non-http URL.
    const to = new URL(event.url)
    const from = new URL(win.webContents.getURL())
    if (to.protocol !== from.protocol || to.host !== from.host) event.preventDefault()
  })

  return win
}
