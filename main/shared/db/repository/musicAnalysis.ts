import { eq, inArray } from 'drizzle-orm'
import { getDb } from '../connection'
import { musicAnalysis, type MusicAnalysis, type NewMusicAnalysis } from '../schema'

export function getMusicAnalysis(assetId: string): MusicAnalysis | undefined {
  return getDb().select().from(musicAnalysis).where(eq(musicAnalysis.assetId, assetId)).get()
}

/** One statement for a whole library — the scorer needs every tagged track's numbers at once. */
export function listMusicAnalysis(assetIds: string[]): Map<string, MusicAnalysis> {
  if (assetIds.length === 0) return new Map()
  const rows = getDb().select().from(musicAnalysis).where(inArray(musicAnalysis.assetId, assetIds)).all()
  return new Map(rows.map((row) => [row.assetId, row]))
}

/** Re-measuring replaces: there is only ever one current analysis per file. */
export function upsertMusicAnalysis(values: NewMusicAnalysis): MusicAnalysis {
  return getDb().transaction((tx) => {
    tx.delete(musicAnalysis).where(eq(musicAnalysis.assetId, values.assetId)).run()
    return tx.insert(musicAnalysis).values(values).returning().get()
  })
}

/**
 * Derived data, so this is a cleanup, not a policy decision — `deleteAsset`
 * calls it before removing the row the FK points at.
 */
export function deleteMusicAnalysis(assetId: string): void {
  getDb().delete(musicAnalysis).where(eq(musicAnalysis.assetId, assetId)).run()
}
