import { castConfig } from '~/core/config'
import { getFaceDetectorPool, runCastInference } from '~/ml/workerPool'
import { expandBox, type Box, type ScoredBox } from '~/shared/media/panelGeometry'
import { cropRaw, type RawImage } from '~/shared/media/rawImage'
import { panelCropRaw } from '~/shared/media/panelImage'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import { embeddingModel, embedFaces } from './faceEmbedding'
import { fromBlob, matchAgainstGallery, type GalleryEntry, type Match } from './faceVector'

/**
 * Reads the vectors faceEmbedding.ts writes: finds faces in a panel and names
 * them against the enrolled cast.
 *
 * Everything here was measured on 42 hand-verified faces across 18 chapters
 * before it was written. The two findings that shape this file: matching
 * happens on *centred* vectors (raw cosine barely separates identities), and
 * acceptance is decided by the gap to the runner-up, not by absolute similarity.
 *
 * Detection and encoding are the expensive half and produce `DetectedFace`;
 * naming one is pure vector math against a gallery. They are separate so a
 * re-identification against a grown gallery can reuse cached embeddings and
 * skip the models entirely — see castIdentify.ts.
 */

/**
 * Minimum best-vs-runner-up margin to put a name on a face.
 *
 * Not a similarity threshold — after centring, absolute cosine still barely
 * separates identities, but the gap does. 0.15 came from the 42-face sweep and
 * is deliberately conservative: an unknown answer is cheap, a confidently wrong
 * name poisons whatever consumes it.
 *
 * ponytail: one global constant, not per-character calibration. It is known to
 * be imperfect in both directions (a confirmed-wrong match sat at 0.253, and
 * three correct ones were rejected below it). Per-character thresholds need far
 * more labelled data than the 15 faces that exist.
 */
export const MIN_GAP = 0.15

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

/** Gallery centroids plus the corpus mean they were centred against — the two are only meaningful together. */
export interface Gallery {
  entries: GalleryEntry[]
  mean: Float32Array
}

/**
 * The cast gallery in the space matching happens in.
 *
 * Returns null when there is nothing usable to match against, rather than
 * matching badly: fewer than two members (a gap needs a runner-up), a stale
 * `embeddingModel`, or members whose centroids were centred against different
 * means. That last one is the subtle failure — mixing centroids from different
 * corpus means compares vectors from different spaces and produces confident
 * nonsense, so it's checked rather than assumed.
 */
export function loadGallery(seriesSlug: string): Gallery | null {
  const members = castRepo.listCastMembersBySeries(seriesSlug)
  const tag = embeddingModel()
  const usable = members.filter((m) => m.centroid && m.centroidMean && m.embeddingModel === tag)
  if (usable.length < 2) return null

  const mean = fromBlob(usable[0].centroidMean as Buffer)
  const meanKey = (usable[0].centroidMean as Buffer).toString('base64')
  if (usable.some((m) => (m.centroidMean as Buffer).toString('base64') !== meanKey)) return null

  return {
    entries: usable.map((m) => ({ name: m.name, centroid: fromBlob(m.centroid as Buffer) })),
    mean,
  }
}

/** Face boxes in the panel image's own pixel space. */
async function detectFaces(panelImage: RawImage): Promise<ScoredBox[]> {
  return runCastInference<ScoredBox[]>(getFaceDetectorPool(), {
    image: panelImage,
    imgsz: castConfig.faceImgsz,
    confThresh: castConfig.faceConf,
    iouThresh: castConfig.faceIou,
  })
}

/**
 * The model half: every face in one panel, expanded and encoded. Faces under
 * `minFacePx` keep their box but get no vector — they stay visible as detected
 * boxes and can never be named, which is the right answer for a crowd face
 * that would otherwise reach the encoder as a 20px smudge upscaled to 224.
 */
export async function detectAndEmbedFaces(panelImage: RawImage): Promise<DetectedFace[]> {
  const boxes = await detectFaces(panelImage)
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
  const vectors = await embedFaces(toEncode.map((t) => t.crop))
  toEncode.forEach((t, i) => {
    faces[t.index].embedding = vectors[i]
  })
  return faces
}

/** Names an already-encoded face. An unencoded one stays a box with no verdict. */
export function nameFace(face: DetectedFace, gallery: Gallery): FaceMatch {
  const base = { box: face.box, detectConf: face.detectConf }
  if (!face.embedding) return base
  return { ...base, ...matchAgainstGallery(face.embedding, gallery.entries, gallery.mean, MIN_GAP) }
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
  return (await detectAndEmbedFaces(image)).map((face) => nameFace(face, gallery))
}
