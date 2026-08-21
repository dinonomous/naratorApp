import path from 'path'
import fs from 'fs'
import { app } from 'electron'
import Store from 'electron-store'

/**
 * Resolves and manages the on-disk storage layout. The library root defaults to
 * `userData/storage` but is persisted in electron-store so it can be relocated
 * later (e.g. to another drive) without breaking stored references — assets are
 * recorded with paths relative to this root.
 */
const settings = new Store<{ storageRoot?: string }>({ name: 'settings' })

export type AssetKind = 'image' | 'audio' | 'video' | 'file'

export function getStorageRoot(): string {
  return settings.get('storageRoot') ?? path.join(app.getPath('userData'), 'storage')
}

export function setStorageRoot(dir: string): void {
  settings.set('storageRoot', dir)
  ensureDirs()
}

export function storageDirs() {
  const root = getStorageRoot()
  return {
    root,
    media: path.join(root, 'media'), // originals (persist + back up)
    cache: path.join(root, 'cache'), // derived: thumbnails, transcodes (regenerable)
    tmp: path.join(root, 'tmp'), // scratch (cleared on startup)
  }
}

export function ensureDirs(): void {
  const d = storageDirs()
  for (const dir of [d.media, d.cache, d.tmp]) {
    fs.mkdirSync(dir, { recursive: true })
  }
}

export function kindFromMime(mime: string): AssetKind {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('audio/')) return 'audio'
  if (mime.startsWith('video/')) return 'video'
  return 'file'
}

/** id-sharded relative path, e.g. `media/video/a1/b2/<id>.mp4`, to avoid huge flat dirs. */
export function relPathFor(id: string, kind: AssetKind, ext: string): string {
  return path.join('media', kind, id.slice(0, 2), id.slice(2, 4), `${id}${ext}`)
}

export function absFromRel(relPath: string): string {
  return path.join(getStorageRoot(), relPath)
}
