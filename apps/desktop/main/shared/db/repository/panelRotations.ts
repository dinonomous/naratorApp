import { eq, inArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { panelRotations } from '../schema'

/** Hand-checked panel orientation (see `panel_rotations` in the schema): clockwise quarter turns to upright. */

export function listForPanels(panelIds: number[]): Map<number, number> {
  const byPanel = new Map<number, number>()
  if (panelIds.length === 0) return byPanel
  for (const row of getDb().select().from(panelRotations).where(inArray(panelRotations.panelId, panelIds)).all())
    byPanel.set(row.panelId, row.quarterTurns)
  return byPanel
}

export function getForPanel(panelId: number): number {
  return (
    getDb().select({ quarterTurns: panelRotations.quarterTurns }).from(panelRotations).where(eq(panelRotations.panelId, panelId)).get()
      ?.quarterTurns ?? 0
  )
}

export function setForPanel(panelId: number, quarterTurns: number): void {
  getDb()
    .insert(panelRotations)
    .values({ panelId, quarterTurns })
    .onConflictDoUpdate({ target: panelRotations.panelId, set: { quarterTurns } })
    .run()
}

/** How many panels a person has checked, across every series: the size of the rotation label set so far. */
export function countCheckedPanels(): number {
  return (
    getDb()
      .select({ n: sql<number>`count(*)` })
      .from(panelRotations)
      .get()?.n ?? 0
  )
}
