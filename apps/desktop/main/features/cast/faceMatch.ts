import { castConfig } from '~/core/config'
import { getFacebubblePool, modelVersion, runGpuInference } from '~/ml/workerPool'
import type { FacebubbleDetections } from '~/ml/rfdetrDecode'
import { expandBox, type Box } from '~/shared/media/panelGeometry'
import { cropRaw, type RawImage } from '~/shared/media/rawImage'
import { panelCropRaw } from '~/shared/media/panelImage'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import { embeddingModel, embedFaces } from './faceEmbedding'
import { centreVector, centroidOf, fromBlob, matchCentred, rankMembers, type Match } from './faceVector'
import { loadGallery, type Gallery } from './faceIndex'

/**
 * Reads the vectors faceEmbedding.ts writes: finds faces in a panel and names
 * them against the enrolled cast.
 *
 * Everything here was measured on 42 hand-verified faces across 18 chapters
 * before it was written. Matching happens on *centred* vectors (raw cosine barely separates identities); a name
 * needs both a calibrated score floor and a margin over the runner-up, and only confirmed references form the gallery.
 *
 * Detection and encoding are the expensive half and produce `DetectedFace`;
 * naming one is pure vector math against a gallery. They are separate so a
 * re-identification against a grown gallery can reuse cached embeddings and
 * skip the models entirely — see castIdentify.ts.
 */

/**
 * The naming decision: one calibrated centroid per confirmed cast member, accepted only when the best member
 * clears both a global score floor and a margin over the runner-up. Otherwise the face stays unnamed and goes to
 * grouping for a person to resolve. No automatic name ever enters the gallery, so the threshold means the same
 * thing chapter after chapter.
 *
 * Thresholds are in each encoder's own space (the centroids' `scale` calibrates member-to-member scores), so the
 * fine-tuned model has its own point, measured on the face bench (`tools/evals/face-bench`).
 */
const STOCK = { minGap: 0.3, minScore: 0.6 }
const FINE_TUNED = { minGap: 0.1, minScore: 0.55 }
const FINE_TUNED_TAGS = new Set([
  'face-embed@dev-504b6abd44d2', // arc-1.0, 16-bit (resources/models/vision_model.onnx in dev)
  'face-embed@dev-89caf3f994ba', // arc-1.0, 32-bit
])
export function operatingPoint(): { minGap: number; minScore: number; groupSim: number } {
  return FINE_TUNED_TAGS.has(embeddingModel()) ? { ...FINE_TUNED, groupSim: 0.2 } : { ...STOCK, groupSim: castConfig.groupSim }
}

/** A face found in a panel, with the vector to name it by — null when it was too small to be worth encoding. */
export interface DetectedFace {
  /** Margin-expanded, in the panel crop's own pixel space. */
  box: Box
  detectConf: number
  embedding: Float32Array | null
}

export type FaceMatch = Partial<Match> & {
  box: Box
  detectConf: number
}

/**
 * Cast member ids for these faces, best match first (`rankMembers`): one face, or a face group, matched by the
 * mean of its centred vectors as the group path does. For the tag picker. Empty, never a throw, when no face has
 * a vector from the current encoder or the series has no usable gallery: the picker then keeps its own order.
 */
export function rankCastForFaces(faceIds: number[]): number[] {
  const tag = embeddingModel()
  const vectors = faceIds
    .map((id) => panelFacesRepo.getById(id))
    .filter((f) => f?.embedding && f.embeddingModel === tag)
    .map((f) => ({ panelId: f!.panelId, v: fromBlob(f!.embedding as Buffer) }))
  if (vectors.length === 0) return []
  const chapterId = panelsRepo.getPanel(vectors[0].panelId)?.chapterId
  const seriesSlug = chapterId === undefined ? undefined : chaptersRepo.getChapter(chapterId)?.seriesSlug
  const gallery = seriesSlug ? loadGallery(seriesSlug) : null
  if (!seriesSlug || !gallery) return []
  const q = centroidOf(
    vectors.map((f) => f.v),
    gallery.mean,
  )
  const ids = new Map(castRepo.listCastMembersBySeries(seriesSlug).map((m) => [m.name, m.id]))
  return rankMembers(q, gallery.entries).flatMap((name) => ids.get(name) ?? [])
}

