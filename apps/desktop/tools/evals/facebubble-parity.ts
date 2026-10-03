/**
 * Parity: the app's facebubble path (main/ml/facebubble.ts: sharp resize + packCHW + decodeRfDetr,
 * the same code the piscina worker runs) against the Python reference (`Student.predict`, cv2
 * resize), on real panel crops. Fixture: training/facebubble/parity_fixture.py (repo root).
 * Plain node + onnxruntime-node, CPU. Exits 1 outside tolerance. `pnpm eval:facebubble-parity`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { decodeImage } from '../../main/shared/media/rawImage'
import { runFacebubble } from '../../main/ml/facebubble'
import { FACEBUBBLE_CLASSES, type FacebubbleClass } from '../../main/ml/rfdetrDecode'

const TOL_PX = 3
const TOL_SCORE = 0.02
const MATCH_IOU = 0.9

type Box = [number, number, number, number, number]
const fixtureDir = path.join('tools', 'evals', 'fixtures')
const fixture = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'facebubble-parity.json'), 'utf8')) as {
  thresholds: Record<FacebubbleClass, number>
  panels: { file: string; width: number; height: number; boxes: Record<FacebubbleClass, Box[]> }[]
}

function iou(a: Box, b: Box): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0])
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
  if (w <= 0 || h <= 0) return 0
  const inter = w * h
  return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)
}

async function main() {
  const session = await InferenceSession.create(path.join('resources', 'models', 'facebubble.onnx'), { executionProviders: ['cpu'] })
  console.log('inputs', session.inputNames, 'outputs', session.outputNames)

  const worst = Object.fromEntries(FACEBUBBLE_CLASSES.map((c) => [c, { px: 0, score: 0, n: 0 }]))
  let failed = false
  const fail = (msg: string) => {
    failed = true
    console.log('  FAIL', msg)
  }

  for (const p of fixture.panels) {
    const image = await decodeImage(path.join(fixtureDir, 'facebubble', p.file))
    if (image.width !== p.width || image.height !== p.height) throw new Error(`${p.file}: decoded ${image.width}x${image.height}`)
    const got = await runFacebubble(session as never, (d, dims) => new Tensor('float32', d, dims), image, 768, fixture.thresholds)
    console.log(p.file, `${image.width}x${image.height}`)
    for (const cls of FACEBUBBLE_CLASSES) {
      const ref = p.boxes[cls]
      const mine = got[cls].map((b): Box => [b.x1, b.y1, b.x2, b.y2, b.conf])
      const used = new Set<number>()
      let pxMax = 0
      let scMax = 0
      for (const r of ref) {
        let best = -1
        let bi = MATCH_IOU
        mine.forEach((m, i) => {
          if (!used.has(i) && iou(r, m) >= bi) [best, bi] = [i, iou(r, m)]
        })
        if (best < 0) {
          fail(`${cls}: reference box [${r.map((v) => v.toFixed(1))}] has no match at IoU >= ${MATCH_IOU}`)
          continue
        }
        used.add(best)
        for (let k = 0; k < 4; k++) pxMax = Math.max(pxMax, Math.abs(r[k] - mine[best][k]))
        scMax = Math.max(scMax, Math.abs(r[4] - mine[best][4]))
      }
      const w = worst[cls]
      w.px = Math.max(w.px, pxMax)
      w.score = Math.max(w.score, scMax)
      w.n += ref.length
      console.log(`  ${cls.padEnd(9)} ref ${ref.length} ts ${mine.length}  max dpx ${pxMax.toFixed(2)}  max dscore ${scMax.toFixed(4)}`)
      if (ref.length !== mine.length) fail(`${cls}: count ${ref.length} (python) vs ${mine.length} (ts)`)
      if (pxMax > TOL_PX) fail(`${cls}: box delta ${pxMax.toFixed(2)}px > ${TOL_PX}`)
      if (scMax > TOL_SCORE) fail(`${cls}: score delta ${scMax.toFixed(4)} > ${TOL_SCORE}`)
    }
  }
  console.log('\nclass      boxes  max dpx  max dscore')
  for (const c of FACEBUBBLE_CLASSES)
    console.log(
      `${c.padEnd(10)} ${String(worst[c].n).padStart(5)}  ${worst[c].px.toFixed(2).padStart(7)}  ${worst[c].score.toFixed(4).padStart(10)}`,
    )
  console.log(failed ? '\nPARITY FAILED' : `\nparity ok (<= ${TOL_PX}px, <= ${TOL_SCORE} score)`)
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
