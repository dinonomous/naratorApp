import { TRPCError } from '@trpc/server'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import { importFile, deleteAsset } from '~/shared/storage'
import { hasChapterImage } from '~/shared/media/chapterImageSource'
import { mediaUrlOrNull } from '~/shared/storage/server'
import type { CastMember } from '~/shared/db/schema'
import { castIdStage } from './castIdentify'
import { upsertCharacterFace } from './castRegistry'
import { refreshSeriesEmbeddings } from './faceEmbedding'
import { fromBlob, leaningRefs, meanVector } from './faceVector'
import { requireCharacter } from './castView'
import { beginHumanGroupWrite } from './castResolve'

/**
 * What the characters router asks of the cast registry, one function per request, so the router only
 * validates input and shapes output. Each throws a `TRPCError` for a missing row or bad state.
 */

/** The chapter's raw image on disk, or the error the user should see. */
function chapterRawImage(chapterId: number) {
  const chapter = chaptersRepo.getChapter(chapterId)
  if (!chapter || !hasChapterImage(chapter)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Chapter has no raw image' })
  return { chapter }
}

/**
 * The corpus a member's centroid was centred against just changed, so the cached vectors are stale. Re-embed is
 * best-effort: a missing encoder must not fail the edit that otherwise succeeded.
 */
async function invalidateEmbeddings(character: CastMember): Promise<void> {
  castRepo.updateCastMember(character.id, { centroid: null, centroidMean: null, centroidScale: null, embeddingModel: null })
  try {
    await refreshSeriesEmbeddings(character.seriesSlug)
  } catch (err) {
    console.warn(`[Cast] Face embeddings not updated: ${(err as Error).message}`)
  }
}

/** Create a character, optionally with a reference image the renderer already has on disk. */
export async function createCharacter(input: {
  seriesSlug: string
  name: string
  description?: string
  referenceImagePath?: string
}): Promise<CastMember> {
  const { referenceImagePath, ...values } = input
  const character = castRepo.insertCastMember(values)
  if (referenceImagePath) {
    const asset = await importFile(referenceImagePath)
    castRepo.insertRef({ castMemberId: character.id, assetId: asset.id, label: 'face' })
  }
  return character
}

/**
 * Drags-a-box-on-the-raw-image flow: crops a face out of the chapter's raw image, resizes to a square
 * reference, and upserts the character by name. `mode` passes straight through to `upsertCharacterFace`:
 * 'replace' (default) for a fresh character, 'add' to tag another reference onto an existing one.
 */
export async function createCharacterFromChapterBbox(input: {
  seriesSlug: string
  chapterId: number
  name: string
  description?: string
  bbox: { x1: number; y1: number; x2: number; y2: number }
  mode?: 'replace' | 'add'
}): Promise<CastMember> {
  const { chapter } = chapterRawImage(input.chapterId)
  return upsertCharacterFace({
    seriesSlug: input.seriesSlug,
    chapterId: chapter.id,
    bbox: input.bbox,
    name: input.name,
    description: input.description,
    mode: input.mode,
    chapterNumber: chapter.chapterNumber,
  })
}

/** Add another reference image (front/side/expression/…) to an existing character. */
export async function addReference(input: { characterId: number; sourcePath: string; label?: string }) {
  const character = requireCharacter(input.characterId)
  const asset = await importFile(input.sourcePath)
  const ref = castRepo.insertRef({ castMemberId: input.characterId, assetId: asset.id, label: input.label ?? '' })
  await invalidateEmbeddings(character)
  return { ...ref, url: mediaUrlOrNull(ref.assetId) }
}

/** Undo for addReference, and the destructive delete a bad reference needs. */
export async function removeReference(refId: number): Promise<true> {
  const ref = castRepo.getRef(refId)
  if (!ref) throw new TRPCError({ code: 'NOT_FOUND', message: `No such reference: ${refId}` })
  const character = requireCharacter(ref.castMemberId)
  castRepo.deleteRef(refId)
  await deleteAsset(ref.assetId)
  await invalidateEmbeddings(character)
  return true
}

/**
 * Re-run identification for one chapter on its own, without dragging the rest of the pipeline along. The cast
 * grows as later chapters are narrated, so a chapter identified early is worth redoing once more of the cast
 * exists, and pipeline.run(fromStage) would re-run narration/tts/video too.
 */
export async function identifyChapter(chapterId: number): Promise<{ ok: true }> {
  const chapter = chaptersRepo.getChapter(chapterId)
  if (!chapter) throw new TRPCError({ code: 'NOT_FOUND', message: `No such chapter: ${chapterId}` })
  await castIdStage({
    chapterId,
    seriesSlug: chapter.seriesSlug,
    chapterNumber: chapter.chapterNumber,
    signal: new AbortController().signal,
  })
  return { ok: true }
}

/**
 * Re-names every already-detected face in the series against the CURRENT gallery — how a matching fix or a
 * cleaned-up gallery reaches chapters castId finished long ago. Naming only (`detect: false`): no detector
 * pass, no paid call, and nothing a person decided is touched. Chapters run one at a time; each is vector math
 * on cached embeddings, so a whole series takes seconds.
 */
export async function reidentifySeries(seriesSlug: string) {
  const before = panelFacesRepo.countUnnamedFaces(seriesSlug)
  const chapters = panelFacesRepo.listChapterIdsWithFaces(seriesSlug)
  for (const chapter of chapters) {
    await castIdStage(
      { chapterId: chapter.id, seriesSlug, chapterNumber: chapter.chapterNumber, signal: new AbortController().signal },
      { detect: false },
    )
  }
  const after = panelFacesRepo.countUnnamedFaces(seriesSlug)
  return { chapters: chapters.length, named: before - after, stillUnnamed: after }
}

/**
 * Click-to-correct for a face the castId stage already detected: the box is castId's own (panel-crop-relative)
 * coordinates, shifted back into the chapter's raw-image space and run through the same upsertCharacterFace path
 * as createCharacterFromChapterBbox. This is the ONLY way to tag a character from the renderer, since castId
 * already finds every face. `panel_faces.name` is updated in the same call, so the box renders as confirmed
 * immediately, without waiting for castId to re-run.
 */
export async function assignDetectedFace(input: {
  faceId: number
  name: string
  description?: string
  mode?: 'replace' | 'add'
}): Promise<CastMember> {
  const face = panelFacesRepo.getById(input.faceId)
  if (!face) throw new TRPCError({ code: 'NOT_FOUND', message: `No such detected face: ${input.faceId}` })
  const release = face.groupId !== null ? beginHumanGroupWrite(face.groupId) : () => {}
  try {
    const panel = panelsRepo.getPanel(face.panelId)
    if (!panel) throw new TRPCError({ code: 'NOT_FOUND', message: `No such panel: ${face.panelId}` })
    const { chapter } = chapterRawImage(panel.chapterId)

    // panel_faces coordinates are relative to the panel crop (see schema.ts's panelFaces doc comment); shift by
    // the panel's own offset in the raw image to get the space upsertCharacterFace expects.
    const bx1 = panel.bboxX1 ?? 0
    const by1 = panel.bboxY1 ?? 0

    const member = await upsertCharacterFace({
      seriesSlug: chapter.seriesSlug,
      chapterId: chapter.id,
      bbox: { x1: bx1 + face.x1, y1: by1 + face.y1, x2: bx1 + face.x2, y2: by1 + face.y2 },
      name: input.name,
      description: input.description,
      mode: input.mode,
      chapterNumber: chapter.chapterNumber,
      // Provenance, so unassignDetectedFace can take this reference back out.
      sourceFaceId: input.faceId,
    })

    panelFacesRepo.setName(input.faceId, input.name)
    return member
  } finally {
    release()
  }
}

/**
 * Clears the name off a detected face — the undo for a wrong tag, reached from the same popup that set it.
 *
 * It also DELETES the reference that tagging enrolled from this face, and its image. Leaving it behind was a
 * bug, not a conservative choice: a wrong tag added a reference to the wrong member's gallery and un-tagging
 * only hid the label, so the centroid stayed dragged toward a face the user had explicitly rejected. Measured on
 * the live registry, 29 of 122 references sit closer to a rival member than their own.
 *
 * Only the reference this face created (`sourceFaceId`). References enrolled by `castResolve` from a group, or
 * by a build that recorded no provenance, are left alone — `removeReference` removes those. The removed name is
 * kept as `rejectedName`, so no automated pass puts it back on this face.
 */
export async function unassignDetectedFace(faceId: number): Promise<true> {
  const face = panelFacesRepo.getById(faceId)
  if (!face) throw new TRPCError({ code: 'NOT_FOUND', message: `No such detected face: ${faceId}` })
  const release = face.groupId !== null ? beginHumanGroupWrite(face.groupId) : () => {}
  try {
    // Remembered, not just cleared: otherwise the next castId run matches the same face to the same member.
    if (face.name) panelFacesRepo.rejectName(faceId, face.name)
    else panelFacesRepo.setName(faceId, null)

    const ref = castRepo.findRefBySourceFace(faceId)
    if (!ref) return true
    const member = castRepo.getCastMember(ref.castMemberId)
    castRepo.deleteRef(ref.id)
    await deleteAsset(ref.assetId).catch((err) =>
      console.warn(`[cast] could not delete reference asset ${ref.assetId}: ${(err as Error).message}`),
    )
    // The centroid, its scale and the corpus mean all described a reference set that just changed — and the mean
    // is series-wide, so EVERY member's centroid is stale now, not just this one (see faceEmbedding.ts).
    if (member) {
      await refreshSeriesEmbeddings(member.seriesSlug).catch((err) =>
        console.warn(`[Cast] embeddings not refreshed after unassign: ${(err as Error).message}`),
      )
    }
    return true
  } finally {
    release()
  }
}

/**
 * References that resemble a RIVAL member more than the one they are filed under — the gallery's own poison,
 * listed so it can be removed. Read-only: removing one is `removeReference`, and this is a heuristic on a weak
 * encoder, so the judgement stays with a person.
 */
export function suspectReferences(seriesSlug: string) {
  const refs = castRepo.listRefsBySeries(seriesSlug).filter((r) => r.embedding)
  if (refs.length < 4) return []

  const byMember = new Map<number, typeof refs>()
  for (const ref of refs) {
    const list = byMember.get(ref.castMemberId)
    if (list) list.push(ref)
    else byMember.set(ref.castMemberId, [ref])
  }
  const nameOf = new Map(castRepo.listCastMembersBySeries(seriesSlug).map((m) => [m.id, m.name]))
  const vectorOf = (r: (typeof refs)[number]) => fromBlob(r.embedding as Buffer)
  const mean = meanVector(refs.map(vectorOf))

  return leaningRefs(
    [...byMember].map(([id, list]) => ({ name: nameOf.get(id) ?? String(id), refs: list })),
    vectorOf,
    mean,
  ).map((hit) => ({
    refId: hit.ref.id,
    castMemberId: hit.ref.castMemberId,
    member: hit.member,
    rival: hit.rival,
    own: hit.own,
    rivalScore: hit.rivalScore,
    chapterNumber: hit.ref.chapterNumber,
    url: mediaUrlOrNull(hit.ref.assetId),
  }))
}

/**
 * Delete a member and everything that points at it. The faces' names are cleared too: without it the member is
 * gone but the faces still claim to be them, and `groupChapterFaces` only considers faces where `name IS NULL`,
 * so they could never be re-grouped or re-resolved (a delete-and-re-resolve cycle silently dropped a chapter
 * from 41 groups to 26). Referencing rows go before the assets they FK into.
 */
async function deleteMember(character: CastMember): Promise<void> {
  panelFacesRepo.renameAcrossSeries(character.seriesSlug, character.name, null)
  const assetIds = castRepo.listRefs(character.id).map((r) => r.assetId)
  castRepo.deleteRefsByCastMember(character.id)
  castRepo.deleteCastMember(character.id)
  for (const assetId of assetIds) await deleteAsset(assetId)
}

export async function removeCharacter(id: number): Promise<true> {
  await deleteMember(requireCharacter(id))
  return true
}

export async function removeAllCharacters(seriesSlug: string): Promise<true> {
  for (const character of castRepo.listCastMembersBySeries(seriesSlug)) await deleteMember(character)
  return true
}
