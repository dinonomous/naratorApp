import { and, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { audioResults, narrationResults, panels, type NarrationResult, type NewNarrationResult } from '../schema'

/**
 * Replaces this panel's narration rather than appending — see visionResults.
 *
 * The panel's audio_results go first: they FK into narration_results with no
 * ON DELETE CASCADE, so the delete would otherwise be refused. Dropping them is
 * correct regardless — that wav was synthesized from the text being replaced,
 * so it no longer matches the words. The next tts run re-synthesizes it.
 */
export function insertNarrationResult(values: NewNarrationResult): NarrationResult {
  return getDb().transaction((tx) => {
    tx.delete(audioResults).where(eq(audioResults.panelId, values.panelId)).run()
    tx.delete(narrationResults).where(eq(narrationResults.panelId, values.panelId)).run()
    return tx.insert(narrationResults).values(values).returning().get()
  })
}

/**
 * Replaces a whole chapter's narration in one transaction.
 *
 * Per-panel replace is not enough: a re-run that deliberately assigns NOTHING to
 * a panel writes no row for it, so the previous run's line survives and the
 * chapter silently becomes a mix of two tellings. Chapter 20 ended up 31 panels
 * from one model and 31 from another, including a hallucinated line the newer
 * run had actually dropped. The video is built from these rows, so the mix ships.
 *
 * Audio goes first for the same FK reason as insertNarrationResult.
 */
export function replaceChapterNarration(chapterId: number, rows: NewNarrationResult[]): void {
  getDb().transaction((tx) => {
    const panelIds = tx.select({ id: panels.id }).from(panels).where(eq(panels.chapterId, chapterId)).all()
    const ids = panelIds.map((p) => p.id)
    if (ids.length > 0) {
      tx.delete(audioResults).where(inArray(audioResults.panelId, ids)).run()
      tx.delete(narrationResults).where(inArray(narrationResults.panelId, ids)).run()
    }
    for (const row of rows) tx.insert(narrationResults).values(row).run()
  })
}

/** Rewrites rendered text in place (name tags decided). The audio is redone by the next tts run, which re-voices every panel. */
export function updateTexts(rows: { id: number; text: string }[]): void {
  if (rows.length === 0) return
  getDb().transaction((tx) => {
    for (const row of rows) tx.update(narrationResults).set({ text: row.text }).where(eq(narrationResults.id, row.id)).run()
  })
}

export function getLatestNarrationResult(panelId: number): NarrationResult | undefined {
  return getDb()
    .select()
    .from(narrationResults)
    .where(eq(narrationResults.panelId, panelId))
    .orderBy(desc(narrationResults.id))
    .limit(1)
    .get()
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
 * One row per panel that has a narration result, in panel order.
 *
 * One statement. This ran `getLatestNarrationResult` in a loop — 1 + N queries,
 * the same shape already fixed in visionResults. The MAX(id) guard is kept even
 * though inserts now replace: it costs nothing and keeps the read correct for
 * any row written before that change.
 */
export function listLatestNarrationResultsByChapter(chapterId: number): (NarrationResult & { panelIndex: number })[] {
  return getDb()
    .select({ ...getTableColumns(narrationResults), panelIndex: panels.panelIndex })
    .from(narrationResults)
    .innerJoin(panels, eq(panels.id, narrationResults.panelId))
    .where(
      and(
        eq(panels.chapterId, chapterId),
        sql`${narrationResults.id} = (SELECT MAX(n2.id) FROM narration_results n2 WHERE n2.panel_id = ${narrationResults.panelId})`,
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
