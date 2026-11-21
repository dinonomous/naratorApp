import path from 'path'
import fs from 'fs'

/**
 * Resolves and manages the on-disk storage layout. Assets are recorded with paths
 * relative to the root, so the root can be relocated without breaking references.
 *
 * Electron-free on purpose: where the root IS comes from `configureStorageRoot()`
 * (electronRoot.ts binds `userData/storage` at startup), so the asset code on top
 * of this runs under plain node in tools/checks.
 */
let resolveRoot: () => string = () => {
  throw new Error('storage root not configured: call configureStorageRoot() first')
}

export function configureStorageRoot(resolve: () => string): void {
  resolveRoot = resolve
}

export type AssetKind = 'image' | 'audio' | 'video' | 'file'

export function getStorageRoot(): string {
  return resolveRoot()
}

export function storageDirs() {
  const root = getStorageRoot()
  return {
    root,
    media: path.join(root, 'media'), // originals (persist + back up)
    cache: path.join(root, 'cache'), // derived: thumbnails, transcodes (regenerable)
    tmp: path.join(root, 'tmp'), // scratch (cleared on startup)
    voice: path.join(root, 'voice'), // panel audio from a billed voice: kept, since re-voicing it costs money
  }
}

export function ensureDirs(): void {
  const d = storageDirs()
  for (const dir of [d.media, d.cache, d.tmp, d.voice]) {
    fs.mkdirSync(dir, { recursive: true })
  }
}

/**
 * Every place a panel's wav may sit: scratch for a free voice, `voice/` for a billed one (features/tts/ttsSynth.ts
 * picks). Here, not in tts, so code that deletes panels (shared/media, library) can reach both.
 */
export function panelAudioFiles(panelId: number): { scratch: string; kept: string } {
  const d = storageDirs()
  return { scratch: path.join(d.tmp, `panel-${panelId}.wav`), kept: path.join(d.voice, `panel-${panelId}.wav`) }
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
