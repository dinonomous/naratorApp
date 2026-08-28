import sharp from 'sharp'
import { config } from '~/core/config'
import { nameFaceFromNarration, verifySameCharacter } from './castEnroll'
import { upsertCharacterFace } from './castRegistry'
import { embedFaceImage } from './faceEmbedding'
import { centreVector, cosineSim, meanVector, type GalleryEntry } from './faceVector'
import { loadGallery, MIN_GAP } from './faceMatch'
import { panelCropBuffer } from '~/shared/media/panelImage'
import { resolvePath } from '~/shared/storage'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as chaptersRepo from '~/shared/db/repository/chapters'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import * as panelsRepo from '~/shared/db/repository/panels'
import type { PanelFace } from '~/shared/db/schema'

/**
 * Detector-first cast enrollment for the `castVerify` graph node — replaces
 * the old flow where the narrator flagged a NAME in JSON and enrollment then
 * hunted for a matching face (main/features/cast/enrollment.ts, now unused by
 * the narration graph). castId already ran before narration and detected
 * every face in the chapter; the candidates here are exactly the ones it
 * couldn't confidently name (`panel_faces.name IS NULL`). Grounded in a real
 * detected face throughout, so nothing here can register a cast member who
 * was never actually on screen.
 *
 * This is DB/ONNX/Electron-heavy (upsertCharacterFace, embedFaceImage,
 * loadGallery), unlike the rest of graph.ts — kept as its own module so
 * graph.ts's `narrate`/`tag` nodes stay Electron-free and testable under
 * plain node (see graph.ts's own header comment); graph.ts's castVerify node
 * is a thin DI wrapper calling `verifyAndEnrollBatchFaces` here.
 */

/**
 * ponytail: one fixed cosine-similarity threshold for "same person within
 * this batch", not a proper clustering algorithm — greedy single-pass against
 * each cluster's first member. Unmeasured (no labelled data for
 * within-batch-only clustering the way MIN_GAP had a 42-face sweep). Upgrade
 * path: measure against real batches once this has run for a while, the same
 * way MIN_GAP was tuned.
 */
const CLUSTER_SIM_THRESHOLD = 0.5

/**
 * ponytail: below this centred score, a gallery candidate isn't worth an
 * LLM verification call — clearly a different person, not just an
 * under-the-gap one. Unmeasured, same caveat as CLUSTER_SIM_THRESHOLD.
 */
const VERIFY_WORTH_ASKING_FLOOR = 0.25

interface Candidate {
  face: PanelFace
  embedding: Float32Array
  crop: Buffer
}

interface Cluster {
  representative: Candidate
  faceIds: number[]
}

export interface CastVerifyInput {
  seriesSlug: string
  /** This batch's panel DB ids (not panelIndex). */
  panelIds: number[]
  /** Node 1's finished prose for this batch — the only naming signal, per CAST_NAME_SYSTEM. */
  narrationText: string
  knownNames: string[]
  signal?: AbortSignal
}

export interface CastVerifyResult {
  /** Names newly enrolled or confirmed against this batch. */
  enrolledNames: string[]
  /** True if any panel_faces row changed — caller should re-run castIdStage so later panels see it. */
  anyChange: boolean
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error('cancelled')
}

/** Crops exactly the stored (already margin-expanded) face box out of the panel image. */
async function cropFace(face: PanelFace): Promise<Buffer | null> {
  const panel = panelsRepo.getPanel(face.panelId)
  if (!panel) return null
  const panelBuf = await panelCropBuffer(panel)
  if (!panelBuf) return null
  const width = Math.max(1, face.x2 - face.x1)
  const height = Math.max(1, face.y2 - face.y1)
  try {
    return await sharp(panelBuf).extract({ left: face.x1, top: face.y1, width, height }).png().toBuffer()
  } catch (err) {
    console.warn(`[castVerify] Failed to crop face ${face.id}: ${err}`)
    return null
  }
}

/** Greedy single-pass clustering — see CLUSTER_SIM_THRESHOLD's ponytail note. */
function clusterCandidates(candidates: Candidate[], mean: Float32Array): Cluster[] {
  const clusters: Cluster[] = []
  for (const c of candidates) {
    const centred = centreVector(c.embedding, mean)
    const match = clusters.find((cl) => cosineSim(centred, centreVector(cl.representative.embedding, mean)) >= CLUSTER_SIM_THRESHOLD)
    if (match) match.faceIds.push(c.face.id)
    else clusters.push({ representative: c, faceIds: [c.face.id] })
  }
  return clusters
}

