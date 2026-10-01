import path from 'path'
import { app } from 'electron'
import Store from 'electron-store'
import { configureStorageRoot } from './paths'

/**
 * The library root: `userData/storage`, unless electron-store holds an override
 * (nothing writes one today; the hook is what lets it be relocated to another
 * drive later). Called once from main.ts, before any storage use.
 */
export function bindElectronStorageRoot(): void {
  let settings: Store<{ storageRoot?: string }> | undefined
  configureStorageRoot(() => {
    // Built on first use, not at import: by then userData has its final (dev) path.
    settings ??= new Store<{ storageRoot?: string }>({ name: 'settings' })
    return settings.get('storageRoot') ?? path.join(app.getPath('userData'), 'storage')
  })
}
