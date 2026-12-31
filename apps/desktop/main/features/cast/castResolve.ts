import { TRPCError } from '@trpc/server'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as faceGroupsRepo from '~/shared/db/repository/faceGroups'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import { hasChapterImage } from '~/shared/media/chapterImageSource'
import { upsertCharacterFace } from './castRegistry'
import { loadGallery } from './faceIndex'
import { admissibleRefs, centroidOf, fromBlob, meanVector, pickReferenceFaces, REFS_PER_IDENTITY } from './faceVector'

/**
 * Attaches a group to a cast member, creating it when only a name is given.
 * Returns the member's id.
 *
 * The ONE naming path: a person names a group in the chapter page; its faces get that name and its best
 * faces are enrolled as references. Nothing automatic enters the gallery.
 *
 * References are admitted by `admissibleRefs` (does this face look more like
 * this identity than like anyone else already enrolled?) and then chosen for
 * SPREAD by `pickReferenceFaces`. A group is admitted at `groupSim`, which is
 * looser than a reference may be, and a wrong reference poisons the centroid
 * permanently.
 */
export async function nameGroup(input: { groupId: number; castMemberId?: number; name?: string; description?: string }): Promise<number> {
  const group = faceGroupsRepo.getGroup(input.groupId)
  if (!group) throw new TRPCError({ code: 'NOT_FOUND', message: `No such face group: ${input.groupId}` })
  const chapter = chaptersRepo.getChapter(group.chapterId)
  if (!chapter || !hasChapterImage(chapter)) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'Chapter has no raw image' })
  }

  const existing = input.castMemberId ? castRepo.getCastMember(input.castMemberId) : undefined
  if (input.castMemberId && !existing) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `No such character: ${input.castMemberId}` })
  }
  const name = existing?.name ?? input.name?.trim()
  if (!name) throw new TRPCError({ code: 'BAD_REQUEST', message: 'A group needs a name or a cast member' })

  const faces = faceGroupsRepo.listFaces(input.groupId).filter((f) => f.embedding)
  if (faces.length === 0) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Group has no embedded faces' })

  const vectorOf = (f: (typeof faces)[number]) => fromBlob(f.embedding as Buffer)
  const gallery = loadGallery(chapter.seriesSlug)
  const mean = gallery?.mean ?? meanVector(faces.map(vectorOf))
  // A known identity is topped up, not re-enrolled: ten chapters of a character
  // would otherwise accumulate forty references.
  const refLimit = existing ? Math.max(0, REFS_PER_IDENTITY - castRepo.listRefs(existing.id).length) : REFS_PER_IDENTITY
  // Rivals are the OTHER enrolled members. Their centroids are already centred
  // against `gallery.mean`, which is the same `mean` used below — without a
  // gallery there are no rivals and nothing can be excluded.
  const rivals = (gallery?.entries ?? []).filter((e) => e.name.toLowerCase() !== name.toLowerCase()).map((e) => e.centroid)
  // A face faceCheck judged wrongly named (plan 37 C2) is no example of anyone: it is how a poisoned reference gets in.
  const judged = (f: (typeof faces)[number]) => f.checkVerdict === 'new' || f.checkVerdict === 'retagged'
  const trusted = admissibleRefs(faces, vectorOf, centroidOf(faces.map(vectorOf), mean), rivals, mean).filter((f) => !judged(f))

  const panelIndexOf = new Map(panelsRepo.listPanelsByChapter(group.chapterId).map((p) => [p.id, p.panelIndex]))
  const firstSeenPanel = Math.min(...faces.map((f) => panelIndexOf.get(f.panelId) ?? 0))

  let castMemberId = existing?.id
  for (const face of pickReferenceFaces(trusted, (f) => f, vectorOf, mean, refLimit)) {
    const panel = panelsRepo.getPanel(face.panelId)
    if (!panel) continue
    const bx1 = panel.bboxX1 ?? 0
    const by1 = panel.bboxY1 ?? 0
    const member = await upsertCharacterFace({
      seriesSlug: chapter.seriesSlug,
      chapterId: chapter.id,
      bbox: { x1: bx1 + face.x1, y1: by1 + face.y1, x2: bx1 + face.x2, y2: by1 + face.y2 },
      name,
      description: input.description,
      // Deliberate write, human or model — see upsertCharacterFace's mode note.
      mode: 'add',
      castMemberId,
      chapterNumber: chapter.chapterNumber,
      firstSeenChapter: chapter.chapterNumber,
      firstSeenPanel,
    })
    castMemberId = member.id
  }
  if (!castMemberId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'No usable reference crop in this group' })

  for (const face of faceGroupsRepo.listFaces(input.groupId)) panelFacesRepo.setName(face.id, name)
  faceGroupsRepo.resolveAsNamed(input.groupId, castMemberId, 'human')
  return castMemberId
}