/** The naming decision at the shipped operating point. */
function decide(q: Float32Array, gallery: Gallery): Match {
  const { minGap, minScore } = operatingPoint()
  return matchCentred(q, gallery.entries, minGap, minScore)
}

/** Faces, bubbles and free text in the panel image's own pixel space, from one facebubble pass. */
export async function detectPanel(panelImage: RawImage, signal?: AbortSignal): Promise<FacebubbleDetections> {
  const { size, thresholds } = castConfig.facebubble
  return runGpuInference<FacebubbleDetections>(getFacebubblePool(), { image: panelImage, size, thresholds }, signal)
}

/**
 * What `panels.bubbles_model` / `panel_bubbles.model` is compared with. The same idea as
 * `embeddingModel()`: the downloaded model's version, so a new version re-detects; the plain dev
 * file has none.
 */
export function bubblesModelTag(): string {
  const version = modelVersion('facebubble')
  return version ? `facebubble@${version}` : 'facebubble/dev'
}

/**
 * The model half: every face in one panel, expanded and encoded. Faces under
 * `minFacePx` keep their box but get no vector — they stay visible as detected
 * boxes and can never be named, which is the right answer for a crowd face
 * that would otherwise reach the encoder as a 20px smudge upscaled to 224.
 */
export async function detectAndEmbedFaces(
  panelImage: RawImage,
  signal?: AbortSignal,
): Promise<{ faces: DetectedFace[]; bubbles: Pick<FacebubbleDetections, 'bubble' | 'text_free'> }> {
  const { face: boxes, bubble, text_free } = await detectPanel(panelImage, signal)
  const faces: DetectedFace[] = []
  const toEncode: { index: number; crop: RawImage }[] = []

  for (const face of boxes) {
    const box = expandBox(face, castConfig.faceMargin, panelImage.width, panelImage.height)
    const crop = cropRaw(panelImage, {
      left: box.x1,
      top: box.y1,
      width: box.x2 - box.x1,
      height: box.y2 - box.y1,
    })
    if (!crop) continue

    faces.push({ box, detectConf: face.conf, embedding: null })
    if (Math.min(crop.width, crop.height) >= castConfig.minFacePx) {
      toEncode.push({ index: faces.length - 1, crop })
    }
  }

  // One batched pass for the whole panel: the encoder's batch dimension is
  // dynamic and 8 crops together cost a quarter of 8 crops one at a time.
  const vectors = await embedFaces(
    toEncode.map((t) => t.crop),
    signal,
  )
  toEncode.forEach((t, i) => {
    faces[t.index].embedding = vectors[i]
  })
  return { faces, bubbles: { bubble, text_free } }
}

/** Names an already-encoded face. An unencoded one stays a box with no verdict. */
export function nameFace(face: DetectedFace, gallery: Gallery): FaceMatch {
  const base = { box: face.box, detectConf: face.detectConf }
  if (!face.embedding) return base
  return { ...base, ...decide(centreVector(face.embedding, gallery.mean), gallery) }
}

/**
 * Identify every face in one panel — the renderer's single-panel path. Empty
 * array when the panel has no faces; throws when the gallery isn't usable, so a
 * caller can't mistake "nothing matched" for "nothing to match against".
 */
export async function identifyPanel(panelId: number): Promise<FaceMatch[]> {
  const panel = panelsRepo.getPanel(panelId)
  if (!panel) throw new Error(`No such panel: ${panelId}`)

  const seriesSlug = chaptersRepo.getChapter(panel.chapterId)?.seriesSlug
  if (!seriesSlug) throw new Error(`Cannot resolve series for panel ${panelId} (chapter ${panel.chapterId})`)

  const gallery = loadGallery(seriesSlug)
  if (!gallery) {
    throw new Error(
      `No usable face gallery for "${seriesSlug}" — needs 2+ members with centroids from ${embeddingModel()}. Run characters.refreshEmbeddings.`,
    )
  }

  const image = await panelCropRaw(panel)
  if (!image) return []
  return (await detectAndEmbedFaces(image)).faces.map((face) => nameFace(face, gallery))
}
