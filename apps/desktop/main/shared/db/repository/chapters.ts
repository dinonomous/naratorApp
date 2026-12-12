import { and, eq, inArray, lt, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { faceDataChanged } from './faceData'
import { chapters, type Chapter, type NewChapter } from '../schema'

export function insertChapter(values: NewChapter): Chapter {
  return getDb().insert(chapters).values(values).returning().get()
}

export function getChapter(id: number): Chapter | undefined {
  return getDb().select().from(chapters).where(eq(chapters.id, id)).get()
}

/** Chapters by id in one statement, in no particular order — callers map by id. */
export function listChaptersByIds(ids: number[]): Chapter[] {
  if (ids.length === 0) return []
  return getDb().select().from(chapters).where(inArray(chapters.id, ids)).all()
}

export function getChapterByNumber(seriesSlug: string, chapterNumber: number): Chapter | undefined {
  return getDb()
    .select()
    .from(chapters)
    .where(and(eq(chapters.seriesSlug, seriesSlug), eq(chapters.chapterNumber, chapterNumber)))
    .get()
}

export function listChaptersBySeries(seriesSlug: string): Chapter[] {
  return getDb().select().from(chapters).where(eq(chapters.seriesSlug, seriesSlug)).orderBy(chapters.chapterNumber).all()
}

/** The series' side-story chapter numbers (plan 37 K1). */
export function fillerNumbers(seriesSlug: string): number[] {
  return getDb()
    .select({ n: chapters.chapterNumber })
    .from(chapters)
    .where(and(eq(chapters.seriesSlug, seriesSlug), eq(chapters.kind, 'filler')))
    .all()
    .map((r) => r.n)
}

/**
 * The order gate (plan 37 K1): main chapters before N that were pulled (have an image) and have no narration in any
 * language. A side story never counts, and a chapter that was never pulled is not a gap the person left.
 */
export function unnarratedMainBefore(seriesSlug: string, chapterNumber: number): number[] {
  return getDb()
    .select({ n: chapters.chapterNumber })
    .from(chapters)
    .where(
      and(
        eq(chapters.seriesSlug, seriesSlug),
        eq(chapters.kind, 'main'),
        lt(chapters.chapterNumber, chapterNumber),
        sql`(${chapters.rawImageAssetId} is not null or ${chapters.rawImageRevision} is not null)`,
        sql`not exists (select 1 from narration_results nr join panels p on p.id = nr.panel_id where p.chapter_id = ${chapters.id})`,
      ),
    )
    .orderBy(chapters.chapterNumber)
    .all()
    .map((r) => r.n)
}

/**
 * Per-series chapter tallies for the library grid — one grouped query instead
 * of `listChaptersBySeries()` per row.
 */
export function countsBySeries(): Map<string, { total: number; withVideo: number; complete: number }> {
  const rows = getDb()
    .select({
      seriesSlug: chapters.seriesSlug,
      total: sql<number>`count(*)`,
      withVideo: sql<number>`sum(case when ${chapters.videoAssetId} is not null then 1 else 0 end)`,
      complete: sql<number>`sum(case when ${chapters.status} = 'complete' then 1 else 0 end)`,
    })
    .from(chapters)
    .groupBy(chapters.seriesSlug)
    .all()
  return new Map(rows.map((r) => [r.seriesSlug, { total: r.total, withVideo: r.withVideo, complete: r.complete }]))
}

export function updateChapter(id: number, values: Partial<NewChapter>): Chapter | undefined {
  return getDb()
    .update(chapters)
    .set({ ...values, updatedAt: sql`(current_timestamp)` })
    .where(eq(chapters.id, id))
    .returning()
    .get()
}

/**
 * Deletes only the chapter row. Cascading cleanup — panels, results, assets,
 * and the full-recap rebuild it triggers — is orchestration logic
 * that spans storage + multiple tables, and belongs in the tRPC
 * mutation, not this thin repository layer.
 */
export function deleteChapter(id: number): void {
  faceDataChanged()
  getDb().delete(chapters).where(eq(chapters.id, id)).run()
}
