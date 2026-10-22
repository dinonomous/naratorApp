/**
 * Embeds every bench crop and reference with a candidate encoder.
 *
 *   pnpm bench:embed <ccip|dinov2|folder>   -> tools/eval-out/face-bench/vectors/<name>.json (+ ms/face)
 *
 * Models live in tools/eval-out/face-bench/models/ (gitignored) — NOT
 * resources/models, which electron-builder would package into the app.
 * Each model gets ITS OWN published preprocessing; feeding it CLIP's would
 * handicap it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import sharp, { type Sharp } from 'sharp'
import { packCHW } from '../../../main/shared/media/rawImage'
import { CROPS_DIR, OUT_DIR, VECTORS_DIR, writeVectors, type UniverseFace, type UniverseRef } from './common'

interface Encoder {
  file: string
  size: number
  mean: number[]
  std: number[]
  /** sharp pipeline up to a size x size RGB image. */
  shape: (img: Sharp) => Sharp
  /** Which output to read, and how to get one vector per image from it. */
  read: (out: InferenceSession.OnnxValueMapType, batch: number) => Float32Array[]
}

const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073]
const CLIP_STD = [0.26862954, 0.26130258, 0.27577711]
const split = (data: Float32Array, batch: number) => {
  const dim = data.length / batch
  return Array.from({ length: batch }, (_, i) => data.slice(i * dim, (i + 1) * dim))
}

const ENCODERS: Record<string, Encoder> = {
  // deepghs/ccip_onnx caformer-24-randaug-pruned: 384 square, stretched to fit
  // (no crop), CLIP normalization — as in imgutils and tools/scripts/ccip-eval.mjs.
  ccip: {
    file: 'ccip/model_feat.onnx',
    size: 384,
    mean: CLIP_MEAN,
    std: CLIP_STD,
    shape: (img) => img.resize(384, 384, { fit: 'fill', kernel: 'cubic' }),
    read: (out, batch) => split(Object.values(out)[0].data as Float32Array, batch),
  },
  // onnx-community/dinov2-base: shortest edge 256, centre-crop 224, ImageNet
  // normalization (its preprocessor_config.json); the pooled CLS token.
  dinov2: {
    file: 'dinov2/model.onnx',
    size: 224,
    mean: [0.485, 0.456, 0.406],
    std: [0.229, 0.224, 0.225],
    shape: (img) =>
      img.resize(256, 256, { fit: 'cover', position: 'centre', kernel: 'cubic' }).extract({ left: 16, top: 16, width: 224, height: 224 }),
    read: (out, batch) => {
      if (out.pooler_output) return split(out.pooler_output.data as Float32Array, batch)
      const h = out.last_hidden_state
      const [, tokens, dim] = h.dims as number[]
      const d = h.data as Float32Array
      return Array.from({ length: batch }, (_, i) => d.slice(i * tokens * dim, i * tokens * dim + dim))
    },
  },
}

const clipShaped = (name: string): Encoder => ({
  file: `${name}/vision_model.onnx`,
  size: 224,
  mean: CLIP_MEAN,
  std: CLIP_STD,
  shape: (img) => img.resize(224, 224, { fit: 'cover', position: 'centre', kernel: 'cubic' }),
  read: (out, batch) => split(Object.values(out)[0].data as Float32Array, batch),
})

async function main() {
  const name = process.argv[2]
  // Any other name is a CLIP-shaped candidate (plan 16's fine-tunes): models/<name>/vision_model.onnx, the
  // shipped model's own preprocessing, `image_embeds` out.
  const enc =
    ENCODERS[name] ?? (fs.existsSync(path.join(OUT_DIR, 'models', name ?? '', 'vision_model.onnx')) ? clipShaped(name) : undefined)
  if (!enc)
    throw new Error(`usage: pnpm bench:embed <${Object.keys(ENCODERS).join('|')}|a folder in ${OUT_DIR}/models holding vision_model.onnx>`)
  const { faces, refs } = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'candidates.json'), 'utf8')) as {
    faces: UniverseFace[]
    refs: UniverseRef[]
  }
  const items = [...faces, ...refs]
  const session = await InferenceSession.create(path.join(OUT_DIR, 'models', enc.file))
  const vectors = new Map<string, Float32Array>()
  const start = Date.now()
  const BATCH = 16
  for (let i = 0; i < items.length; i += BATCH) {
    const chunk = items.slice(i, i + BATCH)
    const planes = await Promise.all(
      chunk.map(async (it) => {
        const { data, info } = await enc
          .shape(sharp(path.join(CROPS_DIR, it.crop)))
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true })
        return packCHW({ data, width: info.width, height: info.height, channels: info.channels }, enc.mean, enc.std)
      }),
    )
    const flat = new Float32Array(planes.length * planes[0].length)
    planes.forEach((p, j) => flat.set(p, j * p.length))
    const out = await session.run({ [session.inputNames[0]]: new Tensor('float32', flat, [planes.length, 3, enc.size, enc.size]) })
    enc.read(out, planes.length).forEach((v, j) => vectors.set(chunk[j].key, v))
    process.stderr.write(`\r[embed ${name}] ${Math.min(i + BATCH, items.length)}/${items.length}`)
  }
  const ms = (Date.now() - start) / items.length
  writeVectors(path.join(VECTORS_DIR, `${name}.json`), name, vectors)
  console.log(`\n[embed ${name}] ${items.length} crops, dim ${vectors.values().next().value!.length}, ${ms.toFixed(1)} ms/face on this CPU`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
