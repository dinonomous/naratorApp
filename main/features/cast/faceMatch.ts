import sharp from 'sharp'
import { getFaceDetectorPool } from '~/ml/workerPool'
import { computeLetterbox, decodeYoloOutput, expandBox, standardNms } from '~/shared/media/panelGeometry'
import { panelCropBuffer } from '~/shared/media/panelImage'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as panelsRepo from '~/shared/db/repository/panels'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import { EMBEDDING_MODEL, embedFaceImage } from './faceEmbedding'
import { fromBlob, matchAgainstGallery, type GalleryEntry, type Match } from './faceVector'
import type { Box } from '~/shared/media/panelGeometry'
import type { Panel } from '~/shared/db/schema'

/**
 * Reads the vectors faceEmbedding.ts writes: finds faces in a panel and names
 * them against the enrolled cast.
 *
 * Everything here was measured on 42 hand-verified faces across 18 chapters
 * before it was written — see cv-character-id/PLAN.md. The two findings that
 * shape this file: matching happens on *centred* vectors (raw cosine barely
 * separates identities), and acceptance is decided by the gap to the runner-up,
 * not by absolute similarity.
 */

/** yolov8x6_animeface is a P6 model trained at 1280; 640 halves its small-face recall. */
const FACE_IMGSZ = 1280
const FACE_CONF = 0.5
const FACE_IOU = 0.5

/** Detectors hug the face; hair carries identity. Measured better than 0.12. */
const FACE_MARGIN = 0.28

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

export type FaceMatch = Match & {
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
  const usable = members.filter((m) => m.centroid && m.centroidMean && m.embeddingModel === EMBEDDING_MODEL)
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
export async function detectFaces(panelImage: Buffer): Promise<{ box: Box; conf: number }[]> {
  const meta = await sharp(panelImage).metadata()
  const letterbox = computeLetterbox(meta.width ?? 0, meta.height ?? 0, FACE_IMGSZ)
  const output = await getFaceDetectorPool().run({ imageBuffer: panelImage, imgsz: FACE_IMGSZ })
  const boxes = standardNms(decodeYoloOutput(output, letterbox, FACE_CONF), FACE_IOU)
  return boxes.map((b) => ({ box: { x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 }, conf: b.conf }))
}

/**
 * Identify every face in one panel. Empty array when the panel has no faces;
 * throws when the gallery isn't usable, so a caller can't mistake "nothing
 * matched" for "nothing to match against".
 */
export async function identifyPanel(panelId: number): Promise<FaceMatch[]> {
  const panel = panelsRepo.getPanel(panelId)
  if (!panel) throw new Error(`No such panel: ${panelId}`)

  const seriesSlug = chaptersRepo.getChapter(panel.chapterId)?.seriesSlug
  if (!seriesSlug) throw new Error(`Cannot resolve series for panel ${panelId} (chapter ${panel.chapterId})`)

  const gallery = loadGallery(seriesSlug)
  if (!gallery) {
    throw new Error(
      `No usable face gallery for "${seriesSlug}" — needs 2+ members with centroids from ${EMBEDDING_MODEL}. Run characters.refreshEmbeddings.`,
    )
  }
  return identifyPanelRow(panel, gallery)
}

/**
 * Same work as `identifyPanel`, with the gallery supplied by the caller — the
 * castId stage loads it once per chapter instead of re-reading and re-decoding
 * every member's centroid for each of ~60 panels.
 */
export async function identifyPanelRow(panel: Panel, gallery: Gallery): Promise<FaceMatch[]> {
  const panelImage = await panelCropBuffer(panel)
  if (!panelImage) return []

  const meta = await sharp(panelImage).metadata()
  const width = meta.width ?? 0
  const height = meta.height ?? 0

  const results: FaceMatch[] = []
  for (const face of await detectFaces(panelImage)) {
    const e = expandBox(face.box, FACE_MARGIN, width, height)
    const left = Math.round(e.x1)
    const top = Math.round(e.y1)
    const w = Math.round(e.x2) - left
    const h = Math.round(e.y2) - top
    if (w <= 0 || h <= 0) continue

    const crop = await sharp(panelImage).extract({ left, top, width: w, height: h }).png().toBuffer()
    results.push({
      box: e,
      detectConf: face.conf,
      ...matchAgainstGallery(await embedFaceImage(crop), gallery.entries, gallery.mean, MIN_GAP),
    })
  }
  return results
}
