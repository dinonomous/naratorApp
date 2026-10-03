import { and, eq, gt, gte, lt, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { panels, type NewPanel, type Panel } from '../schema'

export function insertPanel(values: NewPanel): Panel {
  return getDb().insert(panels).values(values).returning().get()
}

/** Bulk insert for the chunk stage, which registers every detected panel at once. */
export function insertPanels(values: NewPanel[]): Panel[] {
  if (values.length === 0) return []
  return getDb().insert(panels).values(values).returning().all()
}

export function getPanel(id: number): Panel | undefined {
  return getDb().select().from(panels).where(eq(panels.id, id)).get()
}

export function listPanelsByChapter(chapterId: number): Panel[] {
  return getDb()
    .select()
    .from(panels)
    .where(eq(panels.chapterId, chapterId))
    .orderBy(panels.panelIndex)
    .all()
}

export function updatePanelBbox(
  id: number,
  bbox: { bboxX1: number; bboxY1: number; bboxX2: number; bboxY2: number },
): Panel | undefined {
  return getDb().update(panels).set(bbox).where(eq(panels.id, id)).returning().get()
}

/** `trimBbox` is JSON `[x1,y1,x2,y2]` in the panel crop's own pixel space; `null` clears it. */
export function updatePanelTrimBbox(id: number, trimBbox: string | null): Panel | undefined {
  return getDb().update(panels).set({ trimBbox }).where(eq(panels.id, id)).returning().get()
}

/** `autoTrimBbox`: same JSON as `trimBbox`; `null` means "not computed yet". */
export function updatePanelAutoTrimBbox(id: number, autoTrimBbox: string | null): Panel | undefined {
  return getDb().update(panels).set({ autoTrimBbox }).where(eq(panels.id, id)).returning().get()
}

export function updatePanelVideoEffect(id: number, videoEffect: string): Panel | undefined {
  return getDb().update(panels).set({ videoEffect }).where(eq(panels.id, id)).returning().get()
}

/** Bulk-assigns and returns what each panel had before, for the caller's Undo. */
export function setPanelVideoEffects(
  assignments: Array<{ panelId: number; effect: string }>,
): Array<{ panelId: number; previous: string }> {
  return getDb().transaction((tx) => {
    const previous: Array<{ panelId: number; previous: string }> = []
    for (const { panelId, effect } of assignments) {
      const before = tx.select({ videoEffect: panels.videoEffect }).from(panels).where(eq(panels.id, panelId)).get()
      previous.push({ panelId, previous: before?.videoEffect ?? '' })
      tx.update(panels).set({ videoEffect: effect }).where(eq(panels.id, panelId)).run()
    }
    return previous
  })
}

/**
 * Deletes only the panel row. The caller is responsible for any dependent
 * vision/narration/audio result rows — this stays a bare row delete so it
 * composes with whichever cleanup a given call site needs, rather than
 * guessing at cascade behavior here.
 */
export function deletePanel(id: number): void {
  getDb().delete(panels).where(eq(panels.id, id)).run()
}

/**
 * Reading-order insertion point for a newly-drawn bbox: the number of
 * existing panels positioned above it on the page, 1-indexed.
 */
export function countPanelsAbove(chapterId: number, y1: number): number {
  const row = getDb()
    .select({ count: sql<number>`count(*)` })
    .from(panels)
    .where(and(eq(panels.chapterId, chapterId), lt(panels.bboxY1, y1)))
    .get()
  return row?.count ?? 0
}

/**
 * Makes room for a new panel at `fromIndex` by shifting every panel at or
 * after it up by one. Goes through a `+1000` offset first because
 * `(chapter_id, panel_index)` has a unique index — shifting in place would
 * collide with the row currently occupying the target slot mid-update.
 */
export function shiftPanelIndexesUp(chapterId: number, fromIndex: number): void {
  const db = getDb()
  db.update(panels)
    .set({ panelIndex: sql`${panels.panelIndex} + 1000` })
    .where(and(eq(panels.chapterId, chapterId), gte(panels.panelIndex, fromIndex)))
    .run()
  db.update(panels)
    .set({ panelIndex: sql`${panels.panelIndex} - 999` })
    .where(and(eq(panels.chapterId, chapterId), gte(panels.panelIndex, fromIndex + 1000)))
    .run()
}

/**
 * Closes the gap left by a deleted panel: every panel after it shifts down by
 * one to keep indices contiguous. Safe
 * without the two-phase offset dance since shifting down never collides
 * (the deleted row's slot is already vacated).
 */
export function shiftPanelIndexesDown(chapterId: number, afterIndex: number): void {
  getDb()
    .update(panels)
    .set({ panelIndex: sql`${panels.panelIndex} - 1` })
    .where(and(eq(panels.chapterId, chapterId), gt(panels.panelIndex, afterIndex)))
    .run()
}
