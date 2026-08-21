import { and, desc, eq } from 'drizzle-orm'
import { getDb } from '../index'
import { artifacts, type Artifact } from '../schema'
import { updateChapter } from './chapters'
import { updateSeries } from './series'

/**
 * Recording an artifact always goes through one of these explicit, named
 * functions — never a generic `record(role, ...)` dispatcher — because each
 * role has its own side effect on the owning row (mirroring Python's
 * `register_artifact()`), and a generic dispatcher makes those side effects
 * easy to silently drop. See schema.ts for the `role` vs `assets.kind`
 * distinction this table is built around.
 */

export function recordChapterVideo(chapterId: number, assetId: string): Artifact {
  const artifact = getDb()
    .insert(artifacts)
    .values({ entityType: 'chapter', entityId: String(chapterId), role: 'chapter_video', assetId })
    .returning()
    .get()
  updateChapter(chapterId, { videoAssetId: assetId, status: 'complete' })
  return artifact
}

export function recordFullRecap(seriesSlug: string, assetId: string): Artifact {
  return getDb()
    .insert(artifacts)
    .values({ entityType: 'series', entityId: seriesSlug, role: 'full_recap', assetId })
    .returning()
    .get()
}

export function recordThumbnail(seriesSlug: string, assetId: string): Artifact {
  const artifact = getDb()
    .insert(artifacts)
    .values({ entityType: 'series', entityId: seriesSlug, role: 'thumbnail', assetId })
    .returning()
    .get()
  updateSeries(seriesSlug, { thumbnailAssetId: assetId })
  return artifact
}

/**
 * Latest artifact for one (entityType, entityId, role) — used before
 * re-rendering a chapter video or the full recap, to find the prior asset id
 * `storage/lifecycle.ts`'s `replaceAsset()` needs to clean up.
 */
export function getLatestArtifact(
  entityType: Artifact['entityType'],
  entityId: string,
  role: Artifact['role'],
): Artifact | undefined {
  return getDb()
    .select()
    .from(artifacts)
    .where(and(eq(artifacts.entityType, entityType), eq(artifacts.entityId, entityId), eq(artifacts.role, role)))
    .orderBy(desc(artifacts.id))
    .limit(1)
    .get()
}

/**
 * Row delete only, scoped to one role — unlike `deleteByEntity`, this never
 * touches a series' other role (e.g. `thumbnail` alongside `full_recap`).
 * `chapter_video`/`full_recap` are "latest wins, replace not append" (like
 * `audio_results`, not like vision/narration results): the asset FK means an
 * appended row without deleting the old one would leak the old video file,
 * so callers clear the old row here before `replaceAsset()` deletes the
 * asset it pointed to.
 */
export function deleteByEntityAndRole(
  entityType: Artifact['entityType'],
  entityId: string,
  role: Artifact['role'],
): void {
  getDb()
    .delete(artifacts)
    .where(and(eq(artifacts.entityType, entityType), eq(artifacts.entityId, entityId), eq(artifacts.role, role)))
    .run()
}

export function listArtifacts(
  entityType: Artifact['entityType'],
  entityId: string,
  role?: Artifact['role'],
): Artifact[] {
  const conditions = [eq(artifacts.entityType, entityType), eq(artifacts.entityId, entityId)]
  if (role) conditions.push(eq(artifacts.role, role))
  return getDb()
    .select()
    .from(artifacts)
    .where(and(...conditions))
    .all()
}

/**
 * Row delete only — `entityId` has no FK constraint (it's polymorphic, see
 * schema.ts), so nothing stops a stale row from lingering after its owning
 * chapter/series is gone; callers that delete a chapter/series should call
 * this too. Doesn't touch the referenced assets — delete those first.
 */
export function deleteByEntity(entityType: Artifact['entityType'], entityId: string): void {
  getDb()
    .delete(artifacts)
    .where(and(eq(artifacts.entityType, entityType), eq(artifacts.entityId, entityId)))
    .run()
}
