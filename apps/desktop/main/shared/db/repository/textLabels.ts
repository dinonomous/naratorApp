import { eq, inArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { textLabels, textReviews } from '../schema'

/** Hand-checked free text per panel (see `text_reviews` in the schema). A panel is saved as a whole. */

type Box = { x1: number; y1: number; x2: number; y2: number }
export type TextReviewRow = { textOnly: boolean; boxes: Box[] }

export function listByPanelIds(panelIds: number[]): Map<number, TextReviewRow> {
  const byPanel = new Map<number, TextReviewRow>()
  if (panelIds.length === 0) return byPanel
  const db = getDb()
  for (const r of db.select().from(textReviews).where(inArray(textReviews.panelId, panelIds)).all())
    byPanel.set(r.panelId, { textOnly: r.textOnly, boxes: [] })
  for (const { panelId, x1, y1, x2, y2 } of db
    .select()
    .from(textLabels)
    .where(inArray(textLabels.panelId, panelIds))
    .orderBy(textLabels.id)
    .all())
    byPanel.get(panelId)?.boxes.push({ x1, y1, x2, y2 })
  return byPanel
}

/** Replaces the panel's review and boxes. Atomic, so a failed save can't leave half a panel checked. */
export function replaceForPanel(panelId: number, textOnly: boolean, boxes: Box[]): void {
  getDb().transaction((tx) => {
    tx.delete(textLabels).where(eq(textLabels.panelId, panelId)).run()
    tx.insert(textReviews).values({ panelId, textOnly }).onConflictDoUpdate({ target: textReviews.panelId, set: { textOnly } }).run()
    if (boxes.length > 0)
      tx.insert(textLabels)
        .values(boxes.map((b) => ({ ...b, panelId })))
        .run()
  })
}

/** The crop moved (`panels.updateBbox`): the stored boxes describe pixels that are no longer there. */
export function clearForPanel(panelId: number): void {
  getDb().transaction((tx) => {
    tx.delete(textLabels).where(eq(textLabels.panelId, panelId)).run()
    tx.delete(textReviews).where(eq(textReviews.panelId, panelId)).run()
  })
}

/** How many panels a person has checked, across every series: the size of the text set so far. */
export function countReviewedPanels(): number {
  return (
    getDb()
      .select({ n: sql<number>`count(*)` })
      .from(textReviews)
      .get()?.n ?? 0
  )
}
