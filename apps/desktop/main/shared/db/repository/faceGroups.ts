import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { faceGroups, panelFaces, panels, type FaceGroup, type PanelFace } from '../schema'

/**
 * Face groups: one row per identity `castId` clustered out of a chapter's
 * unnamed faces. Membership lives on `panel_faces.group_id`.
 */

/**
 * Replaces the chapter's whole grouping. Transactional — a failed re-run must
 * not leave half a chapter pointing at deleted groups.
 */
export function replaceForChapter(
  chapterId: number,
  groups: number[][],
  meta: { simThreshold: number; embeddingModel: string },
): void {
  const db = getDb()
  db.transaction((tx) => {
    clearChapter(tx, chapterId)
    for (const faceIds of groups) {
      if (faceIds.length === 0) continue
      const group = tx.insert(faceGroups).values({ chapterId, ...meta }).returning().get()
      tx.update(panelFaces).set({ groupId: group.id }).where(inArray(panelFaces.id, faceIds)).run()
    }
  })
}

/**
 * Drops a chapter's groups. `panel_faces.group_id` is an FK, so membership is
 * detached first or the delete fails — the same ordering `deleteCastMember`
 * needs on the other side of the table.
 */
export function deleteForChapter(chapterId: number): void {
  const db = getDb()
  db.transaction((tx) => clearChapter(tx, chapterId))
}

type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0]

function clearChapter(tx: Tx, chapterId: number): void {
  const ids = tx.select({ id: faceGroups.id }).from(faceGroups).where(eq(faceGroups.chapterId, chapterId)).all()
  if (ids.length === 0) return
  tx.update(panelFaces)
    .set({ groupId: null })
    .where(inArray(panelFaces.groupId, ids.map((g) => g.id)))
    .run()
  tx.delete(faceGroups).where(eq(faceGroups.chapterId, chapterId)).run()
}

export function getGroup(id: number): FaceGroup | undefined {
  return getDb().select().from(faceGroups).where(eq(faceGroups.id, id)).get()
}

/** A chapter's groups with their faces — two statements, not 1+N. */
export function listByChapter(chapterId: number): { group: FaceGroup; faces: PanelFace[] }[] {
  const db = getDb()
  const groups = db.select().from(faceGroups).where(eq(faceGroups.chapterId, chapterId)).all()
  if (groups.length === 0) return []

  const byGroup = new Map<number, PanelFace[]>(groups.map((g) => [g.id, []]))
  const faces = db
    .select()
    .from(panelFaces)
    .where(inArray(panelFaces.groupId, groups.map((g) => g.id)))
    .all()
  for (const face of faces) byGroup.get(face.groupId!)?.push(face)

  return groups.map((group) => ({ group, faces: byGroup.get(group.id) ?? [] }))
}

export function listFaces(groupId: number): PanelFace[] {
  return getDb().select().from(panelFaces).where(eq(panelFaces.groupId, groupId)).all()
}

export function resolveAsNamed(id: number, castMemberId: number, by: 'human' | 'model'): void {
  getDb().update(faceGroups).set({ status: 'named', castMemberId, resolvedBy: by }).where(eq(faceGroups.id, id)).run()
}

/**
 * Puts an ignored group back in the queue.
 *
 * Only ignored groups — undoing a NAME would have to unpick its references and
 * the names written onto its faces, which is the registry's job, not a status
 * flip. Exists because a model pass ignores most groups at once, and a decision
 * nobody can review is a decision nobody can trust.
 */
export function reopen(id: number): void {
  getDb()
    .update(faceGroups)
    .set({ status: 'unresolved', castMemberId: null, resolvedBy: null })
    .where(and(eq(faceGroups.id, id), eq(faceGroups.status, 'ignored')))
    .run()
}

export function markIgnored(id: number, by: 'human' | 'model'): void {
  getDb()
    .update(faceGroups)
    .set({ status: 'ignored', castMemberId: null, resolvedBy: by })
    .where(eq(faceGroups.id, id))
    .run()
}

/**
 * Unnamed faces in a chapter that carry no group — the "groups are stale" hint.
 *
 * A bbox edit drops a panel's faces (`panels.updateBbox`), so re-detection
 * leaves ungrouped rows behind and can empty a group entirely. Re-running
 * castId rebuilds both.
 */
export function countUngroupedFaces(chapterId: number): number {
  const row = getDb()
    .select({ n: sql<number>`count(*)` })
    .from(panelFaces)
    .innerJoin(panels, eq(panels.id, panelFaces.panelId))
    .where(and(eq(panels.chapterId, chapterId), isNull(panelFaces.name), isNull(panelFaces.groupId)))
    .get()
  return Number(row?.n ?? 0)
}
