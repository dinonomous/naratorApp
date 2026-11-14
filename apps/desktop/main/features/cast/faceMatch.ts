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
import { centreVector, centroidOf, fromBlob, decideName, rankMembers, passesChapterCheck, type Match } from './faceVector'
import { loadGallery, loadRankingGallery, type Gallery } from './faceIndex'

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
 * separates identities, but the gap does. An unknown answer is cheap; a
 * confidently wrong name poisons whatever consumes it.
 *
 * 0.25, raised from the 0.15 that was measured when scores were UNCALIBRATED.
 * It is now applied to scores divided by each member's own scale
 * (`cast_members.centroidScale`), so the number means something different and
 * had to be re-measured. On 96 hand-labelled faces + 33 strangers:
 *
 *   uncalibrated, gap 0.15   7.3% named right   1.0% wrong   0% strangers claimed
 *   uncalibrated, gap 0.10  33.3%               2.1%        12.1%
 *   calibrated,   gap 0.20  50.0%               1.0%        18.2%
 *   calibrated,   gap 0.25  39.6%               1.0%        12.1%   <- per face
 *   calibrated,   gap 0.25, per GROUP: 52% of groups, 0% wrong, 13% strangers
 *
 * 0.25 is the point that beats the old operating point on all three numbers at
 * once rather than trading recall for precision.
 *
 * 0.40 since 2026-10-01, with KNN_MIN_SHARE 0.9 and CAST_GROUP_SIM 0.40: tuned
 * on the frozen face bench (tools/evals/face-bench, 616 human-verified faces,
 * the app's own flow, dev chapters) and confirmed on its test chapters. Against
 * the 0.25 / 0.8 / 0.45 point: wrong names 7.1% -> 2.8%, a never-enrolled
 * character's faces given someone's name 49% -> 24%, extras claimed 14.7% ->
 * 8.8%, for 76% -> 69% of known faces named. Abstaining is the cheap error.
 *
 * ponytail: still ONE global constant — it is the per-member SCALE that is now
 * calibrated, not the threshold. That is the part that was actually broken.
 *
 * PROVISIONAL: swept on the same 29 hand-labelled groups it is reported on, and
 * against a gallery in which 22% of references lean toward a rival member. Re-sweep
 * after the gallery is cleaned (docs/plans/desktop/08-face-recognition.md).
 */
const MIN_GAP = 0.4

/**
 * The naming gap and the grouping cut for the encoder that is loaded. Each embedding space has its own scale,
 * so a threshold tuned for stock CLIP is not the fine-tuned encoder's (plan 16, docs/plans/desktop/17-arcface-app-test-results.md).
 *
 * Fine-tuned (arc-1.0): MIN_GAP 0.30 and grouping 0.35, KNN_MIN_SHARE unchanged at 0.9. On the face bench's
 * test chapters (16-bit) against 0.40 / 0.40: known right 83.9% -> 87.1%, wrong 0.9% unchanged, grouping F1 72.5
 * -> 79.3 at 99.5% pair precision; 2 more of 29 strangers named (13.8% -> 20.7%). On True Beauty, a series it
 * never trained on, 0.30 is where its wrong names stop rising while right names keep growing (stock's best
 * point stays 0.40). 0.25 named too many strangers on the bench; 0.30 grouping merged more (98.7% precision).
 *
 * ponytail: matched by the vectors' tag. A file not listed gets stock's numbers, which is safe for the
 * fine-tuned encoder too (bench at 0.40: 83.9% right, 0.9% wrong), just not its best. When it is published,
 * add its `face-embed@<version>` here.
 */
// groupSim 0.20 (was 0.35), measured 2026-10-15 with `pnpm eval:grouping-sweep` on True Beauty, which the encoder
// never saw (479 hand-labelled faces, pick on odd chapters, read on even): same-person pair recall 27.7% -> 49.9%
// at precision 99.0 -> 97.9, with castIdentify's same-panel rule on. 0.35 split one character into many groups.
const FINE_TUNED = { minGap: 0.3, groupSim: 0.2 }
const FINE_TUNED_TAGS = new Set([
  'face-embed@dev-504b6abd44d2', // arc-1.0, 16-bit (resources/models/vision_model.onnx in dev)
  'face-embed@dev-89caf3f994ba', // arc-1.0, 32-bit
])
export function operatingPoint(): { minGap: number; groupSim: number } {
  return FINE_TUNED_TAGS.has(embeddingModel()) ? FINE_TUNED : { minGap: MIN_GAP, groupSim: castConfig.groupSim }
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
 * `passesChapterCheck` for one chapter, in the gallery's space: the chapter's faces are centred once, and the
 * returned test asks whether face `id` may be called `name`, judged against every OTHER face of the chapter.
 */
export function chapterCheck(gallery: Gallery, chapter: number, faces: { id: number; embedding: Float32Array }[]) {
  const centred = faces.map((f) => ({ id: f.id, v: centreVector(f.embedding, gallery.mean) }))
  return (id: number, name: string): boolean => {
    const self = centred.find((f) => f.id === id)
    if (!self) return true
    const mates = centred.filter((f) => f.id !== id).map((f) => f.v)
    return passesChapterCheck(self.v, name, gallery.pool, chapter, mates)
  }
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
  const gallery = seriesSlug ? loadRankingGallery(seriesSlug) : null
  if (!seriesSlug || !gallery) return []
  const q = centroidOf(
    vectors.map((f) => f.v),
    gallery.mean,
  )
  const ids = new Map(castRepo.listCastMembersBySeries(seriesSlug).map((m) => [m.name, m.id]))
  return rankMembers(q, gallery.entries, gallery.pool).flatMap((name) => ids.get(name) ?? [])
}

/** The naming decision (`faceVector.decideName`) at the shipped operating point. */
function decide(q: Float32Array, gallery: Gallery): Match {
  return decideName(q, gallery.entries, gallery.pool, { minGap: operatingPoint().minGap })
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
