import fsp from 'fs/promises'
import sharp from 'sharp'
import { enrollCharacterFromPanels, formatCharacterDescription } from './castEnroll'
import { normalizedBoxToPanelBox, type Box } from '~/shared/media/panelGeometry'
import { panelCropFile } from '~/shared/media/panelImage'
import { importFile, deleteAsset, resolvePath, tmpFile } from '~/shared/storage'
import * as charactersRepo from '~/shared/db/repository/characters'
import * as charRefsRepo from '~/shared/db/repository/characterReferences'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import type { CharacterRow, Panel } from '~/shared/db/schema'

/**
 * Cast registry writes. Vision stays read-only on the cast (it sees 8 panels
 * and registered every face in them); the narrator flags who is worth keeping
 * and this module does the byte/db work behind that decision.
 */

/** Matches Python's `crop_face_base64_from_chapter`: a 512x512 square reference. */
const FACE_REFERENCE_SIZE = 512

/** Below this the crop is mush once it's upscaled to the reference size. */
const MIN_FACE_PX = 24

/** Gemini boxes hug the head; a little air makes a better reference image. */
const FACE_MARGIN = 0.12

/**
 * Crops a face out of a chapter's raw image and upserts the character by name,
 * replacing its reference image if it already exists. Shared by the pipeline's
 * auto-enrollment and the renderer's drag-a-box flow (`characters.createFromChapterBbox`).
 */
export async function upsertCharacterFace(input: {
  seriesSlug: string
  rawImagePath: string
  bbox: Box
  name: string
  description?: string
  firstSeenChapter?: number
  firstSeenPanel?: number
}): Promise<CharacterRow> {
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
  const asset = await importFile(cropPath)

  let character = charactersRepo.getCharacterByName(input.seriesSlug, input.name)
  if (character) {
    if (input.description !== undefined) {
      character = charactersRepo.updateCharacter(character.id, { description: input.description })!
    }
    // "replace_face": the new crop becomes primary; old references are cleared.
    const oldAssetIds = charRefsRepo.listReferencesByCharacter(character.id).map((r) => r.assetId)
    charRefsRepo.deleteByCharacter(character.id)
    for (const oldAssetId of oldAssetIds) await deleteAsset(oldAssetId)
  } else {
    character = charactersRepo.insertCharacter({
      seriesSlug: input.seriesSlug,
      name: input.name,
      description: input.description ?? '',
      firstSeenChapter: input.firstSeenChapter ?? 0,
      firstSeenPanel: input.firstSeenPanel ?? 0,
    })
  }
  charRefsRepo.insertCharacterReference({ characterId: character.id, assetId: asset.id, label: 'face' })
  return character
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
}): Promise<CharacterRow | null> {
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
