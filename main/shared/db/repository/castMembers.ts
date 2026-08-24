import { and, desc, eq } from 'drizzle-orm'
import { getDb } from '../index'
import {
  castMemberRefs,
  castMembers,
  characterReferences,
  characters,
  type CastMember,
  type CastMemberRef,
  type NewCastMember,
  type NewCastMemberRef,
} from '../schema'

/**
 * Replaces repository/characters.ts + repository/characterReferences.ts. Both
 * old modules stay in place until the old tables are dropped, so a half-migrated
 * tree still compiles and the cutover can be reverted per call site.
 */

export function insertCastMember(values: NewCastMember): CastMember {
  return getDb().insert(castMembers).values(values).returning().get()
}

export function getCastMember(id: number): CastMember | undefined {
  return getDb().select().from(castMembers).where(eq(castMembers.id, id)).get()
}

export function getCastMemberByName(seriesSlug: string, name: string): CastMember | undefined {
  return getDb()
    .select()
    .from(castMembers)
    .where(and(eq(castMembers.seriesSlug, seriesSlug), eq(castMembers.name, name)))
    .get()
}

export function listCastMembersBySeries(seriesSlug: string): CastMember[] {
  return getDb().select().from(castMembers).where(eq(castMembers.seriesSlug, seriesSlug)).all()
}

export function updateCastMember(
  id: number,
  values: Partial<Omit<NewCastMember, 'id' | 'seriesSlug'>>,
): CastMember | undefined {
  return getDb().update(castMembers).set(values).where(eq(castMembers.id, id)).returning().get()
}

/** Deletes only the member row — caller cleans up its refs/assets. */
export function deleteCastMember(id: number): void {
  getDb().delete(castMembers).where(eq(castMembers.id, id)).run()
}

// --- references ---------------------------------------------------------------

export function insertRef(values: NewCastMemberRef): CastMemberRef {
  return getDb().insert(castMemberRefs).values(values).returning().get()
}

export function listRefs(castMemberId: number): CastMemberRef[] {
  return getDb()
    .select()
    .from(castMemberRefs)
    .where(eq(castMemberRefs.castMemberId, castMemberId))
    .all()
}

/** Every reference in a series, with its owning member — the whole gallery in one query. */
export function listRefsBySeries(seriesSlug: string): (CastMemberRef & { seriesSlug: string })[] {
  return getDb()
    .select({
      id: castMemberRefs.id,
      castMemberId: castMemberRefs.castMemberId,
      assetId: castMemberRefs.assetId,
      label: castMemberRefs.label,
      embedding: castMemberRefs.embedding,
      chapterNumber: castMemberRefs.chapterNumber,
      createdAt: castMemberRefs.createdAt,
      seriesSlug: castMembers.seriesSlug,
    })
    .from(castMemberRefs)
    .innerJoin(castMembers, eq(castMemberRefs.castMemberId, castMembers.id))
    .where(eq(castMembers.seriesSlug, seriesSlug))
    .all()
}

export function setRefEmbedding(id: number, embedding: Buffer | null): void {
  getDb().update(castMemberRefs).set({ embedding }).where(eq(castMemberRefs.id, id)).run()
}

/**
 * One reference image for the LLM vision prompt, which inlines a single face per
 * character — N references would multiply the image tokens on every vision call.
 * The CV matcher wants `listRefs` instead. Same table, two deliberately
 * different queries; don't collapse them.
 */
export function getPrimaryRef(castMemberId: number): CastMemberRef | undefined {
  return getDb()
    .select()
    .from(castMemberRefs)
    .where(eq(castMemberRefs.castMemberId, castMemberId))
    .orderBy(desc(castMemberRefs.id))
    .limit(1)
    .get()
}

/** Row delete only — delete each ref's `assetId` via storage first, this doesn't. */
export function deleteRefsByCastMember(castMemberId: number): void {
  getDb().delete(castMemberRefs).where(eq(castMemberRefs.castMemberId, castMemberId)).run()
}

/**
 * TRANSITIONAL — delete together with the `characters`/`character_references`
 * tables themselves (migration step 4), along with backfillCastMembers.js.
 *
 * While both schemas coexist the old tables are write-dead but still hold FK
 * references to the same assets, so deleting a member's asset fails with
 * `FOREIGN KEY constraint failed` unless the legacy rows go first. Verified
 * against a copy of the real DB, not assumed.
 *
 * `backfillCastMembers.js` copied ids verbatim, so a member's legacy rows are
 * the ones with the same id — no lookup table needed.
 */
export function purgeLegacyRows(castMemberId: number): void {
  const db = getDb()
  db.delete(characterReferences).where(eq(characterReferences.characterId, castMemberId)).run()
  db.delete(characters).where(eq(characters.id, castMemberId)).run()
}
