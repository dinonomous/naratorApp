import { and, desc, eq } from 'drizzle-orm'
import { getDb } from '../index'
import { chapterSummaries, type ChapterSummary, type NewChapterSummary } from '../schema'

export function insertChapterSummary(values: NewChapterSummary): ChapterSummary {
  return getDb().insert(chapterSummaries).values(values).returning().get()
}

export function getLatestChapterSummary(
  chapterId: number,
  type: string,
): ChapterSummary | undefined {
  return getDb()
    .select()
    .from(chapterSummaries)
    .where(and(eq(chapterSummaries.chapterId, chapterId), eq(chapterSummaries.type, type)))
    .orderBy(desc(chapterSummaries.id))
    .limit(1)
    .get()
}

export function deleteByChapter(chapterId: number): void {
  getDb().delete(chapterSummaries).where(eq(chapterSummaries.chapterId, chapterId)).run()
}
