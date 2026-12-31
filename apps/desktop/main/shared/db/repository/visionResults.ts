import { and, desc, eq, getTableColumns, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { panels, visionResults, type NewVisionResult, type VisionResult } from '../schema'

/**
 * `vision_results.model` for a panel that is only lettering: OCR read it, no vision model saw it
 * (features/vision/textOnly.ts). Narration keeps its text as story facts but never assigns it a
 * segment, so it gets no voice and no clip.
 */
export const TEXT_ONLY_MODEL = 'ocr/ppocr-en'

/**
 * Replaces this panel's vision result rather than appending a new version.
 *
 * Every stage here is idempotent-by-rerun: re-running vision on a chapter used
 * to leave the superseded rows behind forever, and since only the newest is
 * ever read, the rest were dead weight that made the table unreadable by hand.
 */
export function insertVisionResult(values: NewVisionResult): VisionResult {
  return getDb().transaction((tx) => {
    tx.delete(visionResults).where(eq(visionResults.panelId, values.panelId)).run()
    return tx.insert(visionResults).values(values).returning().get()
  })
}

/** No asset to clean up first — vision_results has no assetId column. */
export function deleteByPanel(panelId: number): void {
  getDb().delete(visionResults).where(eq(visionResults.panelId, panelId)).run()
}

/** The row every consumer reads for one panel (newest by id). */
export function getLatestByPanel(panelId: number): VisionResult | undefined {
  return getDb().select().from(visionResults).where(eq(visionResults.panelId, panelId)).orderBy(desc(visionResults.id)).limit(1).get()
}

/** Dev-only vision-check correction: rewrite only the stored dialogue of the panel's latest row. */
export function updateCharacterDialogue(panelId: number, characterDialogue: string): boolean {
  const latest = getLatestByPanel(panelId)
  if (!latest) return false
  getDb().update(visionResults).set({ characterDialogue }).where(eq(visionResults.id, latest.id)).run()
  return true
}

/**
 * Latest vision result per panel for a chapter, in panel order. Panels with no
 * result yet are omitted.
 *
 * One statement. This used to run a one-panel query in a loop — 1 + N
 * queries, so a 120-panel chapter paid 121 round trips on every narration run
 * just to read its own inputs. The correlated MAX(id) picks the newest row per
 * panel, matching the old one-panel query's `ORDER BY id DESC LIMIT 1`.
 */
export function listLatestVisionResultsByChapter(chapterId: number): (VisionResult & { panelIndex: number })[] {
  return getDb()
    .select({ ...getTableColumns(visionResults), panelIndex: panels.panelIndex })
    .from(visionResults)
    .innerJoin(panels, eq(panels.id, visionResults.panelId))
    .where(
      and(
        eq(panels.chapterId, chapterId),
        sql`${visionResults.id} = (SELECT MAX(v2.id) FROM vision_results v2 WHERE v2.panel_id = ${visionResults.panelId})`,
      ),
    )
    .orderBy(panels.panelIndex)
    .all()
}
