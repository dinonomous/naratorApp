import {
  screen,
  BrowserWindow,
  BrowserWindowConstructorOptions,
  Rectangle,
} from 'electron'
import Store from 'electron-store'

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
      // electron-trpc's preload bridge needs a non-sandboxed preload. The
      // renderer stays isolated (contextIsolation) and without Node access.
      sandbox: false,
      ...options.webPreferences,
    },
  })

  win.on('close', saveState)

  // The preload hands every page in this window the whole tRPC surface (delete
  // files, import any path, open folders). So nothing but the app may load here:
  // no popups — a child window inherits the preload — and no navigation off
  // the app's own origin. In-app routing is pushState and never fires this.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    // Not `.origin`: it is "null" for every custom scheme, so app:// (the packaged
    // build) would compare equal to file:// or any other non-http URL.
    const to = new URL(url)
    const from = new URL(win.webContents.getURL())
    if (to.protocol !== from.protocol || to.host !== from.host) event.preventDefault()
  })

  return win
}
