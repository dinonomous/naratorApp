import { devModelHash, getFaceEmbedPool, modelVersion, runGpuInference } from '~/ml/workerPool'
import { resolvePath } from '~/shared/storage'
import * as castRepo from '~/shared/db/repository/castMembers'
import * as panelFacesRepo from '~/shared/db/repository/panelFaces'
import { centroidWithScale, fromBlob, l2Normalize, meanVector, toBlob } from './faceVector'
import type { EmbedSource } from '~/ml/workers/clip.worker'

/**
 * Writes face embeddings for the cast gallery: CLIP ViT-B/32's vision tower over
 * each reference image, plus the per-member centroid matching is done against.
 *
 * The forward pass itself lives in main/ml/workers/clip.worker.ts — this module
 * owns what gets embedded and where the vectors are stored.
 */

/**
 * Tags every vector written. A different encoder produces incomparable numbers,
 * and without this the failure is silent: plausible cosines, wrong names. The
 * remote model's OWN version does this job now — `face-embed@<version>` bumps
 * itself the moment a new file is published, no manual constant to remember to
 * change. `modelVersion()` throws while that model is still downloading rather
 * than falling back here, since a fallback would tag fresh vectors as the OLD
 * space and mark every one of them silently stale the moment the download
 * finishes. On a dev machine with no remote model the file's own hash does the job: the stock CLIP keeps
 * its old fixed string (so existing dev vectors stay valid), and any other file, such as a fine-tune dropped
 * in to test (plan 16), gets a tag of its own, so its vectors are re-made rather than mixed with stock ones.
 */
const STOCK_CLIP_SHA256 = 'fd6e1402a588279d1723c7534d4bcba5bc0b14b47dfab0e46f8c47b8270d7d40'
export function embeddingModel(): string {
  const version = modelVersion('face-embed')
  if (version) return `face-embed@${version}`
  const hash = devModelHash('face-embed')
  return hash === STOCK_CLIP_SHA256 ? 'clip-vit-base-patch32/vision' : `face-embed@dev-${hash.slice(0, 12)}`
}

/**
 * L2-normalized `image_embeds` (512-d) per input, in order. Sources may be a
 * path, encoded bytes, or already-decoded pixels — panel faces are cut in
 * memory and never hit disk.
 *
 * Batched, because the graph's batch dimension is dynamic and one pass over 8
 * crops costs 85ms against 8x32ms one at a time. Callers with a set of faces
 * should hand over the whole set rather than looping.
 */
export async function embedFaces(sources: EmbedSource[], signal?: AbortSignal): Promise<Float32Array[]> {
  return (await embedFacesRaw(sources, signal)).map(l2Normalize)
}

/**
 * The same vectors BEFORE normalizing, so the magnitude survives.
 *
 * MagFace showed the norm of a face embedding tracks how recognizable the face
 * is — but only because its training loss makes it so, and CLIP was not trained
 * that way. So this exists to TEST that hypothesis on our own data, not because
 * it is known to hold. Everything in the app matches on direction alone and
 * should keep calling `embedFaces`.
 */
export async function embedFacesRaw(sources: EmbedSource[], signal?: AbortSignal): Promise<Float32Array[]> {
  if (sources.length === 0) return []
  return runGpuInference<Float32Array[]>(getFaceEmbedPool(), sources, signal)
}

/** What a refresh did. `encoderChanged`: the references were re-encoded because the face model changed. */
export interface RefreshResult {
  embedded: number
  centroids: number
  skipped: number
  encoderChanged: boolean
}

/**
 * Brings a series' REFERENCE vectors and centroids up to date and returns what changed.
 *
 * Idempotent, and safe to call after any enrolment: it embeds only references
 * that are missing a vector, but always recomputes every centroid. That
 * asymmetry is deliberate — the centring mean is a property of the whole
 * corpus, so adding one reference shifts it and invalidates every member's
 * centroid, not just the one that changed.
 *
 * Panel faces are deliberately NOT touched. After a face-model change a chapter keeps the faces and names it
 * has; its vectors are from the old model, so matching leaves them out (the pool is filtered by tag), and the
 * chapter shows as "old face model" (`faceModelStatus`) until the user re-runs its Cast ID, which re-detects it.
 */
export function refreshSeriesEmbeddings(seriesSlug: string): Promise<RefreshResult> {
  // One at a time per series, so concurrent edits don't each redo the same work. A queued call still runs: its
  // own edit may have changed the references.
  const run = (refreshing.get(seriesSlug) ?? Promise.resolve()).catch(() => {}).then(() => refreshRefs(seriesSlug))
  refreshing.set(seriesSlug, run)
  void run.finally(() => refreshing.get(seriesSlug) === run && refreshing.delete(seriesSlug)).catch(() => {})
  return run
}
const refreshing = new Map<string, Promise<unknown>>()

