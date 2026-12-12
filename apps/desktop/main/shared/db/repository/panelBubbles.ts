import { eq, inArray } from 'drizzle-orm'
import { getDb } from '../connection'
import { panelBubbles, panels, type NewPanelBubble, type PanelBubble } from '../schema'

/**
 * Speech bubbles / free text per panel (facebubble detector). Like panel_faces there is no
 * history: a re-detection replaces a panel's rows, and the panel's `bubblesModel` marker is
 * written in the same transaction, so "detected, zero bubbles" is distinguishable from "never ran".
 */

export function listByPanelIds(panelIds: number[]): Map<number, PanelBubble[]> {
  const byPanel = new Map<number, PanelBubble[]>()
  if (panelIds.length === 0) return byPanel
  for (const row of getDb().select().from(panelBubbles).where(inArray(panelBubbles.panelId, panelIds)).orderBy(panelBubbles.id).all()) {
    const rows = byPanel.get(row.panelId)
    if (rows) rows.push(row)
    else byPanel.set(row.panelId, [row])
  }
  return byPanel
}

/** Replaces the panel's rows and records which detector vintage wrote them. Atomic. */
export function replaceForPanel(panelId: number, rows: Omit<NewPanelBubble, 'panelId' | 'model'>[], model: string): void {
  getDb().transaction((tx) => {
    tx.delete(panelBubbles).where(eq(panelBubbles.panelId, panelId)).run()
    if (rows.length > 0)
      tx.insert(panelBubbles)
        .values(rows.map((r) => ({ ...r, panelId, model })))
        .run()
    tx.update(panels).set({ bubblesModel: model }).where(eq(panels.id, panelId)).run()
  })
}

/**
 * The panel's faces were cleared (a chapter reset), so its detection must run again: castId treats a current
 * `bubblesModel` with no face rows as "detected, found no face" and skips it. Keeps the auto frame and the
 * text-only verdict, which describe pixels that did not move.
 */
export function clearDetection(panelId: number): void {
  getDb().transaction((tx) => {
    tx.delete(panelBubbles).where(eq(panelBubbles.panelId, panelId)).run()
    tx.update(panels).set({ bubblesModel: null }).where(eq(panels.id, panelId)).run()
  })
}

/** The crop changed (`panels.updateBbox`): bubbles and the auto frame described pixels that moved. */
export function clearForPanel(panelId: number): void {
  getDb().transaction((tx) => {
    tx.delete(panelBubbles).where(eq(panelBubbles.panelId, panelId)).run()
    tx.update(panels).set({ bubblesModel: null, autoTrimBbox: null, textOnly: null, frameCheck: null }).where(eq(panels.id, panelId)).run()
  })
}
