import { contextBridge, webUtils } from 'electron'
import { exposeElectronTRPC } from 'electron-trpc/main'

// Exposes the tRPC transport (window.electronTRPC) consumed by ipcLink in the
// renderer. This is the entire IPC surface — typed via the AppRouter.
exposeElectronTRPC()

// A few native helpers that can't go over tRPC because they need the real File
// object (which isn't serializable across the bridge).
contextBridge.exposeInMainWorld('native', {
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
})
