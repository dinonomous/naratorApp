import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { faceDataChanged } from './faceData'
import { chapters, faceGroups, panelFaces, panels, type NewPanelFace, type PanelFace } from '../schema'

/**
 * Face-identification results, one row per detected face.
 *
 * There is no versioning here, unlike vision/narration/audio results: a
 * re-DETECTION replaces a panel's rows outright. Those tables keep history
 * because a stage's text output is expensive to regenerate and worth comparing;
 * these rows are a pure function of the panel image plus the current gallery, so
 * an old row is never the one you want — it just makes "which boxes are
 * current?" ambiguous for the renderer.
 *
 * A re-IDENTIFICATION (same boxes, grown gallery) updates the rows in place
 * instead — see `updateVerdicts`. The row id is what a group, a tagged
 * reference and a person's rejection are keyed on.
 */

/** Replaces every face row for `panelId`. Atomic, so a failed re-run can't leave a half-updated panel. */
export function replaceForPanel(panelId: number, faces: Omit<NewPanelFace, 'panelId'>[]): void {
  faceDataChanged()
  const db = getDb()
  db.transaction((tx) => {
    tx.delete(panelFaces).where(eq(panelFaces.panelId, panelId)).run()
    if (faces.length > 0)
      tx.insert(panelFaces)
        .values(faces.map((f) => ({ ...f, panelId })))
        .run()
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
  faceDataChanged()
  getDb().update(panelFaces).set({ name }).where(eq(panelFaces.id, id)).run()
}

/**
 * A person saying "this face is NOT `name`": clears the label and remembers the
 * name, so no automated pass puts it back (see `panel_faces.rejectedName`).
 */
export function rejectName(id: number, name: string): void {
  faceDataChanged()
  getDb().update(panelFaces).set({ name: null, rejectedName: name }).where(eq(panelFaces.id, id)).run()
}

/** True when a person has taken `name` off this face. Case-insensitive, like every name lookup here. */
export function isRejected(face: Pick<PanelFace, 'rejectedName'>, name: string): boolean {
  return Boolean(face.rejectedName) && face.rejectedName!.trim().toLowerCase() === name.trim().toLowerCase()
}

/**
 * Re-identification: new verdicts for faces whose boxes have not changed,
 * written ONTO the existing rows.
 *
 * `replaceForPanel` used to do this job too, by deleting and re-inserting, so
 * every castId re-run gave every face a new id. Everything keyed on that id
 * silently came loose: group membership (so a group someone had marked as
 * scenery came back unresolved, to be paid for again by castResolve), the
 * reference a tag had enrolled from the face (so un-tagging could no longer
 * remove it), and any rejection a person had made.
 */
export function updateVerdicts(rows: { id: number; name: string | null; best: string; gap: number }[]): void {
  faceDataChanged()
  if (rows.length === 0) return
  const db = getDb()
  db.transaction((tx) => {
    for (const { id, ...verdict } of rows) tx.update(panelFaces).set(verdict).where(eq(panelFaces.id, id)).run()
  })
}

/**
 * A series' encoded faces whose vector another encoder made: what `reembedStaleFaces` re-encodes after a model
 * swap. A null tag predates the column and counts as another encoder.
 */
export function listStaleFaces(
  seriesSlug: string,
  embeddingModel: string,
): { id: number; panelId: number; chapterId: number; x1: number; y1: number; x2: number; y2: number }[] {
  return getDb()
    .select({
      id: panelFaces.id,
      panelId: panelFaces.panelId,
      chapterId: panels.chapterId,
      x1: panelFaces.x1,
      y1: panelFaces.y1,
      x2: panelFaces.x2,
      y2: panelFaces.y2,
    })
    .from(panelFaces)
    .innerJoin(panels, eq(panels.id, panelFaces.panelId))
    .innerJoin(chapters, eq(chapters.id, panels.chapterId))
    .where(
      and(
        eq(chapters.seriesSlug, seriesSlug),
        sql`${panelFaces.embedding} is not null`,
        or(isNull(panelFaces.embeddingModel), ne(panelFaces.embeddingModel, embeddingModel)),
      ),
    )
    .all()
}

/** A new vector for an existing face: box, name, group and rejection are untouched. */
export function setEmbeddings(rows: { id: number; embedding: Buffer }[], embeddingModel: string): void {
  faceDataChanged()
  if (rows.length === 0) return
  getDb().transaction((tx) => {
    for (const { id, embedding } of rows) tx.update(panelFaces).set({ embedding, embeddingModel }).where(eq(panelFaces.id, id)).run()
  })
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
  faceDataChanged()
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
  faceDataChanged()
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

/** Faces in a series that no cast member claims — the resolution backlog. */
/**
 * Every face in a series that already says who it is — the examples
 * `faceVector.knnVote` names new faces from: faces carrying a name, plus faces
 * in a group a person or the resolver marked IGNORED (scenery, extras), which
 * vote for "nobody". One statement for the whole series; a long series is a few
 * thousand rows of 2KB vectors.
 */
export function listPoolFaces(
  seriesSlug: string,
  embeddingModel: string,
): { id: number; name: string | null; ignored: boolean; embedding: Buffer; chapterNumber: number }[] {
  return getDb()
    .select({
      id: panelFaces.id,
      name: panelFaces.name,
      ignored: sql<number>`${faceGroups.status} = 'ignored'`,
      embedding: panelFaces.embedding,
      chapterNumber: chapters.chapterNumber,
    })
    .from(panelFaces)
    .innerJoin(panels, eq(panels.id, panelFaces.panelId))
    .innerJoin(chapters, eq(chapters.id, panels.chapterId))
    .leftJoin(faceGroups, eq(faceGroups.id, panelFaces.groupId))
    .where(
      and(
        eq(chapters.seriesSlug, seriesSlug),
        sql`${panelFaces.embedding} is not null`,
        eq(panelFaces.embeddingModel, embeddingModel), // another encoder's vector is in another space
        sql`(${panelFaces.name} is not null or ${faceGroups.status} = 'ignored')`,
      ),
    )
    .all()
    .map((r) => ({ id: r.id, name: r.name, ignored: Boolean(r.ignored), embedding: r.embedding as Buffer, chapterNumber: r.chapterNumber }))
}

/** Chapters of a series castId has already run on — the ones re-identification can reach. */
export function listChapterIdsWithFaces(seriesSlug: string): { id: number; chapterNumber: number }[] {
  return getDb()
    .selectDistinct({ id: chapters.id, chapterNumber: chapters.chapterNumber })
    .from(panelFaces)
    .innerJoin(panels, eq(panels.id, panelFaces.panelId))
    .innerJoin(chapters, eq(chapters.id, panels.chapterId))
    .where(eq(chapters.seriesSlug, seriesSlug))
    .orderBy(chapters.chapterNumber)
    .all()
}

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