/** Raw-image bbox + path for a face's own panel — see cast/router.ts's assignDetectedFace, same transform. */
function rawImageTargetFor(face: PanelFace): { rawImagePath: string; bbox: { x1: number; y1: number; x2: number; y2: number } } | null {
  const panel = panelsRepo.getPanel(face.panelId)
  if (!panel) return null
  const chapter = chaptersRepo.getChapter(panel.chapterId)
  if (!chapter?.rawImageAssetId) return null
  const rawImagePath = resolvePath(chapter.rawImageAssetId)
  if (!rawImagePath) return null
  const bx1 = panel.bboxX1 ?? 0
  const by1 = panel.bboxY1 ?? 0
  return {
    rawImagePath,
    bbox: { x1: bx1 + face.x1, y1: by1 + face.y1, x2: bx1 + face.x2, y2: by1 + face.y2 },
  }
}

async function writeName(seriesSlug: string, cluster: Cluster, name: string, description: string | undefined, mode: 'add' | 'replace'): Promise<void> {
  const target = rawImageTargetFor(cluster.representative.face)
  if (!target) return
  await upsertCharacterFace({
    seriesSlug,
    rawImagePath: target.rawImagePath,
    bbox: target.bbox,
    name,
    description,
    mode,
  })
  for (const faceId of cluster.faceIds) panelFacesRepo.setName(faceId, name)
}

export async function verifyAndEnrollBatchFaces(input: CastVerifyInput): Promise<CastVerifyResult> {
  const { seriesSlug, panelIds, narrationText, knownNames, signal } = input
  const result: CastVerifyResult = { enrolledNames: [], anyChange: false }
  if (panelIds.length === 0) return result

  const facesByPanel = panelFacesRepo.listByPanelIds(panelIds)
  const unnamed: PanelFace[] = []
  for (const faces of facesByPanel.values()) {
    for (const f of faces) if (f.name === null) unnamed.push(f)
  }
  if (unnamed.length === 0) return result

  const candidates: Candidate[] = []
  for (const face of unnamed) {
    checkCancelled(signal)
    const crop = await cropFace(face)
    if (!crop) continue
    try {
      const embedding = await embedFaceImage(crop)
      candidates.push({ face, embedding, crop })
    } catch (err) {
      console.warn(`[castVerify] Embedding failed for face ${face.id}: ${err}`)
    }
  }
  if (candidates.length === 0) return result

  const gallery = loadGallery(seriesSlug)
  const clusterMean = gallery?.mean ?? meanVector(candidates.map((c) => c.embedding))
  const clusters = clusterCandidates(candidates, clusterMean)

  for (const cluster of clusters) {
    checkCancelled(signal)
    const { representative } = cluster

    let matchedName: string | null = null
    let matchedMode: 'add' | 'replace' = 'add'

    if (gallery && gallery.entries.length > 0) {
      const centred = centreVector(representative.embedding, gallery.mean)
      const ranked = gallery.entries
        .map((e: GalleryEntry) => ({ name: e.name, score: cosineSim(centred, e.centroid) }))
        .sort((a, b) => b.score - a.score)
      const top = ranked[0]
      const gap = ranked.length > 1 ? top.score - ranked[1].score : top.score

      if (gap >= MIN_GAP) {
        // Confidently matches an existing member after all (gallery may have
        // grown since castId ran and left this face unnamed).
        matchedName = top.name
      } else if (top.score >= VERIFY_WORTH_ASKING_FLOOR) {
        const member = castRepo.getCastMemberByName(seriesSlug, top.name)
        if (member) {
          const refs = castRepo.listRefs(member.id).map((r) => resolvePath(r.assetId)).filter((p): p is string => !!p)
          const same = await verifySameCharacter(refs, representative.crop, top.name, member.description, signal)
          if (same === true) matchedName = top.name
        }
      }
    }

    if (!matchedName) {
      const named = await nameFaceFromNarration(representative.crop, narrationText, knownNames, signal)
      if (named) {
        matchedName = named
        // Naming may have picked an existing member's name (e.g. gallery was
        // too small for loadGallery to return one at all) — add to it rather
        // than replacing its reference wholesale.
        matchedMode = castRepo.getCastMemberByName(seriesSlug, named) ? 'add' : 'replace'
      }
    }

    if (!matchedName) continue

    const existing = castRepo.getCastMemberByName(seriesSlug, matchedName)
    await writeName(seriesSlug, cluster, matchedName, existing?.description, matchedMode)
    result.enrolledNames.push(matchedName)
    result.anyChange = true
  }

  return result
}
