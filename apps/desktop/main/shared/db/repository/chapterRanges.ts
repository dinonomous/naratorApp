import { eq, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { chapterRanges, type ChapterRange, type NewChapterRange } from '../schema'

export function insertChapterRange(values: NewChapterRange): ChapterRange {
  return getDb().insert(chapterRanges).values(values).returning().get()
}

export function getChapterRange(id: number): ChapterRange | undefined {
  return getDb().select().from(chapterRanges).where(eq(chapterRanges.id, id)).get()
}

export function listChapterRangesBySeries(seriesSlug: string): ChapterRange[] {
  return getDb().select().from(chapterRanges).where(eq(chapterRanges.seriesSlug, seriesSlug)).orderBy(chapterRanges.id).all()
}

export function updateChapterRange(id: number, values: Partial<NewChapterRange>): ChapterRange | undefined {
  return getDb()
    .update(chapterRanges)
    .set({ ...values, updatedAt: sql`(current_timestamp)` })
    .where(eq(chapterRanges.id, id))
    .returning()
    .get()
}

/**
 * Startup, like jobs' reclaimOrphanedRunningJobs: a render runs in this process, so a range still
 * `rendering` at launch was cut off by a quit or crash. Left as is, it would read as live forever
 * and lock its chapters' image re-import (chapterImages.ts).
 */
export function reclaimInterruptedRenders(): number {
  return getDb()
    .update(chapterRanges)
    .set({ status: 'failed', updatedAt: sql`(current_timestamp)` })
    .where(eq(chapterRanges.status, 'rendering'))
    .run().changes
}

/** Row delete only — the tRPC mutation owns deleting the referenced video asset. */
export function deleteChapterRange(id: number): void {
  getDb().delete(chapterRanges).where(eq(chapterRanges.id, id)).run()
}

/**
 * Called when a chapter is deleted — strips it out of every range's member
 * list rather than deleting the range outright. A range's already-rendered
 * video may already be uploaded; losing one source chapter shouldn't make
 * that deliverable vanish. Returns the ranges left with zero members, which
 * the caller should delete for real (nothing left to represent, and a future
 * render would have nothing to concat).
 */
export function removeChapterFromRanges(seriesSlug: string, chapterId: number): ChapterRange[] {
  const emptied: ChapterRange[] = []
  for (const range of listChapterRangesBySeries(seriesSlug)) {
    const ids: number[] = JSON.parse(range.chapterIdsJson)
    if (!ids.includes(chapterId)) continue
    const remaining = ids.filter((id) => id !== chapterId)
    const updated = updateChapterRange(range.id, { chapterIdsJson: JSON.stringify(remaining) })!
    if (remaining.length === 0) emptied.push(updated)
  }
  return emptied
}
