import sharp from 'sharp'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { modelPath } from '~/ml/onnx'
import { resolvePath } from '~/shared/storage'
import * as castRepo from '~/shared/db/repository/castMembers'
import { centroidOf, fromBlob, l2Normalize, meanVector, toBlob } from './faceVector'

/**
 * Writes face embeddings for the cast gallery: CLIP ViT-B/32's vision tower over
 * each reference image, plus the per-member centroid matching is done against.
 *
 * Reading side deliberately not built yet — nothing in the app matches on these
 * vectors. This is the write half only, so the data exists to match on.
 */

/**
 * Tags every vector written. A different encoder produces incomparable numbers,
 * and without this the failure is silent: plausible cosines, wrong names. Bump
 * it whenever the model file or the preprocessing below changes, which forces a
 * re-embed instead of quietly mixing two vector spaces.
 */
export const EMBEDDING_MODEL = 'clip-vit-base-patch32/vision'

const MODEL_FILE = 'vision_model.onnx'

// CLIP's own preprocessing, from resources/models/preprocessor_config.json.
// NOT the YOLO letterbox used elsewhere in this app: CLIP trained on
// shortest-edge resize + centre crop, and grey bars it never saw are noise in
// the embedding.
const SIZE = 224
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

let sessionPromise: Promise<InferenceSession> | undefined
function getSession(): Promise<InferenceSession> {
  if (!sessionPromise) sessionPromise = InferenceSession.create(modelPath(MODEL_FILE), { executionProviders: ['cpu'] })
  return sessionPromise
}

async function toTensor(image: string | Buffer): Promise<Tensor> {
  // fit:'cover' + centre == "resize shortest edge to 224, then centre-crop 224".
  const { data, info } = await sharp(image)
    .resize(SIZE, SIZE, { fit: 'cover', position: 'centre', kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const { width: W, height: H, channels: C } = info
  const chw = new Float32Array(C * H * W)
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let c = 0; c < C; c++) {
        chw[c * H * W + y * W + x] = (data[(y * W + x) * C + c] / 255 - MEAN[c]) / STD[c]
      }
    }
  }
  return new Tensor('float32', chw, [1, C, H, W])
}

/**
 * L2-normalized `image_embeds` (512-d) for one face image, from a path or from
 * raw bytes (panel faces are cropped in memory and never hit disk).
 *
 * ponytail: runs on the calling thread, unlike the YOLO/Kokoro piscina pools.
 * One forward pass is ~100ms and the gallery is tens of images, so a worker (and
 * its extra webpack entry) buys nothing here. Move it to a pool if this ever
 * embeds panel faces in bulk rather than references.
 */
export async function embedFaceImage(image: string | Buffer): Promise<Float32Array> {
  const session = await getSession()
  const results = await session.run({ [session.inputNames[0]]: await toTensor(image) })
  return l2Normalize(new Float32Array(results[session.outputNames[0]].data as Float32Array))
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

  let embedded = 0
  let skipped = 0
  const vectors = new Map<number, Float32Array>()

  for (const ref of refs) {
    if (ref.embedding) {
      vectors.set(ref.id, fromBlob(ref.embedding as Buffer))
      continue
    }
    const imagePath = resolvePath(ref.assetId)
    if (!imagePath) {
      // Asset row exists but the file is gone — skip rather than abort, so one
      // broken reference can't block the rest of the gallery.
      console.warn(`[Cast Embedding] ref ${ref.id}: asset ${ref.assetId} missing on disk`)
      skipped++
      continue
    }
    const v = await embedFaceImage(imagePath)
    castRepo.setRefEmbedding(ref.id, toBlob(v))
    vectors.set(ref.id, v)
    embedded++
  }

  const all = [...vectors.values()]
  if (all.length === 0) return { embedded, centroids: 0, skipped }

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
    castRepo.updateCastMember(castMemberId, {
      centroid: toBlob(centroidOf(memberRefs, mean)),
      centroidMean: meanBlob,
      embeddingModel: EMBEDDING_MODEL,
    })
  }

  return { embedded, centroids: byMember.size, skipped }
}
