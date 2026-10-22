import { refreshSeriesEmbeddings } from './faceEmbedding'
import { importFile, deleteAsset, tmpFile } from '~/shared/storage'
import type { Box } from '~/shared/media/panelGeometry'
import { openChapterImage } from '~/shared/media/chapterImageSource'
import type { RawImage } from '~/shared/media/rawImage'
import { encodeFaceReference } from './faceReference'
import fsp from 'fs/promises'
import * as castRepo from '~/shared/db/repository/castMembers'
import type { CastMember } from '~/shared/db/schema'

/**
 * Cast registry writes. Vision stays read-only on the cast (it sees 8 panels
 * and registered every face in them); the narrator flags who is worth keeping
 * and this module does the byte/db work behind that decision.
 */

/** Below this the crop is mush once it's upscaled to the reference size. */
const MIN_FACE_PX = 24

/** Gemini boxes hug the head; a little air makes a better reference image. */
const FACE_MARGIN = 0.12

/**
 * Crops a face out of a chapter's raw image and upserts the cast member by name.
 * Shared by the pipeline's auto-enrollment and the renderer's drag-a-box flow
 * (`characters.createFromChapterBbox`).
 *
 * `mode` decides what happens to an existing member's references, and the
 * default is deliberately the destructive one:
 *
 * - `'replace'` (default) — the new crop becomes the only reference, old ones
 *   are deleted. This is what auto-enrollment needs. It re-runs unattended and
 *   can pick a wrong face; under append that mistake would be permanent gallery
 *   poison, silently dragging every future match toward the wrong identity.
 *   Replace keeps a bad guess self-correcting.
 * - `'add'` — keep existing references and append this one. For a human
 *   deliberately covering another angle or a later art style, where several
 *   references measurably tighten matching (see cast_members.centroid in schema.ts).
 *
 * So: automated writes replace, human writes add. Callers must opt in to `'add'`.
 */
export async function upsertCharacterFace(input: {
  seriesSlug: string
  chapterId: number
  bbox: Box
  name: string
  description?: string
  firstSeenChapter?: number
  firstSeenPanel?: number
  mode?: 'replace' | 'add'
  /**
   * Attach to THIS identity, whatever `name` says.
   *
   * Set it whenever the face vector has already decided who this is. Without
   * it identity is resolved from the name string, which is how a nickname
   * ("Michael" for a member enrolled as "Mickey") forked a second member for a
   * face already in the gallery — see `cast_members.aliases`. When the name
   * differs from the identity's canonical one it is recorded as an alias
   * rather than creating anything.
   */
  castMemberId?: number
  /** Provenance for the reference — art drifts across a long series. */
  chapterNumber?: number
  label?: string
  /**
   * The `panel_faces.id` this crop came from, so un-tagging that face can take
   * the reference back out — see `cast_member_refs.sourceFaceId`.
   */
  sourceFaceId?: number
}): Promise<CastMember> {
  const { bbox } = input
  const cropPath = tmpFile('.jpg')
  const source = await openChapterImage(input.chapterId)
  if (!source) throw new Error(`Chapter ${input.chapterId} has no raw image`)
  let image: RawImage | null
  try {
    image = await source.readRegion({
      left: Math.round(bbox.x1),
      top: Math.round(bbox.y1),
      width: Math.max(4, Math.round(bbox.x2 - bbox.x1)),
      height: Math.max(4, Math.round(bbox.y2 - bbox.y1)),
    })
  } finally {
    source.close()
  }
  if (!image) throw new Error('Face reference box is outside the chapter image')
  await fsp.writeFile(cropPath, await encodeFaceReference(image))
  const asset = await importFile(cropPath, 'generated')

  // Identity first, name second. An explicit id wins; otherwise the name is
  // resolved through aliases too, so a known face called something new joins
  // the existing member instead of forking a duplicate.
  let member = input.castMemberId ? castRepo.getCastMember(input.castMemberId) : castRepo.findByNameOrAlias(input.seriesSlug, input.name)
  if (member) {
    if (castRepo.addAlias(member.id, input.name)) {
      console.log(`[Cast Registry] "${input.name}" recorded as an alias of "${member.name}"`)
    }
    // FILL, never overwrite. Every group of an identity arrives with its own
    // freshly-guessed description, so a character seen in four groups would be
    // rewritten four times in one pass — churn with no new information, and
    // each rewrite is a chance to lose a fact the first one got right.
    // Replacing a description is a deliberate act: characters.update does it.
    if (input.description !== undefined && input.description.trim() && !member.description.trim()) {
      member = castRepo.updateCastMember(member.id, { description: input.description })!
    }
    if ((input.mode ?? 'replace') === 'replace') {
      const oldAssetIds = castRepo.listRefs(member.id).map((r) => r.assetId)
      castRepo.deleteRefsByCastMember(member.id)
      for (const oldAssetId of oldAssetIds) await deleteAsset(oldAssetId)
    }
    // Any cached centroid described the references that just changed — in
    // 'replace' they were deleted, in 'add' the set grew. Either way it, and the
    // corpus mean it was centred against, no longer describe this member.
    member = castRepo.updateCastMember(member.id, {
      centroid: null,
      centroidMean: null,
      centroidScale: null,
      embeddingModel: null,
    })!
  } else {
    member = castRepo.insertCastMember({
      seriesSlug: input.seriesSlug,
      name: input.name,
      description: input.description ?? '',
      firstSeenChapter: input.firstSeenChapter ?? 0,
      firstSeenPanel: input.firstSeenPanel ?? 0,
    })
  }
  castRepo.insertRef({
    castMemberId: member.id,
    assetId: asset.id,
    label: input.label ?? 'face',
    chapterNumber: input.chapterNumber ?? input.firstSeenChapter ?? 0,
    sourceFaceId: input.sourceFaceId,
  })

  // Best-effort: the ONNX encoder is a large local file that isn't in the repo,
  // so it can legitimately be absent. A missing model must not fail an
  // enrolment that otherwise succeeded — the vectors are recoverable at any
  // time by re-running refreshSeriesEmbeddings, the reference image is not.
  try {
    await refreshSeriesEmbeddings(input.seriesSlug)
  } catch (err) {
    console.warn(`[Cast Registry] Face embeddings not updated: ${(err as Error).message}`)
  }
  return member
}
