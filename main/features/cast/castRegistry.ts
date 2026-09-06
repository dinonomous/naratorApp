import fsp from 'fs/promises'
import sharp from 'sharp'
import { enrollCharacterFromPanels, formatCharacterDescription } from './castEnroll'
import { refreshSeriesEmbeddings } from './faceEmbedding'
import { normalizedBoxToPanelBox, type Box } from '~/shared/media/panelGeometry'
import { panelCropFile } from '~/shared/media/panelImage'
import { importFile, deleteAsset, resolvePath, tmpFile } from '~/shared/storage'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import type { CastMember, Panel } from '~/shared/db/schema'

/**
 * Cast registry writes. Vision stays read-only on the cast (it sees 8 panels
 * and registered every face in them); the narrator flags who is worth keeping
 * and this module does the byte/db work behind that decision.
 */

/** A 512x512 square reference crop. */
const FACE_REFERENCE_SIZE = 512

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
  rawImagePath: string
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
}): Promise<CastMember> {
  const { bbox } = input
  const cropPath = tmpFile('.jpg')
  await sharp(input.rawImagePath)
    .extract({
      left: Math.round(bbox.x1),
      top: Math.round(bbox.y1),
      width: Math.max(4, Math.round(bbox.x2 - bbox.x1)),
      height: Math.max(4, Math.round(bbox.y2 - bbox.y1)),
    })
    .resize(FACE_REFERENCE_SIZE, FACE_REFERENCE_SIZE, { fit: 'cover' })
    .jpeg()
    .toFile(cropPath)
  const asset = await importFile(cropPath, 'generated')

  // Identity first, name second. An explicit id wins; otherwise the name is
  // resolved through aliases too, so a known face called something new joins
  // the existing member instead of forking a duplicate.
  let member = input.castMemberId
    ? castRepo.getCastMember(input.castMemberId)
    : castRepo.findByNameOrAlias(input.seriesSlug, input.name)
  if (member) {
    if (castRepo.addAlias(member.id, input.name)) {
      console.log(`[Cast Registry] "${input.name}" recorded as an alias of "${member.name}"`)
    }
    if (input.description !== undefined) {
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

/** Panel row -> the pure geometry helper's `Box`; null when the panel has no stored bbox. */
function panelBox(panel: Panel): Box | null {
  const { bboxX1, bboxY1, bboxX2, bboxY2 } = panel
  if (bboxX1 === null || bboxY1 === null || bboxX2 === null || bboxY2 === null) return null
  return { x1: bboxX1, y1: bboxY1, x2: bboxX2, y2: bboxY2 }
}

/**
 * Full enrollment for one character the narrator flagged: crop the panel it
 * named, ask the vision model for a head box and a design description, and
 * write the registry entry. Returns null whenever any step declines — a
 * missing entry is cheap, a wrong face attached to a name is not.
 */
export async function registerCharacterFromPanels(input: {
  seriesSlug: string
  chapterId: number
  chapterNumber: number
  candidates: Panel[]
  name: string
  note: string
  signal?: AbortSignal
}): Promise<CastMember | null> {
  const rawAssetId = chaptersRepo.getChapter(input.chapterId)?.rawImageAssetId
  const rawImagePath = rawAssetId ? resolvePath(rawAssetId) : null
  if (!rawImagePath) return null

  // Crop every candidate up front so the model can compare them in one call.
  const cropped: { path: string; panel: Panel }[] = []
  for (const panel of input.candidates) {
    const path = await panelCropFile(panel)
    if (path) cropped.push({ path, panel })
  }
  if (cropped.length === 0) return null

  try {
    const result = await enrollCharacterFromPanels(
      cropped.map((c) => c.path),
      input.name,
      input.note,
      input.signal,
    )
    const panelNumbers = cropped.map((c) => c.panel.panelIndex).join(', ')
    if (!result?.enroll.found) {
      console.log(`[Cast Registry] No clear face for "${input.name}" in panels ${panelNumbers} — not registering`)
      return null
    }

    const { enroll, chosenPath } = result
    const chosen = cropped.find((c) => c.path === chosenPath)!.panel
    const box = panelBox(chosen)
    const bbox = box
      ? normalizedBoxToPanelBox(box, enroll.box_2d ?? [], { margin: FACE_MARGIN, minPx: MIN_FACE_PX })
      : null
    if (!bbox) {
      console.warn(`[Cast Registry] Unusable face box for "${input.name}": ${JSON.stringify(enroll.box_2d)}`)
      return null
    }

    const character = await upsertCharacterFace({
      seriesSlug: input.seriesSlug,
      rawImagePath,
      bbox,
      name: input.name,
      description: formatCharacterDescription(enroll.appearance ?? '', enroll.role ?? ''),
      firstSeenChapter: input.chapterNumber,
      firstSeenPanel: chosen.panelIndex,
    })
    console.log(
      `[Cast Registry] Registered "${input.name}" from panel #${chosen.panelIndex} (candidates: ${panelNumbers})`,
    )
    return character
  } finally {
    for (const c of cropped) await fsp.rm(c.path, { force: true }).catch(() => {})
  }
}
