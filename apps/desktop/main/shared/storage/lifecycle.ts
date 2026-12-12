import fsp from 'fs/promises'
import { eq } from 'drizzle-orm'
import { getDb } from '../db/connection'
import { assets, audioLayers, castMemberRefs, chapterRanges, chapters, musicTracks, series, shorts } from '../db/schema'
import { chapterAnimations, chapterImageStrips } from '../db/schema'
import { cleanupTmp, deleteAsset, importFile, tmpFile } from './index'
import { reconcileDerivedCache } from './cache'
import { watermarkImageAssetId } from '../db/repository/appSettings'
import { ensureDirs } from './paths'
import type { Asset, AssetOrigin } from '../db/schema'

/**
 * Ensures the storage tree exists, clears leftover scratch files, and sweeps
 * orphans. Call once on startup. Lives here, not in index.ts, because it needs
 * the sweep — and index.ts importing this file would make the two a cycle.
 */
export async function initStorage(): Promise<void> {
  ensureDirs()
  cleanupTmp()

  try {
    const { deleted, bytes } = await reconcileDerivedCache()
    if (deleted > 0) console.info(`[storage] evicted ${deleted} derived cache file(s), ${bytes} bytes`)
  } catch (err) {
    console.error('[storage] derived-cache reconciliation failed (non-fatal):', err)
  }

  // Safety-net cleanup, not load-bearing — never let it block startup.
  try {
    const { deleted } = await sweepOrphanedAssets()
    if (deleted > 0) console.info(`[storage] swept ${deleted} orphaned asset(s) on startup`)
  } catch (err) {
    console.error('[storage] orphan sweep failed (non-fatal):', err)
  }
}

/**
 * Imports `sourcePath` as a new asset, lets the caller point the owning row's
 * FK at it, and only then deletes `oldAssetId` — in that order, so there's
 * never a moment where a row's FK points at an already-deleted asset, and a
 * failed delete never leaves the new asset half-wired.
 *
 * This exists because leaked-audio-file bugs all trace to one root cause:
 * a path stored as a bare string,
 * overwritten without deleting the file it used to point to. Every call site
 * that regenerates/replaces a result (narration refresh, chapter reset, a
 * retried TTS/video render) should go through this instead of updating a
 * pointer field directly.
 */
export async function replaceAsset(
  oldAssetId: string | null | undefined,
  sourcePath: string,
  onImported: (newAssetId: string) => void,
  // Most callers are pipeline outputs. The two that hand this a file the user
  // picked (a series thumbnail, the end-credits loop) pass 'import' so the
  // asset manager shows them as the user's material, not the app's.
  origin: AssetOrigin = 'generated',
): Promise<Asset> {
  const newAsset = await importFile(sourcePath, origin)
  onImported(newAsset.id)
  if (oldAssetId) await deleteAsset(oldAssetId)
  return newAsset
}

/** `replaceAsset` for bytes held in memory (a model's image): staged through a tmp file, removed either way. */
export async function replaceAssetWithBytes(
  oldAssetId: string | null | undefined,
  bytes: Uint8Array,
  ext: string,
  onImported: (newAssetId: string) => void,
): Promise<Asset> {
  const tmpPath = tmpFile(ext)
  await fsp.writeFile(tmpPath, bytes)
  try {
    return await replaceAsset(oldAssetId, tmpPath, onImported)
  } finally {
    await fsp.rm(tmpPath, { force: true }).catch(() => {})
  }
}

/**
 * Unhooks an asset from the row that pointed at it, and deletes the FILE only
 * if the app made it.
 *
 * This is the asset-manager rule: pipeline output nobody references is garbage
 * and goes immediately, but a file the USER imported stays in the library even
 * once it is detached — they may want it on another series tomorrow, and it is
 * theirs to delete from the Assets page. Callers still have to clear their own
 * FK; this only decides the fate of the bytes.
 */
export async function detachAsset(assetId: string | null | undefined): Promise<void> {
  if (!assetId) return
  const asset = getDb().select().from(assets).where(eq(assets.id, assetId)).get()
  if (asset?.origin === 'generated') await deleteAsset(assetId)
}

/**
 * Safety net, not the primary mechanism — every code path that replaces or
 * removes a result is expected to clean up its own asset via `replaceAsset()`/
 * `deleteAsset()`. This catches whatever still gets it wrong (a missed call
 * site, a crash mid-operation) by finding `assets` rows nothing references
 * anymore and deleting them. Run at startup alongside `cleanupTmp()`.
 */
export async function sweepOrphanedAssets(): Promise<{ deleted: number; ids: string[]; keptImports: number }> {
  const db = getDb()
  const inUse = new Set<string>()
  const collect = (rows: { assetId: string | null }[]) => {
    for (const row of rows) if (row.assetId) inUse.add(row.assetId)
  }

  // Panel crops and panel audio are deliberately absent: they aren't assets
  // anymore (live crop / scratch wav), so any left over from before that
  // change is genuinely orphaned and this sweep is what reclaims that space.
  collect(db.select({ assetId: castMemberRefs.assetId }).from(castMemberRefs).all())
  collect(db.select({ assetId: series.thumbnailAssetId }).from(series).all())
  collect(db.select({ assetId: series.coverAssetId }).from(series).all())
  collect(db.select({ assetId: series.endCreditsAssetId }).from(series).all())
  collect(db.select({ assetId: series.fullRecapAssetId }).from(series).all())
  collect(db.select({ assetId: chapters.videoAssetId }).from(chapters).all())
  collect(db.select({ assetId: chapters.rawImageAssetId }).from(chapters).all())
  collect(db.select({ assetId: chapterImageStrips.assetId }).from(chapterImageStrips).all())
  collect(db.select({ assetId: chapterAnimations.assetId }).from(chapterAnimations).all())
  collect(db.select({ assetId: chapterRanges.videoAssetId }).from(chapterRanges).all())
  collect(db.select({ assetId: chapterRanges.thumbnailAssetId }).from(chapterRanges).all())
  collect(db.select({ assetId: chapterRanges.introAssetId }).from(chapterRanges).all())
  collect(db.select({ assetId: shorts.videoAssetId }).from(shorts).all())
  collect(db.select({ assetId: shorts.voiceOnlyAssetId }).from(shorts).all())
  collect(db.select({ assetId: shorts.musicAssetId }).from(shorts).all())
  // Imported SFX / music. Missing from this list, every sound a user places
  // would be deleted from disk on the next startup.
  collect(db.select({ assetId: audioLayers.assetId }).from(audioLayers).all())
  // Music the user tagged but hasn't scored into a chapter yet.
  collect(db.select({ assetId: musicTracks.assetId }).from(musicTracks).all())
  // The Settings watermark image (an app_settings JSON row, not an FK column).
  collect([{ assetId: watermarkImageAssetId() }])

  // Only pipeline OUTPUT is reclaimed. A file the user imported is library
  // material and stays until they delete it — that is what makes an asset
  // manager possible: music sitting unplaced is not garbage.
  const all = db.select({ id: assets.id, origin: assets.origin }).from(assets).all()
  const unreferenced = all.filter((a) => !inUse.has(a.id))
  const orphaned = unreferenced.filter((a) => a.origin === 'generated').map((a) => a.id)

  for (const id of orphaned) await deleteAsset(id)
  return {
    deleted: orphaned.length,
    ids: orphaned,
    keptImports: unreferenced.length - orphaned.length,
  }
}
