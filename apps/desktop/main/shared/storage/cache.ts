import fs from 'fs/promises'
import path from 'path'
import * as cacheRepo from '../db/repository/cacheEntries'
import { storageDirs } from './paths'
import { selectCacheEvictions } from './cachePolicy'

export type CacheKind = 'clean-panel' | 'panel-crop' | 'preview' | 'thumbnail' | 'chapter-band'

/** The cache folder each kind is written under, so a file found on disk is booked under its real kind. */
const KIND_BY_DIR: Record<string, CacheKind> = {
  clean: 'clean-panel',
  panels: 'panel-crop',
  'preview-bands': 'preview',
  thumbs: 'thumbnail',
  'chapter-bands': 'chapter-band',
}

const DAY_MS = 24 * 60 * 60 * 1000
let maintenanceTimer: NodeJS.Timeout | undefined

/** Kept electron-free so storage lifecycle checks can exercise it under node. */
export const DERIVED_CACHE_MAX_BYTES = Number(process.env.DERIVED_CACHE_MAX_BYTES) || 1024 * 1024 * 1024
export const DERIVED_CACHE_MAX_IDLE_DAYS = Number(process.env.DERIVED_CACHE_MAX_IDLE_DAYS) || 30

function relPath(file: string): string | null {
  const relative = path.relative(storageDirs().cache, file)
  return relative && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) ? relative : null
}

/** Records a completed cache file or refreshes its real last-use time. */
export async function noteCacheFile(file: string, kind: CacheKind): Promise<void> {
  const rel = relPath(file)
  if (!rel) return
  try {
    const stat = await fs.stat(file)
    if (!stat.isFile()) return
    const now = Date.now()
    cacheRepo.upsert({ relPath: rel, kind, size: stat.size, createdAtMs: Math.floor(stat.birthtimeMs || now), lastAccessedAtMs: now })
    // Do not make a gallery request wait for a directory walk, but do enforce
    // the ceiling shortly after a newly-created derived file lands.
    if (!maintenanceTimer) {
      maintenanceTimer = setTimeout(() => {
        maintenanceTimer = undefined
        void reconcileDerivedCache()
      }, 5_000)
      maintenanceTimer.unref()
    }
  } catch {
    // A cache race is never allowed to break a preview or a render.
  }
}

/** Drops stale rows, discovers old untracked cache files, then enforces policy. */
export async function reconcileDerivedCache(): Promise<{ deleted: number; bytes: number }> {
  const root = storageDirs().cache
  const tracked = new Map(cacheRepo.listAll().map((entry) => [entry.relPath, entry]))
  const files: Array<{ relPath: string; size: number; lastAccessedAtMs: number }> = []
  async function walk(dir: string): Promise<void> {
    let children: import('fs').Dirent[]
    try {
      children = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const child of children) {
      const absolute = path.join(dir, child.name)
      if (child.isDirectory()) await walk(absolute)
      else if (child.isFile() && !child.name.endsWith('.part')) {
        const relative = path.relative(root, absolute)
        const stat = await fs.stat(absolute)
        const prior = tracked.get(relative)
        files.push({ relPath: relative, size: stat.size, lastAccessedAtMs: prior?.lastAccessedAtMs ?? Math.floor(stat.mtimeMs) })
        if (!prior)
          cacheRepo.upsert({
            relPath: relative,
            kind: KIND_BY_DIR[relative.split(path.sep)[0]] ?? 'unknown',
            size: stat.size,
            createdAtMs: Math.floor(stat.birthtimeMs),
            lastAccessedAtMs: Math.floor(stat.mtimeMs),
          })
        tracked.delete(relative)
      }
    }
  }
  await walk(root)
  for (const relative of tracked.keys()) cacheRepo.remove(relative)

  const evict = selectCacheEvictions(files, Date.now(), DERIVED_CACHE_MAX_BYTES, DERIVED_CACHE_MAX_IDLE_DAYS * DAY_MS)
  const sizes = new Map(files.map((file) => [file.relPath, file.size]))
  let bytes = 0
  for (const relative of evict) {
    await fs.rm(path.join(root, relative), { force: true }).catch(() => {})
    cacheRepo.remove(relative)
    bytes += sizes.get(relative) ?? 0
  }
  return { deleted: evict.length, bytes }
}

/** User-initiated clear: only derived bytes, never media/assets or scratch in-use files. */
export async function clearDerivedCache(): Promise<{ deleted: number; bytes: number }> {
  const root = storageDirs().cache
  const entries = cacheRepo.listAll()
  const bytes = entries.reduce((sum, entry) => sum + entry.size, 0)
  // The cache root is a resolved, narrow storage path (never a caller-provided
  // path). Removing it as a unit also catches a file created between a scan
  // and the click, then recreates the expected root for the next cache write.
  await fs.rm(root, { recursive: true, force: true })
  await fs.mkdir(root, { recursive: true })
  cacheRepo.clear()
  return { deleted: entries.length, bytes }
}

export function cacheSummary(): { bytes: number; count: number; byKind: Record<string, { bytes: number; count: number }> } {
  const byKind: Record<string, { bytes: number; count: number }> = {}
  let bytes = 0
  const entries = cacheRepo.listAll()
  for (const entry of entries) {
    bytes += entry.size
    const bucket = (byKind[entry.kind] ??= { bytes: 0, count: 0 })
    bucket.bytes += entry.size
    bucket.count++
  }
  return { bytes, count: entries.length, byKind }
}
