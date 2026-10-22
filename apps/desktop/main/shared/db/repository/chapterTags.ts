import { and, count, eq } from 'drizzle-orm'
import { getDb } from '../connection'
import { chapterTags, type ChapterTag, type NewChapterTag } from '../schema'

/**
 * One chapter's name tags (docs/plans/desktop/18-chapter-name-tags.md). The narration stage writes the set;
 * the resolver and the person decide each one.
 */

/** Every tag of the chapter, replaced at once: a narration run's tags are the whole truth about it. */
export function replaceForChapter(chapterId: number, rows: Omit<NewChapterTag, 'chapterId'>[]): void {
  getDb().transaction((tx) => {
    tx.delete(chapterTags).where(eq(chapterTags.chapterId, chapterId)).run()
    for (const row of rows)
      tx.insert(chapterTags)
        .values({ ...row, chapterId })
        .run()
  })
}

export function listByChapter(chapterId: number): ChapterTag[] {
  return getDb().select().from(chapterTags).where(eq(chapterTags.chapterId, chapterId)).orderBy(chapterTags.id).all()
}

export function decide(
  chapterId: number,
  tag: string,
  patch: Pick<NewChapterTag, 'status' | 'name' | 'candidates' | 'evidence' | 'resolvedBy'>,
): void {
  getDb()
    .update(chapterTags)
    .set(patch)
    .where(and(eq(chapterTags.chapterId, chapterId), eq(chapterTags.tag, tag)))
    .run()
}

/** Tags waiting on a person — the run pauses after narration while this is above 0. */
export function countQuestions(chapterId: number): number {
  return (
    getDb()
      .select({ n: count() })
      .from(chapterTags)
      .where(and(eq(chapterTags.chapterId, chapterId), eq(chapterTags.status, 'question')))
      .get()?.n ?? 0
  )
}

export function deleteByChapter(chapterId: number): void {
  getDb().delete(chapterTags).where(eq(chapterTags.chapterId, chapterId)).run()
}
