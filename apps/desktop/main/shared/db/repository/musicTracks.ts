import { and, asc, eq } from 'drizzle-orm'
import { getDb } from '../connection'
import { musicTracks, type MusicTrack, type NewMusicTrack } from '../schema'

/** Every tagged track, oldest first — the order the scorer rotates through. */
export function listMusicTracks(): MusicTrack[] {
  return getDb().select().from(musicTracks).orderBy(asc(musicTracks.id)).all()
}

export function listMusicTracksByAsset(assetId: string): MusicTrack[] {
  return getDb().select().from(musicTracks).where(eq(musicTracks.assetId, assetId)).all()
}

/** The (asset, emotion) pair is unique — tagging the same mood twice is a no-op. */
export function upsertMusicTrack(values: NewMusicTrack): MusicTrack {
  const existing = getDb()
    .select()
    .from(musicTracks)
    .where(and(eq(musicTracks.assetId, values.assetId), eq(musicTracks.emotion, values.emotion)))
    .get()

  return existing ?? getDb().insert(musicTracks).values(values).returning().get()
}

export function deleteMusicTrack(assetId: string, emotion: string): void {
  getDb()
    .delete(musicTracks)
    .where(and(eq(musicTracks.assetId, assetId), eq(musicTracks.emotion, emotion)))
    .run()
}

/** How many emotions this file is still tagged for — 0 means it left the library. */
export function countByAsset(assetId: string): number {
  return listMusicTracksByAsset(assetId).length
}
