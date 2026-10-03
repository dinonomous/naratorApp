/**
 * Proves the exported crops are the pixels castId encoded.
 *
 *   pnpm bench:check-crops
 *
 * Re-embeds a seeded sample of crops with the SHIPPED CLIP model and the
 * worker's exact preprocessing (main/ml/workers/clip.worker.ts), then compares
 * against the vectors castId stored. If they match, any other encoder fed
 * these crops is seeing what CLIP saw — which is the precondition for calling
 * the comparison fair. If they don't, the crop export is wrong and every
 * number the bench produces is about different images.
 */
import fs from 'node:fs'
import path from 'node:path'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import sharp from 'sharp'
import { packCHW } from '../../../main/shared/media/rawImage'
import { cosineSim } from '../../../main/features/cast/faceVector'
import { CROPS_DIR, OUT_DIR, VECTORS_DIR, readVectors, type UniverseFace, type UniverseRef } from './common'

// Copied from clip.worker.ts on purpose: importing the worker would pull in piscina.
const SIZE = 224
const MEAN = [0.48145466, 0.4578275, 0.40821073]
const STD = [0.26862954, 0.26130258, 0.27577711]

async function main() {
  const { faces, refs } = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'candidates.json'), 'utf8')) as {
    faces: UniverseFace[]
    refs: UniverseRef[]
  }
  const stored = readVectors(path.join(VECTORS_DIR, 'clip.json'))
  const session = await InferenceSession.create(path.join('resources', 'models', 'vision_model.onnx'))

  // Every 25th face and every 6th reference: spread over chapters and sizes.
  const sample = [...faces.filter((_, i) => i % 25 === 0), ...refs.filter((_, i) => i % 6 === 0)]
  const sims: { key: string; sim: number }[] = []
  for (const item of sample) {
    const { data, info } = await sharp(path.join(CROPS_DIR, item.crop))
      .resize(SIZE, SIZE, { fit: 'cover', position: 'centre', kernel: 'cubic' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    const plane = packCHW({ data, width: info.width, height: info.height, channels: info.channels }, MEAN, STD)
    const out = await session.run({ [session.inputNames[0]]: new Tensor('float32', plane, [1, 3, SIZE, SIZE]) })
    const v = out[session.outputNames[0]].data as Float32Array
    sims.push({ key: item.key, sim: cosineSim(v, stored.get(item.key)!) })
  }
  sims.sort((a, b) => a.sim - b.sim)
  const median = sims[Math.floor(sims.length / 2)].sim
  console.log(`[check-crops] ${sims.length} crops re-embedded with the shipped CLIP model`)
  console.log(`  cosine to the stored vector: min ${sims[0].sim.toFixed(5)}  median ${median.toFixed(5)}`)
  console.log(
    `  worst: ${sims
      .slice(0, 3)
      .map((s) => `${s.key} ${s.sim.toFixed(4)}`)
      .join(' | ')}`,
  )
  if (sims[0].sim < 0.99) {
    console.error('  FAIL: a crop does not reproduce its stored vector — the export is not what castId encoded.')
    process.exit(1)
  }
  console.log('  PASS: the crops are the pixels castId encoded.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
