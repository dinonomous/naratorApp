import { and, eq, inArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { chapters, panelFaces, panels, type NewPanelFace, type PanelFace } from '../schema'

/**
 * Face-identification results, one row per detected face.
 *
 * There is no versioning here, unlike vision/narration/audio results: a re-run
 * replaces a panel's rows outright. Those tables keep history because a stage's
 * text output is expensive to regenerate and worth comparing; these rows are a
 * pure function of the panel image plus the current gallery, so an old row is
 * never the one you want — it just makes "which boxes are current?" ambiguous
 * for the renderer.
 */

/** Replaces every face row for `panelId`. Atomic, so a failed re-run can't leave a half-updated panel. */
export function replaceForPanel(panelId: number, faces: Omit<NewPanelFace, 'panelId'>[]): void {
  const db = getDb()
  db.transaction((tx) => {
    tx.delete(panelFaces).where(eq(panelFaces.panelId, panelId)).run()
    if (faces.length > 0) tx.insert(panelFaces).values(faces.map((f) => ({ ...f, panelId }))).run()
  })
}

export function listByPanel(panelId: number): PanelFace[] {
  return getDb().select().from(panelFaces).where(eq(panelFaces.panelId, panelId)).all()
}

export function getById(id: number): PanelFace | undefined {
  return getDb().select().from(panelFaces).where(eq(panelFaces.id, id)).get()
}

/**
 * Manual correction path: the renderer lets a user click a detected face and
 * assign, confirm, or unassign its identity directly, rather than waiting for
 * castId to re-run over the whole chapter. `null` clears the label.
 *
 * Only `name` changes — `best`/`gap`/`detectConf` stay as the model's original
 * record of what it actually thought, which is what makes a bad threshold
 * diagnosable later.
 */
export function setName(id: number, name: string | null): void {
  getDb().update(panelFaces).set({ name }).where(eq(panelFaces.id, id)).run()
}

/** All faces for many panels in one query — the chapter view needs every panel's boxes at once. */
export function listByPanelIds(panelIds: number[]): Map<number, PanelFace[]> {
  const byPanel = new Map<number, PanelFace[]>()
  if (panelIds.length === 0) return byPanel

  for (const face of getDb().select().from(panelFaces).where(inArray(panelFaces.panelId, panelIds)).all()) {
    if (!byPanel.has(face.panelId)) byPanel.set(face.panelId, [])
    byPanel.get(face.panelId)!.push(face)
  }
  return byPanel
}

export function deleteByPanel(panelId: number): void {
  getDb().delete(panelFaces).where(eq(panelFaces.panelId, panelId)).run()
}

/**
 * Rewrites every face labelled `from` to `to` across a series, or clears the
 * label when `to` is null. Case-insensitive on `from`, because castId and
 * manual tagging disagree on capitalisation (the same reason
 * `listCastMembersOnPanels` lowercases both sides).
 *
 * Scoped through panels -> chapters so one series' merge cannot touch another's
 * faces. Returns the number of rows changed.
 */
export function renameAcrossSeries(seriesSlug: string, from: string, to: string | null): number {
  const result = getDb()
    .update(panelFaces)
    .set({ name: to })
    .where(
      and(
        sql`lower(${panelFaces.name}) = lower(${from})`,
        inArray(
          panelFaces.panelId,
          getDb()
            .select({ id: panels.id })
            .from(panels)
            .innerJoin(chapters, eq(chapters.id, panels.chapterId))
            .where(eq(chapters.seriesSlug, seriesSlug)),
        ),
      ),
    )
    .run()
  return result.changes
}

/** Faces in a series that no cast member claims — the castEnroll backlog. */
export function countUnnamedFaces(seriesSlug: string): number {
  const row = getDb()
    .select({ n: sql<number>`count(*)` })
    .from(panelFaces)
    .innerJoin(panels, eq(panels.id, panelFaces.panelId))
    .innerJoin(chapters, eq(chapters.id, panels.chapterId))
    .where(and(eq(chapters.seriesSlug, seriesSlug), sql`${panelFaces.name} is null`))
    .get()
  return Number(row?.n ?? 0)
}
