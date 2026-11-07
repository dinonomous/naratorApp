import { and, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { faceDataChanged } from './faceData'
import {
  castMemberRefs,
  castMembers,
  faceGroups,
  panelFaces,
  type CastMember,
  type CastMemberRef,
  type NewCastMember,
  type NewCastMemberRef,
} from '../schema'

/**
 * Replaces the former repository/characters.ts + repository/characterReferences.ts.
 */

export function insertCastMember(values: NewCastMember): CastMember {
  faceDataChanged()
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

/** Parsed `aliases`, tolerant of a malformed blob — a bad column must not break identity lookup. */
export function aliasesOf(member: CastMember): string[] {
  try {
    const parsed: unknown = JSON.parse(member.aliases || '[]')
    return Array.isArray(parsed) ? parsed.filter((a): a is string => typeof a === 'string') : []
  } catch {
    console.warn(`[cast] cast member ${member.id} has a malformed aliases column; ignoring it`)
    return []
  }
}

/**
 * Resolve a name to an identity, checking aliases as well as the canonical
 * name, case-insensitively.
 *
 * Use this instead of `getCastMemberByName` wherever a name arrives from a
 * model. `getCastMemberByName` matches the canonical name exactly, so
 * "Michael" for a member enrolled as "Mickey" returns undefined and the caller
 * creates a duplicate identity for a face already in the gallery.
 */
export function findByNameOrAlias(seriesSlug: string, name: string): CastMember | undefined {
  const needle = name.trim().toLowerCase()
  if (!needle) return undefined
  return listCastMembersBySeries(seriesSlug).find(
    (m) => m.name.trim().toLowerCase() === needle || aliasesOf(m).some((a) => a.trim().toLowerCase() === needle),
  )
}

/**
 * Records another name for an existing identity. No-op when it already matches
 * the canonical name or a known alias. Returns true when something was added.
 */
export function addAlias(memberId: number, name: string): boolean {
  faceDataChanged()
  const clean = name.trim()
  if (!clean) return false
  const member = getCastMember(memberId)
  if (!member) return false
  const known = [member.name, ...aliasesOf(member)].map((a) => a.trim().toLowerCase())
  if (known.includes(clean.toLowerCase())) return false
  const next = [...aliasesOf(member), clean]
  getDb()
    .update(castMembers)
    .set({ aliases: JSON.stringify(next) })
    .where(eq(castMembers.id, memberId))
    .run()
  return true
}

/**
 * Cast members castId actually detected on the given panels — the join between
 * `panel_faces.name` and `cast_members.name`, done in SQL.
 *
 * Name-matched rather than id-matched because `panel_faces` stores the name
 * castId resolved, not a cast_members FK. Case-insensitive for the same reason
 * the old JS version lowercased both sides: castId and manual tagging don't
 * agree on capitalization.
 */
export function listCastMembersOnPanels(seriesSlug: string, panelIds: number[]): CastMember[] {
  if (panelIds.length === 0) return []
  return getDb()
    .selectDistinct(getTableColumns(castMembers))
    .from(castMembers)
    .innerJoin(panelFaces, sql`lower(${panelFaces.name}) = lower(${castMembers.name})`)
    .where(and(eq(castMembers.seriesSlug, seriesSlug), inArray(panelFaces.panelId, panelIds)))
    .all()
}

export function updateCastMember(id: number, values: Partial<Omit<NewCastMember, 'id' | 'seriesSlug'>>): CastMember | undefined {
  faceDataChanged()
  return getDb().update(castMembers).set(values).where(eq(castMembers.id, id)).returning().get()
}

/** Deletes only the member row — caller cleans up its refs/assets. */
/**
 * `face_groups.cast_member_id` is cleared first — it is an FK, so a member a
 * group still points at cannot be deleted. Done here rather than in the two
 * callers (`characters.remove`, `characters.removeAll`) so neither can forget.
 */
export function deleteCastMember(id: number): void {
  faceDataChanged()
  const db = getDb()
  db.transaction((tx) => {
    tx.update(faceGroups).set({ status: 'unresolved', castMemberId: null, resolvedBy: null }).where(eq(faceGroups.castMemberId, id)).run()
    tx.delete(castMembers).where(eq(castMembers.id, id)).run()
  })
}

// --- references ---------------------------------------------------------------

export function insertRef(values: NewCastMemberRef): CastMemberRef {
  faceDataChanged()
  return getDb().insert(castMemberRefs).values(values).returning().get()
}

export function listRefs(castMemberId: number): CastMemberRef[] {
  return getDb().select().from(castMemberRefs).where(eq(castMemberRefs.castMemberId, castMemberId)).all()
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
      sourceFaceId: castMemberRefs.sourceFaceId,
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
  faceDataChanged()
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

/**
 * The reference a given detected face was tagged into, if any.
 *
 * Un-tagging that face has to take its reference back out, or a wrong tag
 * poisons the member's centroid permanently — see `cast_member_refs.sourceFaceId`.
 */
export function findRefBySourceFace(sourceFaceId: number): CastMemberRef | undefined {
  return getDb().select().from(castMemberRefs).where(eq(castMemberRefs.sourceFaceId, sourceFaceId)).get()
}

/** Row delete only — delete each ref's `assetId` via storage first, this doesn't. */
export function deleteRefsByCastMember(castMemberId: number): void {
  faceDataChanged()
  getDb().delete(castMemberRefs).where(eq(castMemberRefs.castMemberId, castMemberId)).run()
}

export function getRef(id: number): CastMemberRef | undefined {
  return getDb().select().from(castMemberRefs).where(eq(castMemberRefs.id, id)).get()
}

/** Row delete only — delete the ref's `assetId` via storage first, this doesn't. */
export function deleteRef(id: number): void {
  faceDataChanged()
  getDb().delete(castMemberRefs).where(eq(castMemberRefs.id, id)).run()
}
