import { workerData } from 'piscina'
import { Tensor } from 'onnxruntime-node'
import sharp from 'sharp'
import { ManagedSession, type ByteSource, type SessionTuning } from '../session'
import type { ModelSource } from '../modelSource'
import { decryptModel } from '../modelFormat'
import { packCHW, rawInput, type RawImage } from '~/shared/media/rawImage'

/**
 * Piscina worker for the CLIP vision tower that turns a face crop into the
 * vector the cast gallery is matched on.
 *
 * On a worker thread rather than inline because `session.run()` holds whichever
 * thread calls it for the whole forward pass (measured: zero timer ticks during
 * a run). Inline, a chapter's ~100 faces froze the Electron main process — and
 * so did every `refreshSeriesEmbeddings` behind a face-tagging click, for as
 * long as the gallery was large.
 *
 * Takes a batch: the graph's batch dimension is dynamic, and 8 crops in one
 * pass cost 85ms against 8x32ms one at a time.
 */

const { model, tuning } = workerData as { model: ModelSource; tuning?: SessionTuning }

const modelSource: ByteSource = model.key
  ? () => decryptModel(model.path, Buffer.from(model.key!), model.aad!)
  : () => Promise.resolve(model.path)

// CLIP's own preprocessing, from resources/models/preprocessor_config.json.
// NOT the YOLO letterbox used elsewhere in this app: CLIP trained on
// shortest-edge resize + centre crop, and grey bars it never saw are noise in
// the embedding.
const SIZE = 224
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

let sessionPromise: Promise<ManagedSession> | undefined
function getSession(): Promise<ManagedSession> {
  if (!sessionPromise) sessionPromise = ManagedSession.open(modelSource, 'clip-vision', tuning)
  return sessionPromise
}

/** A face to encode: decoded pixels, or the bytes/path of a stored reference image. */
export type EmbedSource = RawImage | Buffer | string

async function preprocess(src: EmbedSource): Promise<Float32Array> {
  // fit:'cover' + centre == "resize shortest edge to 224, then centre-crop 224".
  const input = typeof src === 'string' || Buffer.isBuffer(src) ? sharp(src) : sharp(src.data, rawInput(src))
  const { data, info } = await input
    .resize(SIZE, SIZE, { fit: 'cover', position: 'centre', kernel: 'cubic' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return packCHW({ data, width: info.width, height: info.height, channels: info.channels }, MEAN, STD)
}

/** One 512-d `image_embeds` row per input, in order. Not normalized — faceVector owns that. */
export default async function embed(sources: EmbedSource[]): Promise<Float32Array[]> {
  if (sources.length === 0) return []
  const session = await getSession()

  const planes = await Promise.all(sources.map(preprocess))
  const batch = new Float32Array(planes.length * planes[0].length)
  planes.forEach((p, i) => batch.set(p, i * p.length))

  const results = await session.run({
    [session.inputNames[0]]: new Tensor('float32', batch, [planes.length, 3, SIZE, SIZE]),
  })
  const out = results[session.outputNames[0]].data as Float32Array
  const dim = out.length / planes.length
  return planes.map((_, i) => out.slice(i * dim, (i + 1) * dim))
}
