import { and, eq } from 'drizzle-orm'
import { getDb } from '../connection'
import { scenes, type NewScene, type Scene } from '../schema'

export function insertScene(values: NewScene): Scene {
  return getDb().insert(scenes).values(values).returning().get()
}

export function listScenesByChapter(chapterId: number): Scene[] {
  return getDb()
    .select()
    .from(scenes)
    .where(eq(scenes.chapterId, chapterId))
    .orderBy(scenes.sceneIndex)
    .all()
}

/**
 * Real scene segmentation doesn't exist yet (see schema.ts) — every chapter
 * gets exactly one scene (index 0), created on first use. The chunk stage
 * calls this once per chapter rather than assuming the row already exists.
 */
export function getOrCreateDefaultScene(chapterId: number): Scene {
  const existing = getDb()
    .select()
    .from(scenes)
    .where(and(eq(scenes.chapterId, chapterId), eq(scenes.sceneIndex, 0)))
    .get()
  if (existing) return existing
  return insertScene({ chapterId, sceneIndex: 0 })
}

/** Row delete only — delete panels for this chapter (and their assets/results) first. */
export function deleteByChapter(chapterId: number): void {
  getDb().delete(scenes).where(eq(scenes.chapterId, chapterId)).run()
}
