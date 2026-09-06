import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm'
import { getDb } from '../connection'
import { audioLayers, type AudioLayer, type NewAudioLayer } from '../schema'

export function listByChapter(chapterId: number): AudioLayer[] {
  return getDb()
    .select()
    .from(audioLayers)
    .where(eq(audioLayers.chapterId, chapterId))
    .orderBy(asc(audioLayers.startSeconds))
    .all()
}

export function getAudioLayer(id: number): AudioLayer | undefined {
  return getDb().select().from(audioLayers).where(eq(audioLayers.id, id)).get()
}

export function insertAudioLayer(values: NewAudioLayer): AudioLayer {
  return getDb().insert(audioLayers).values(values).returning().get()
}

export function updateAudioLayer(id: number, values: Partial<NewAudioLayer>): AudioLayer | undefined {
  return getDb().update(audioLayers).set(values).where(eq(audioLayers.id, id)).returning().get()
}

export function deleteAudioLayer(id: number): void {
  getDb().delete(audioLayers).where(eq(audioLayers.id, id)).run()
}

/** Cascade helper for `deleteChapterCascade` — the assets are freed by the caller. */
export function deleteByChapter(chapterId: number): AudioLayer[] {
  return getDb().delete(audioLayers).where(eq(audioLayers.chapterId, chapterId)).returning().all()
}

/** How many layers — in ANY chapter — still point at this asset. */
export function countByAsset(assetId: string): number {
  return getDb().select().from(audioLayers).where(eq(audioLayers.assetId, assetId)).all().length
}

/** Sounds a person placed — everything the scorer must leave alone. */
export function listManualByChapter(chapterId: number): AudioLayer[] {
  return getDb()
    .select()
    .from(audioLayers)
    .where(and(eq(audioLayers.chapterId, chapterId), isNull(audioLayers.musicEmotion)))
    .all()
}

/**
 * Clears the chapter's beds, returning what it removed. `music_emotion IS NOT
 * NULL` is what separates them from a sound the user placed.
 */
export function deleteMusicByChapter(chapterId: number): AudioLayer[] {
  return getDb()
    .delete(audioLayers)
    .where(and(eq(audioLayers.chapterId, chapterId), isNotNull(audioLayers.musicEmotion)))
    .returning()
    .all()
}
