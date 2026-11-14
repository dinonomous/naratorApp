import { and, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm'
import { DEFAULT_LANGUAGE } from '../../language'
import { getDb } from '../connection'
import {
  audioResults,
  narrationResults,
  panels,
  chapterTags,
  jobs,
  type NewChapterTag,
  type NarrationResult,
  type NewNarrationResult,
} from '../schema'

/** This panel's narration rows in one language. */
const panelLanguage = (panelId: number, language: string) =>
  and(eq(narrationResults.panelId, panelId), eq(narrationResults.language, language))

/**
 * Replaces this panel's narration IN THE ROW'S LANGUAGE rather than appending — see visionResults. Other
 * languages' rows are left alone.
 *
 * The audio voiced from the replaced rows goes first: audio_results FK into narration_results with no
 * ON DELETE CASCADE, so the delete would otherwise be refused. Dropping it is correct regardless — that wav
 * was synthesized from the text being replaced, so it no longer matches the words. The next tts run
 * re-synthesizes it.
 */
export function insertNarrationResult(values: NewNarrationResult): NarrationResult {
  const language = values.language ?? DEFAULT_LANGUAGE
  return getDb().transaction((tx) => {
    const old = tx.select({ id: narrationResults.id }).from(narrationResults).where(panelLanguage(values.panelId, language)).all()
    const ids = old.map((r) => r.id)
    if (ids.length > 0) {
      tx.delete(audioResults).where(inArray(audioResults.narrationResultId, ids)).run()
      tx.delete(narrationResults).where(inArray(narrationResults.id, ids)).run()
    }
    return tx
      .insert(narrationResults)
      .values({ ...values, language })
      .returning()
      .get()
  })
}

/**
 * Replaces a whole chapter's narration in one language, in one transaction.
 *
 * Per-panel replace is not enough: a re-run that deliberately assigns NOTHING to
 * a panel writes no row for it, so the previous run's line survives and the
 * chapter silently becomes a mix of two tellings. Chapter 20 ended up 31 panels
 * from one model and 31 from another, including a hallucinated line the newer
 * run had actually dropped. The video is built from these rows, so the mix ships.
 *
 * Audio goes first for the same FK reason as insertNarrationResult.
 */
export function replaceChapterNarration(
  chapterId: number,
  language: string,
  rows: NewNarrationResult[],
  tags?: Omit<NewChapterTag, 'chapterId'>[],
): void {
  getDb().transaction((tx) => {
    if (tags) {
      tx.delete(chapterTags).where(eq(chapterTags.chapterId, chapterId)).run()
      for (const tag of tags)
        tx.insert(chapterTags)
          .values({ ...tag, chapterId })
          .run()
    }
    const panelIds = tx.select({ id: panels.id }).from(panels).where(eq(panels.chapterId, chapterId)).all()
    if (panelIds.length > 0) {
      const old = tx
        .select({ id: narrationResults.id })
        .from(narrationResults)
        .where(
          and(
            inArray(
              narrationResults.panelId,
              panelIds.map((p) => p.id),
            ),
            eq(narrationResults.language, language),
          ),
        )
        .all()
      const ids = old.map((r) => r.id)
      if (ids.length > 0) {
        tx.delete(audioResults).where(inArray(audioResults.narrationResultId, ids)).run()
        tx.delete(narrationResults).where(inArray(narrationResults.id, ids)).run()
      }
    }
    for (const row of rows)
      tx.insert(narrationResults)
        .values({ ...row, language })
        .run()
  })
}

/** Name changes invalidate audio and schedule downstream work in the same transaction as the text. */
export function updateTexts(rows: { id: number; text: string }[]): void {
  if (rows.length === 0) return
  getDb().transaction((tx) => {
    const changed = rows.filter((row) => tx.select().from(narrationResults).where(eq(narrationResults.id, row.id)).get()?.text !== row.text)
    const chapters = new Set<number>()
    for (const row of changed) {
      const current = tx
        .select({ chapterId: panels.chapterId })
        .from(narrationResults)
        .innerJoin(panels, eq(panels.id, narrationResults.panelId))
        .where(eq(narrationResults.id, row.id))
        .get()
      if (!current) continue
      chapters.add(current.chapterId)
      tx.delete(audioResults).where(eq(audioResults.narrationResultId, row.id)).run()
      tx.update(narrationResults).set({ text: row.text }).where(eq(narrationResults.id, row.id)).run()
    }
    for (const chapterId of chapters)
      for (const type of ['tts', 'video'] as const) {
        tx.insert(jobs)
          .values({ type, entityType: 'chapter', entityId: String(chapterId) })
          .run()
      }
  })
}

export function getLatestNarrationResult(panelId: number, language: string): NarrationResult | undefined {
  return getDb().select().from(narrationResults).where(panelLanguage(panelId, language)).orderBy(desc(narrationResults.id)).limit(1).get()
}

/**
 * No asset to clean up first — narration_results has no assetId column
 * itself, but audio_results FKs into it, so callers must delete dependent
 * audio_results (and their assets) before this, not after.
 */
export function deleteByPanel(panelId: number): void {
  getDb().delete(narrationResults).where(eq(narrationResults.panelId, panelId)).run()
}

/**
 * One row per panel that has a narration result in `language`, in panel order.
 *
 * One statement. This ran `getLatestNarrationResult` in a loop — 1 + N queries,
 * the same shape already fixed in visionResults. The MAX(id) guard is kept even
 * though inserts now replace: it costs nothing and keeps the read correct for
 * any row written before that change.
 */
export function listLatestNarrationResultsByChapter(chapterId: number, language: string): (NarrationResult & { panelIndex: number })[] {
  return getDb()
    .select({ ...getTableColumns(narrationResults), panelIndex: panels.panelIndex })
    .from(narrationResults)
    .innerJoin(panels, eq(panels.id, narrationResults.panelId))
    .where(
      and(
        eq(panels.chapterId, chapterId),
        eq(narrationResults.language, language),
        sql`${narrationResults.id} = (SELECT MAX(n2.id) FROM narration_results n2 WHERE n2.panel_id = ${narrationResults.panelId} AND n2.language = ${language})`,
      ),
    )
    .orderBy(panels.panelIndex)
    .all()
}

/** The most recently narrated panel — a real frame for the Settings watermark preview. */
export function latestNarratedPanelId(): number | null {
  return (
    getDb()
      .select({ panelId: narrationResults.panelId })
      .from(narrationResults)
      .where(sql`length(trim(${narrationResults.text})) > 0`)
      .orderBy(desc(narrationResults.id))
      .limit(1)
      .get()?.panelId ?? null
  )
}

/** Commit the edit and pending work together; a synthesis failure must not leave the video marked current. */
export function saveNarrationEdit(chapterId: number, values: NewNarrationResult) {
  return getDb().transaction((tx) => {
    const panel = tx.select().from(panels).where(eq(panels.id, values.panelId)).get()
    if (panel?.chapterId !== chapterId) throw new Error('Narration panel does not belong to this chapter.')
    const narration = insertNarrationResult(values)
    const ttsJob = tx
      .insert(jobs)
      .values({ type: 'tts', entityType: 'chapter', entityId: String(chapterId) })
      .returning()
      .get()
    tx.insert(jobs)
      .values({ type: 'video', entityType: 'chapter', entityId: String(chapterId) })
      .run()
    return { narration, ttsJob }
  })
}
