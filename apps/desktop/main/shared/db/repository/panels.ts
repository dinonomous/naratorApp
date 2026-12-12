import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { faceDataChanged } from './faceData'
import { chapters, panels, type NewPanel, type Panel } from '../schema'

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
  return getDb().select().from(panels).where(eq(panels.chapterId, chapterId)).orderBy(panels.panelIndex).all()
}

/** What a short's script is validated against: every panel of these chapters, with its chapter number and text-only verdict. One query. */
export function listPanelContext(seriesSlug: string, chapterNumbers: number[]): Map<number, { chapterNumber: number; textOnly: boolean }> {
  if (chapterNumbers.length === 0) return new Map()
  const rows = getDb()
    .select({ id: panels.id, chapterNumber: chapters.chapterNumber, textOnly: panels.textOnly })
    .from(panels)
    .innerJoin(chapters, eq(chapters.id, panels.chapterId))
    .where(and(eq(chapters.seriesSlug, seriesSlug), inArray(chapters.chapterNumber, chapterNumbers)))
    .all()
  return new Map(rows.map((r) => [r.id, { chapterNumber: r.chapterNumber, textOnly: !!r.textOnly }]))
}

export function updatePanelBbox(id: number, bbox: { bboxX1: number; bboxY1: number; bboxX2: number; bboxY2: number }): Panel | undefined {
  return getDb().update(panels).set(bbox).where(eq(panels.id, id)).returning().get()
}

/** `trimBbox` is JSON `[x1,y1,x2,y2]` in the panel crop's own pixel space; `null` clears it. */
export function updatePanelTrimBbox(id: number, trimBbox: string | null): Panel | undefined {
  return getDb().update(panels).set({ trimBbox }).where(eq(panels.id, id)).returning().get()
}

/** castId's "this panel is only lettering" verdict (shared/media/textOnlyPanel.ts). */
export function updatePanelTextOnly(id: number, textOnly: boolean): void {
  getDb().update(panels).set({ textOnly }).where(eq(panels.id, id)).run()
}

/** `autoTrimBbox`: same JSON as `trimBbox`; `null` means "not computed yet". */
export function updatePanelAutoTrimBbox(id: number, autoTrimBbox: string | null): Panel | undefined {
  return getDb().update(panels).set({ autoTrimBbox }).where(eq(panels.id, id)).returning().get()
}

/** frameCheck's answer, JSON {choice, reason} (schema `panels.frame_check`). */
export function updatePanelFrameCheck(id: number, frameCheck: string): void {
  getDb().update(panels).set({ frameCheck }).where(eq(panels.id, id)).run()
}

/** The editor's per-panel opt-out from text removal (features/cleaning). */
export function updatePanelKeepText(id: number, keepText: boolean): Panel | undefined {
  return getDb().update(panels).set({ keepText }).where(eq(panels.id, id)).returning().get()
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
  faceDataChanged()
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

/** A hand-drawn panel, inserted at its reading-order slot (by its top edge); the panels below it move down one. */
export function insertPanelInOrder(values: Omit<NewPanel, 'panelIndex'> & { bboxY1: number }): Panel {
  return getDb().transaction(() => {
    const panelIndex = countPanelsAbove(values.chapterId, values.bboxY1) + 1
    shiftPanelIndexesUp(values.chapterId, panelIndex)
    return insertPanel({ ...values, panelIndex })
  })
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
 * Renumbers a chapter's panels 1..n in their current order, closing any gap a
 * deleted panel left, and returns n. Shifting down by one in place is NOT safe:
 * SQLite checks the `(chapter_id, panel_index)` unique index row by row in
 * scan order, and once a panel has been added by hand rowid order no longer
 * matches index order, so `index - 1` can land on a row not yet moved. Hence
 * the same offset-first dance as `shiftPanelIndexesUp`. Renumbering the whole
 * chapter (rather than "everything after X") also heals chapters an earlier
 * failed delete left with a gap.
 */
export function renumberPanels(chapterId: number): number {
  return getDb().transaction((tx) => {
    tx.update(panels)
      .set({ panelIndex: sql`${panels.panelIndex} + 100000` })
      .where(eq(panels.chapterId, chapterId))
      .run()
    tx.run(sql`
      UPDATE panels SET panel_index = r.rn
      FROM (SELECT id, row_number() OVER (ORDER BY panel_index) AS rn FROM panels WHERE chapter_id = ${chapterId}) AS r
      WHERE panels.id = r.id`)
    return (
      tx
        .select({ n: sql<number>`count(*)` })
        .from(panels)
        .where(eq(panels.chapterId, chapterId))
        .get()?.n ?? 0
    )
  })
}
