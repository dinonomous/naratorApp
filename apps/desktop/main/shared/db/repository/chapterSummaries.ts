import { and, desc, eq, gte, lte, inArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { chapters, chapterSummaries, characterNotes, castMembers, type ChapterSummary, type NewChapterSummary } from '../schema'

/**
 * The narrator's 3-5 sentence per-chapter summary (narration/storyMemory.ts
 * writes it; the thumbnail shortlist reads it). Here rather than in narration
 * so a reader doesn't have to import that feature to name the row it wants.
 */
export const STORY_SUMMARY = 'story'
/** The chapter in one sentence: what the narrator reads for every chapter older than the last few (plan 31). */
export const STORY_LINE = 'line'
/** The story's open questions as this chapter left them, a JSON string array: the next chapter starts from it. */
export const OPEN_THREADS = 'threads'

/**
 * Replaces the summary of this (chapter, type) rather than appending — see
 * visionResults. `type` is part of the key: 'narration' and 'story' are
 * different summaries of the same chapter and must not evict each other.
 */
export function insertChapterSummary(values: NewChapterSummary): ChapterSummary {
  return getDb().transaction((tx) => {
    tx.delete(chapterSummaries)
      .where(and(eq(chapterSummaries.chapterId, values.chapterId), eq(chapterSummaries.type, values.type)))
      .run()
    return tx.insert(chapterSummaries).values(values).returning().get()
  })
}

export function getLatestChapterSummary(chapterId: number, type: string): ChapterSummary | undefined {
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

/** Picks the newest summary row per chapter — same rule as `getLatestChapterSummary`. */
const IS_LATEST_FOR_CHAPTER = sql`${chapterSummaries.id} = (
  SELECT MAX(cs2.id) FROM chapter_summaries cs2
  WHERE cs2.chapter_id = ${chapterSummaries.chapterId} AND cs2.type = ${chapterSummaries.type}
)`

/**
 * Latest `type` summary for every chapter of `seriesSlug` in
 * `[fromChapter, toChapter]`, one per chapter, ascending by chapter number.
 * Feeds storyMemory's tiered memory (the K prior chapters read in full detail).
 */
export function listLatestBySeries(
  seriesSlug: string,
  type: string,
  fromChapter: number,
  toChapter: number,
): { chapterNumber: number; text: string }[] {
  return getDb()
    .select({ chapterNumber: chapters.chapterNumber, text: chapterSummaries.text })
    .from(chapterSummaries)
    .innerJoin(chapters, eq(chapters.id, chapterSummaries.chapterId))
    .where(
      and(
        eq(chapters.seriesSlug, seriesSlug),
        eq(chapterSummaries.type, type),
        gte(chapters.chapterNumber, fromChapter),
        lte(chapters.chapterNumber, toChapter),
        IS_LATEST_FOR_CHAPTER,
      ),
    )
    .orderBy(chapters.chapterNumber)
    .all()
}

/**
 * Latest `type` summary for one chapter addressed by NUMBER rather than id.
 * `chapter_summaries` is keyed by `chapterId`, so callers working from a
 * chapter number used to resolve it themselves with a separate
 * `getChapterByNumber` call first — that lookup is this join.
 */
export function getLatestByChapterNumber(seriesSlug: string, chapterNumber: number, type: string): string {
  const row = getDb()
    .select({ text: chapterSummaries.text })
    .from(chapterSummaries)
    .innerJoin(chapters, eq(chapters.id, chapterSummaries.chapterId))
    .where(and(eq(chapters.seriesSlug, seriesSlug), eq(chapters.chapterNumber, chapterNumber), eq(chapterSummaries.type, type)))
    .orderBy(desc(chapterSummaries.id))
    .limit(1)
    .get()
  return row?.text ?? ''
}

/** Re-generation replaces this chapter's entire memory, including hand edits at this chapter. */
export function replaceChapterMemory(
  chapterId: number,
  memory: {
    summary: string
    line: string
    threads: string[]
    notes: { castMemberId: number; note: string }[]
  },
): void {
  getDb().transaction((tx) => {
    const chapter = tx.select().from(chapters).where(eq(chapters.id, chapterId)).get()
    if (!chapter) throw new Error(`No chapter ${chapterId}`)
    const members = tx
      .select({ id: castMembers.id })
      .from(castMembers)
      .where(eq(castMembers.seriesSlug, chapter.seriesSlug))
      .all()
      .map((m) => m.id)
    if (memory.notes.some((n) => !members.includes(n.castMemberId))) throw new Error('Memory contains a character from another series.')
    tx.delete(chapterSummaries)
      .where(and(eq(chapterSummaries.chapterId, chapterId), inArray(chapterSummaries.type, [STORY_SUMMARY, STORY_LINE, OPEN_THREADS])))
      .run()
    tx.insert(chapterSummaries)
      .values([
        { chapterId, type: STORY_SUMMARY, text: memory.summary },
        { chapterId, type: STORY_LINE, text: memory.line },
        { chapterId, type: OPEN_THREADS, text: JSON.stringify(memory.threads) },
      ])
      .run()
    if (members.length)
      tx.delete(characterNotes)
        .where(and(inArray(characterNotes.castMemberId, members), eq(characterNotes.chapterNumber, chapter.chapterNumber)))
        .run()
    for (const note of memory.notes)
      tx.insert(characterNotes)
        .values({ ...note, chapterNumber: chapter.chapterNumber })
        .run()
  })
}
