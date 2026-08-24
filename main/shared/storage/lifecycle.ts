import { getDb } from '../db'
import { artifacts, assets, castMemberRefs, chapterRanges, chapters, characterReferences, series } from '../db/schema'
import { deleteAsset, importFile } from './index'
import type { Asset } from '../db/schema'

/**
 * Imports `sourcePath` as a new asset, lets the caller point the owning row's
 * FK at it, and only then deletes `oldAssetId` — in that order, so there's
 * never a moment where a row's FK points at an already-deleted asset, and a
 * failed delete never leaves the new asset half-wired.
 *
 * This exists because the Python app's storage bugs (leaked Kokoro audio
 * files) all trace to the same root cause: a path stored as a bare string,
 * overwritten without deleting the file it used to point to. Every call site
 * that regenerates/replaces a result (narration refresh, chapter reset, a
 * retried TTS/video render) should go through this instead of updating a
 * pointer field directly.
 */
export async function replaceAsset(
  oldAssetId: string | null | undefined,
  sourcePath: string,
  onImported: (newAssetId: string) => void,
): Promise<Asset> {
  const newAsset = await importFile(sourcePath)
  onImported(newAsset.id)
  if (oldAssetId) await deleteAsset(oldAssetId)
  return newAsset
}

/**
 * Safety net, not the primary mechanism — every code path that replaces or
 * removes a result is expected to clean up its own asset via `replaceAsset()`/
 * `deleteAsset()`. This catches whatever still gets it wrong (a missed call
 * site, a crash mid-operation) by finding `assets` rows nothing references
 * anymore and deleting them. Run at startup alongside `cleanupTmp()`.
 */
export async function sweepOrphanedAssets(): Promise<{ deleted: number; ids: string[] }> {
  const db = getDb()
  const inUse = new Set<string>()
  const collect = (rows: { assetId: string | null }[]) => {
    for (const row of rows) if (row.assetId) inUse.add(row.assetId)
  }

  // Panel crops and panel audio are deliberately absent: they aren't assets
  // anymore (live crop / scratch wav), so any left over from before that
  // change is genuinely orphaned and this sweep is what reclaims that space.
  collect(db.select({ assetId: artifacts.assetId }).from(artifacts).all())
  // BOTH cast tables are read during the characters -> cast_members cutover.
  // These hold the same asset ids (backfillCastMembers.js copies them), so the
  // union is redundant while both exist — and that redundancy is the point: a
  // sweep that reads only one of them deletes every character face image the
  // moment the other becomes the live table. Drop the `characterReferences`
  // line together with the table itself, not before.
  collect(db.select({ assetId: characterReferences.assetId }).from(characterReferences).all())
  collect(db.select({ assetId: castMemberRefs.assetId }).from(castMemberRefs).all())
  collect(db.select({ assetId: series.thumbnailAssetId }).from(series).all())
  collect(db.select({ assetId: series.endCreditsAssetId }).from(series).all())
  collect(db.select({ assetId: chapters.videoAssetId }).from(chapters).all())
  collect(db.select({ assetId: chapters.rawImageAssetId }).from(chapters).all())
  collect(db.select({ assetId: chapterRanges.videoAssetId }).from(chapterRanges).all())
  collect(db.select({ assetId: chapterRanges.thumbnailAssetId }).from(chapterRanges).all())

  const allAssetIds = db.select({ id: assets.id }).from(assets).all()
  const orphaned = allAssetIds.map((a) => a.id).filter((id) => !inUse.has(id))

  for (const id of orphaned) await deleteAsset(id)
  return { deleted: orphaned.length, ids: orphaned }
}
