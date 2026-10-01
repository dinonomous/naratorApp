import { getFaceEmbedPool, modelVersion, runCastInference } from '~/ml/workerPool'
import { resolvePath } from '~/shared/storage'
import * as castRepo from '~/shared/db/repository/castMembers'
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
 * finishes. Only a dev machine with no remote model ever sees the fixed string.
 */
export function embeddingModel(): string {
  const version = modelVersion('face-embed')
  return version ? `face-embed@${version}` : 'clip-vit-base-patch32/vision'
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
export async function embedFaces(sources: EmbedSource[]): Promise<Float32Array[]> {
  return (await embedFacesRaw(sources)).map(l2Normalize)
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
export async function embedFacesRaw(sources: EmbedSource[]): Promise<Float32Array[]> {
  if (sources.length === 0) return []
  return runCastInference<Float32Array[]>(getFaceEmbedPool(), sources)
}

/**
 * Brings a series' stored vectors up to date and returns what changed.
 *
 * Idempotent, and safe to call after any enrolment: it embeds only references
 * that are missing a vector, but always recomputes every centroid. That
 * asymmetry is deliberate — the centring mean is a property of the whole
 * corpus, so adding one reference shifts it and invalidates every member's
 * centroid, not just the one that changed.
 */
export async function refreshSeriesEmbeddings(
  seriesSlug: string,
): Promise<{ embedded: number; centroids: number; skipped: number }> {
  const refs = castRepo.listRefsBySeries(seriesSlug)
  if (refs.length === 0) return { embedded: 0, centroids: 0, skipped: 0 }

  let skipped = 0
  const vectors = new Map<number, Float32Array>()
  const pending: { id: number; path: string }[] = []

  for (const ref of refs) {
    if (ref.embedding) {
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

  const fresh = await embedFaces(pending.map((p) => p.path))
  pending.forEach(({ id }, i) => {
    castRepo.setRefEmbedding(id, toBlob(fresh[i]))
    vectors.set(id, fresh[i])
  })

  const all = [...vectors.values()]
  if (all.length === 0) return { embedded: pending.length, centroids: 0, skipped }

  const mean = meanVector(all)
  const meanBlob = toBlob(mean)

  const byMember = new Map<number, Float32Array[]>()
  for (const ref of refs) {
    const v = vectors.get(ref.id)
    if (!v) continue
    if (!byMember.has(ref.castMemberId)) byMember.set(ref.castMemberId, [])
    byMember.get(ref.castMemberId)!.push(v)
  }

  const tag = embeddingModel()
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

  return { embedded: pending.length, centroids: byMember.size, skipped }
}
