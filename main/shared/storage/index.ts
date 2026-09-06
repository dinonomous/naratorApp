import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { randomUUID } from 'crypto'
import { lookup as mimeLookup } from 'mime-types'
import { eq } from 'drizzle-orm'
import { getDb } from '../db'
import { assets, type Asset } from '../db/schema'
import { deleteMusicAnalysis } from '../db/repository/musicAnalysis'
import type { AssetOrigin } from '../db/schema'
import log from '~/core/logger'
import {
  absFromRel,
  ensureDirs,
  kindFromMime,
  relPathFor,
  storageDirs,
} from './paths'

/** Ensures the storage tree exists and clears leftover scratch files. Call once on startup. */
export async function initStorage(): Promise<void> {
  ensureDirs()
  cleanupTmp()

  // Safety-net cleanup, not load-bearing — never let it block startup.
  try {
    const { sweepOrphanedAssets } = await import('./lifecycle')
    const { deleted } = await sweepOrphanedAssets()
    if (deleted > 0) log.info(`[storage] swept ${deleted} orphaned asset(s) on startup`)
  } catch (err) {
    log.error('[storage] orphan sweep failed (non-fatal):', err)
  }
}

/**
 * Imports a file from an arbitrary source path into the managed library:
 * copies the bytes in (atomically), records metadata in the DB, and returns the row.
 * The renderer should pass a path (from a dialog or `webUtils.getPathForFile`) — never bytes.
 *
 * `origin` defaults to `import` because that is the safe direction: an asset
 * wrongly marked `import` merely lingers, while one wrongly marked `generated`
 * is deleted by the orphan sweep the moment nothing references it. Pipeline
 * outputs pass `generated` explicitly (see `replaceAsset`).
 */
export async function importFile(sourcePath: string, origin: AssetOrigin = 'import'): Promise<Asset> {
  const stat = await fsp.stat(sourcePath)
  if (!stat.isFile()) throw new Error(`Not a file: ${sourcePath}`)

  const id = randomUUID()
  const ext = path.extname(sourcePath).toLowerCase()
  const mime = mimeLookup(sourcePath) || 'application/octet-stream'
  const kind = kindFromMime(mime)
  const relPath = relPathFor(id, kind, ext)
  const abs = absFromRel(relPath)

  await fsp.mkdir(path.dirname(abs), { recursive: true })
  // Write to a temp sibling then rename — an atomic op, so a crash never leaves
  // a half-written file that looks complete.
  const partial = `${abs}.part`
  await fsp.copyFile(sourcePath, partial)
  await fsp.rename(partial, abs)

  return getDb()
    .insert(assets)
    .values({
      id,
      kind,
      mime,
      size: stat.size,
      relPath,
      origin,
      originalName: path.basename(sourcePath),
    })
    .returning()
    .get()
}

export function getAsset(id: string): Asset | undefined {
  return getDb().select().from(assets).where(eq(assets.id, id)).get()
}

export function listAssets(): Asset[] {
  return getDb().select().from(assets).all()
}

/** Absolute path for an asset id (used by the media:// protocol and backend processing). */
export function resolvePath(id: string): string | null {
  const asset = getAsset(id)
  return asset ? absFromRel(asset.relPath) : null
}

export async function deleteAsset(id: string): Promise<boolean> {
  const asset = getAsset(id)
  if (!asset) return false
  // Derived rows die with the file: `music_analysis` holds an FK, so leaving it
  // would make deleting a measured track fail on a constraint.
  deleteMusicAnalysis(id)
  getDb().delete(assets).where(eq(assets.id, id)).run()
  await fsp.rm(absFromRel(asset.relPath), { force: true })
  return true
}

/** Returns a unique path inside the scratch dir; the caller writes to it. */
export function tmpFile(ext = ''): string {
  return path.join(storageDirs().tmp, `${randomUUID()}${ext}`)
}

export function cleanupTmp(): void {
  const { tmp } = storageDirs()
  try {
    for (const name of fs.readdirSync(tmp)) {
      fs.rmSync(path.join(tmp, name), { recursive: true, force: true })
    }
  } catch {
    // tmp dir may not exist yet — ensureDirs() will create it.
  }
}
