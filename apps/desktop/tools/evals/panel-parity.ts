/**
 * Parity: the app's panel-detector path (main/ml/panelDetect.ts: yoloxTensor + decodeYolox + standardNms) against
 * the Python reference (YOLOX preproc, cv2.imread BGR) on real 800px windows. Fixture:
 * training/panels/parity_fixture.py (repo root). Plain node + onnxruntime-node, CPU. Exits 1 outside tolerance.
 * `pnpm eval:panel-parity`.
 */
import fs from 'node:fs'
import path from 'node:path'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { decodeImage } from '../../main/shared/media/rawImage'
import { runPanelWindow } from '../../main/ml/panelDetect'

const TOL_PX = 3
const TOL_SCORE = 0.02
const MATCH_IOU = 0.9

type Box = [number, number, number, number, number]
const fixtureDir = path.join('tools', 'evals', 'fixtures')
const jsonPath = path.join(fixtureDir, 'panel-parity.json')
if (!fs.existsSync(jsonPath) || !fs.existsSync(path.join(fixtureDir, 'panels'))) {
  console.error(
    'Missing fixture. Generate it first (reads a COPY of the dev app.db, run from the repo root, docs/training/README.md):\n  training/.venv/bin/python training/panels/parity_fixture.py',
  )
  process.exit(1)
}
const fixture = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as {
  conf: number
  nmsIou: number
  inputSize: [number, number]
  windows: { file: string; width: number; height: number; boxes: Box[] }[]
}

function iou(a: Box, b: Box): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0])
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1])
  if (w <= 0 || h <= 0) return 0
  const inter = w * h
  return inter / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter)
}

async function main() {
  const session = await InferenceSession.create(path.join('resources', 'models', 'panel_detector.onnx'), { executionProviders: ['cpu'] })
  console.log('inputs', session.inputNames, 'outputs', session.outputNames, `conf ${fixture.conf} nms ${fixture.nmsIou}`)

  let failed = false
  const fail = (msg: string) => {
    failed = true
    console.log('  FAIL', msg)
  }
  let worstPx = 0
  let worstScore = 0
  let total = 0

  for (const w of fixture.windows) {
    const file = path.join(fixtureDir, 'panels', w.file)
    if (!fs.existsSync(file)) {
      console.error(
        `Missing ${file}. Run training/.venv/bin/python training/panels/parity_fixture.py from the repo root first (it regenerates the PNGs from the dev DB).`,
      )
      process.exit(1)
    }
    const image = await decodeImage(file)
    if (image.width !== w.width || image.height !== w.height) throw new Error(`${w.file}: decoded ${image.width}x${image.height}`)
    const got = await runPanelWindow(
      session as never,
      (d, dims) => new Tensor('float32', d, dims),
      image,
      fixture.inputSize,
      fixture.conf,
      fixture.nmsIou,
    )
    const mine = got.map((b): Box => [b.x1, b.y1, b.x2, b.y2, b.conf])
    const used = new Set<number>()
    let pxMax = 0
    let scMax = 0
    for (const r of w.boxes) {
      let best = -1
      let bi = MATCH_IOU
      mine.forEach((m, i) => {
        if (!used.has(i) && iou(r, m) >= bi) [best, bi] = [i, iou(r, m)]
      })
      if (best < 0) {
        fail(`${w.file}: reference box [${r.map((v) => v.toFixed(1))}] has no match at IoU >= ${MATCH_IOU}`)
        continue
      }
      used.add(best)
      for (let k = 0; k < 4; k++) pxMax = Math.max(pxMax, Math.abs(r[k] - mine[best][k]))
      scMax = Math.max(scMax, Math.abs(r[4] - mine[best][4]))
    }
    worstPx = Math.max(worstPx, pxMax)
    worstScore = Math.max(worstScore, scMax)
    total += w.boxes.length
    console.log(
      `${w.file.padEnd(44)} ${image.width}x${image.height}  ref ${w.boxes.length} ts ${mine.length}  max dpx ${pxMax.toFixed(3)}  max dscore ${scMax.toFixed(5)}`,
    )
    if (w.boxes.length !== mine.length) fail(`${w.file}: count ${w.boxes.length} (python) vs ${mine.length} (ts)`)
    if (pxMax > TOL_PX) fail(`${w.file}: box delta ${pxMax.toFixed(2)}px > ${TOL_PX}`)
    if (scMax > TOL_SCORE) fail(`${w.file}: score delta ${scMax.toFixed(4)} > ${TOL_SCORE}`)
  }
  console.log(`\n${total} boxes over ${fixture.windows.length} windows: max dpx ${worstPx.toFixed(3)}, max dscore ${worstScore.toFixed(5)}`)
  console.log(failed ? 'PARITY FAILED' : `parity ok (<= ${TOL_PX}px, <= ${TOL_SCORE} score)`)
  process.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
