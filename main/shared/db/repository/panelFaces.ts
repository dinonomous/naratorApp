import { eq, inArray } from 'drizzle-orm'
import { getDb } from '../index'
import { panelFaces, type NewPanelFace, type PanelFace } from '../schema'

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