async function refreshRefs(seriesSlug: string): Promise<RefreshResult> {
  const tag = embeddingModel()
  const refs = castRepo.listRefsBySeries(seriesSlug)
  if (refs.length === 0) return { embedded: 0, centroids: 0, skipped: 0, encoderChanged: false }

  // References carry no tag of their own; a centroid made by another encoder means theirs are stale too.
  const encoderChanged = castRepo.listCastMembersBySeries(seriesSlug).some((m) => m.centroid && m.embeddingModel !== tag)
  let skipped = 0
  const vectors = new Map<number, Float32Array>()
  const pending: { id: number; path: string }[] = []

  for (const ref of refs) {
    if (ref.embedding && !encoderChanged) {
      vectors.set(ref.id, fromBlob(ref.embedding as Buffer))
      continue
    }
    const path = resolvePath(ref.assetId)
    if (!path) {
      // Asset row exists but the file is gone — skip rather than abort, so one
      // broken reference can't block the rest of the gallery.
      console.warn(`[Cast Embedding] ref ${ref.id}: asset ${ref.assetId} missing on disk`)
      skipped++
      continue
    }
    pending.push({ id: ref.id, path })
  }

  for (let i = 0; i < pending.length; i += EMBED_BATCH) {
    const part = pending.slice(i, i + EMBED_BATCH)
    const fresh = await embedFaces(part.map((p) => p.path))
    part.forEach(({ id }, j) => {
      castRepo.setRefEmbedding(id, toBlob(fresh[j]))
      vectors.set(id, fresh[j])
    })
  }

  const all = [...vectors.values()]
  if (all.length === 0) return { embedded: pending.length, centroids: 0, skipped, encoderChanged }

  const mean = meanVector(all)
  const meanBlob = toBlob(mean)

  const byMember = new Map<number, Float32Array[]>()
  for (const ref of refs) {
    const v = vectors.get(ref.id)
    if (!v) continue
    if (!byMember.has(ref.castMemberId)) byMember.set(ref.castMemberId, [])
    byMember.get(ref.castMemberId)!.push(v)
  }

  for (const [castMemberId, memberRefs] of byMember) {
    // `scale` is stored alongside because it describes THIS reference set: it
    // changes whenever a reference is added or removed, exactly like the
    // centroid, and a stale one would silently mis-rank the member.
    const { centroid, scale } = centroidWithScale(memberRefs, mean)
    castRepo.updateCastMember(castMemberId, {
      centroid: toBlob(centroid),
      centroidMean: meanBlob,
      centroidScale: scale,
      embeddingModel: tag,
    })
  }

  return { embedded: pending.length, centroids: byMember.size, skipped, encoderChanged }
}

/** Faces per forward pass; one pass over 8 costs 85 ms against 8x32 ms singly, and 32 crops stay small. */
const EMBED_BATCH = 32

/** A series' vectors against the current face model: what the Cast tab and the chapter page say after a swap. */
export interface FaceModelStatus {
  /** Null while the face model can't be resolved (still downloading), with `error` saying so. */
  model: string | null
  modelLabel: string | null
  /** Members whose centroid another model made: the references a refresh re-encodes. */
  staleMembers: number
  /** Chapters with faces from another model, and which model: re-running their Cast ID moves them over. */
  oldChapters: { chapterId: number; chapterNumber: number; faces: number; modelLabel: string }[]
  error: string | null
}

/** A tag in words. The dev tags are file hashes, so they read as "local", with the hash for telling two apart. */
export function modelLabel(tag: string | null): string {
  if (tag === null) return 'an older face model'
  if (tag === 'clip-vit-base-patch32/vision') return 'Stock CLIP'
  const dev = tag.match(/^face-embed@dev-(\w+)$/)
  if (dev) return `Local face model (${dev[1].slice(0, 6)})`
  return tag.replace(/^face-embed@/, 'Face model ')
}

export function faceModelStatus(seriesSlug: string): FaceModelStatus {
  let tag: string
  try {
    tag = embeddingModel()
  } catch (err) {
    return { model: null, modelLabel: null, staleMembers: 0, oldChapters: [], error: (err as Error).message }
  }
  const withRefs = new Set(castRepo.listRefsBySeries(seriesSlug).map((r) => r.castMemberId))
  const staleMembers = castRepo.listCastMembersBySeries(seriesSlug).filter((m) => withRefs.has(m.id) && m.embeddingModel !== tag).length
  const oldChapters = panelFacesRepo
    .listOldModelChapters(seriesSlug, tag)
    .map((c) => ({ chapterId: c.chapterId, chapterNumber: c.chapterNumber, faces: c.faces, modelLabel: modelLabel(c.model) }))
  return { model: tag, modelLabel: modelLabel(tag), staleMembers, oldChapters, error: null }
}
