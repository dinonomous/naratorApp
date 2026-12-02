import log from '~/core/logger'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as notesRepo from '~/shared/db/repository/characterNotes'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import { deleteAsset } from '~/shared/storage'
import { refreshSeriesEmbeddings } from './faceEmbedding'
import { isDescriptor } from './prompts'

/**
 * One-off registry repair. Two problems, both created by the old
 * name-is-identity flow and neither fixable by the new enrolment alone,
 * because the damaged rows are already in the database:
 *
 *  - DUPLICATES. A nickname the model returned ("Michael" for a member
 *    enrolled as "Mickey") missed the name lookup and forked a second member
 *    for a face already in the gallery. `Niccolo (Nico)`, `Valentine (Val)`
 *    and `Cassiel Angelini (Cassiel)` in the live registry are someone
 *    working around this by hand, in the name column.
 *  - DESCRIPTORS. `NPC`, `Older man`, `Spiky-haired boy` and friends were
 *    enrolled as characters because the old prompt invited "an unambiguous
 *    title/role". They are not people, so their centroids are meaningless —
 *    `NPC` in particular is a bucket of unrelated faces — and every one of
 *    them is fed back to the namer as a known character, teaching it that a
 *    descriptor is an acceptable answer.
 *
 * Both paths end in `refreshSeriesEmbeddings`, which is not optional: the
 * corpus mean is computed over the whole series' references, so removing or
 * moving any reference invalidates EVERY member's centroid, not just the ones
 * touched here (see faceEmbedding.ts).
 */

export interface MergeResult {
  winner: string
  loser: string
  facesRelabelled: number
  refsMoved: number
}

/**
 * Folds `loserId` into `winnerId`: the loser's references become the winner's,
 * its name becomes an alias so the story can keep using it, and every face
 * labelled with it is relabelled.
 *
 * References are MOVED, not deleted — they are real reference art of the same
 * person from a different chapter, which is exactly what the multi-reference
 * centroid wants (see cast_members.centroid). The asset files are therefore
 * kept; only the losing row goes.
 */
export async function mergeCastMembers(seriesSlug: string, winnerId: number, loserId: number): Promise<MergeResult> {
  if (winnerId === loserId) throw new Error('Cannot merge a cast member into itself')
  const winner = castRepo.getCastMember(winnerId)
  const loser = castRepo.getCastMember(loserId)
  if (!winner || !loser) throw new Error('Both cast members must exist')
  if (winner.seriesSlug !== seriesSlug || loser.seriesSlug !== seriesSlug) {
    throw new Error('Refusing to merge across series')
  }

  const refs = castRepo.listRefs(loserId)
  for (const ref of refs) {
    castRepo.insertRef({
      castMemberId: winnerId,
      assetId: ref.assetId,
      label: ref.label,
      chapterNumber: ref.chapterNumber,
    })
  }
  castRepo.deleteRefsByCastMember(loserId)

  // The loser's name, and anything that already resolved to it, must keep
  // resolving — that is the whole point of merging rather than deleting.
  // deleteCastMember cascades the loser's character notes, so they move first (the story keeps who they were).
  notesRepo.moveNotes(loserId, winnerId)
  castRepo.addAlias(winnerId, loser.name)
  for (const alias of castRepo.aliasesOf(loser)) castRepo.addAlias(winnerId, alias)

  const facesRelabelled = panelFacesRepo.renameAcrossSeries(seriesSlug, loser.name, winner.name)
  castRepo.deleteCastMember(loserId)

  await refreshSeriesEmbeddings(seriesSlug).catch((err) =>
    log.warn(`[Cast Maintenance] embeddings not refreshed after merge: ${(err as Error).message}`),
  )

  log.info(
    `[Cast Maintenance] merged "${loser.name}" into "${winner.name}": ` + `${refs.length} refs moved, ${facesRelabelled} faces relabelled`,
  )
  return { winner: winner.name, loser: loser.name, facesRelabelled, refsMoved: refs.length }
}

export interface PurgeResult {
  removed: string[]
  facesCleared: number
}

/**
 * Retires every member whose name is a descriptor rather than a person.
 *
 * Their faces are set back to unnamed rather than deleted: the detections are
 * real, and once the entry is gone the next castId grouping and castResolve get to decide
 * about them properly. Reference assets ARE deleted here, unlike in a merge —
 * a descriptor's reference is not art of a person, it is whatever face
 * happened to be enrolled first.
 *
 * `dryRun` lists what would go without touching anything, because this is
 * destructive and the descriptor test is a heuristic.
 */
export async function purgeDescriptorMembers(seriesSlug: string, dryRun = false): Promise<PurgeResult> {
  const doomed = castRepo.listCastMembersBySeries(seriesSlug).filter((m) => isDescriptor(m.name))
  const result: PurgeResult = { removed: doomed.map((m) => m.name), facesCleared: 0 }
  if (dryRun || doomed.length === 0) return result

  for (const member of doomed) {
    const refs = castRepo.listRefs(member.id)
    castRepo.deleteRefsByCastMember(member.id)
    for (const ref of refs)
      await deleteAsset(ref.assetId).catch((err) =>
        log.warn(`[cast] could not delete reference asset ${ref.assetId}: ${(err as Error).message}`),
      )
    result.facesCleared += panelFacesRepo.renameAcrossSeries(seriesSlug, member.name, null)
    castRepo.deleteCastMember(member.id)
  }

  await refreshSeriesEmbeddings(seriesSlug).catch((err) =>
    log.warn(`[Cast Maintenance] embeddings not refreshed after purge: ${(err as Error).message}`),
  )

  log.info(
    `[Cast Maintenance] purged ${doomed.length} descriptor entries [${result.removed.join(', ')}], ` +
      `${result.facesCleared} faces returned to unnamed`,
  )
  return result
}
