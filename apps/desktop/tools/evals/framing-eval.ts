/**
 * Auto-framing (S4 part B): how close is features/cast/framing.ts to the hand trims (`panels.trim_bbox`), and
 * which `castConfig.framing` values do better? Faces and bubbles come from the app's facebubble path (cached in
 * tools/evals/out/framing-dets.json); the rule is the app's own `frame()`. Reads a COPY of app.db.
 * Tunes on TRAIN (Mafia Nanny ch2, ch31-36), reports TRAIN and TEST (ch37-40) separately.
 *
 *   pnpm eval:framing /path/to/copy-of-app.db
 *   pnpm eval:framing /path/to/copy-of-app.db --choices answers.json   (plan 37 B2 gate, TEST only, no tuning)
 *
 * `--choices`: a frameCheck's answers as JSON, `{"<panelId>": "A"|"B"|"C"|"D"|"none"}`. The candidates are the rule's own
 * (framing.ts `collect`), so letters mean the same here as in the app. Scores the chosen frame against the hand trim and
 * against the auto frame alone on the panels answered. The panels the app WOULD ask about (needsFrameCheck) and their
 * candidates are written to tools/evals/out/framing-needs.json, which is what an agent answers from.
 */
import './electronStub'
import fs from 'node:fs'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import sharp, { type OverlayOptions } from 'sharp'
import { castConfig } from '../../main/core/config'
import { frame, toGray, type FrameBox, type FrameDebug, type FramingConfig } from '../../main/features/cast/framing'
import { FRAME_CHECK } from '../../main/features/cast/frameCheck.config'
import { frameAction, needsFrameCheck, type FrameChoice } from '../../main/features/cast/frameCheckPlan'
import { expandBox } from '../../main/shared/media/panelGeometry'
import { rawInput } from '../../main/shared/media/rawImage'
import type { ChapterImageSource } from '../../main/shared/media/chapterImage'
import { cropPanel, cropPanels, detectCached, loadStrip, openDb, panelsOf } from './panelCrops'
import { iouFrames, type GridPanel } from './framing-grid-worker'

const TRAIN = [83, 112, 113, 114, 115, 116, 117] // ch2, ch31-36
const TEST = [118, 119, 120, 121] // ch37-40
const OUT = path.join('tools', 'evals', 'out')
// Round 2 (text-only window, 16:9 prior, no mostly-in-a-bubble crops): the new knobs plus the ones round 1 showed matter.
const GRID = {
  textOnlyFrac: [0, 0.05, 0.1, 0.2],
  w169: [0, 0.3, 0.6],
  keepMin: [0.65, 0.8, 0.9],
  maxInBubble: [0.5, 1],
  wFace: [0.25, 0.5],
  wBubble: [0.5, 1],
}

interface Item extends GridPanel {
  chapterId: number
  panelId: number
  bbox: [number, number, number, number]
  nFaces: number
  nBubbles: number
  set: 'train' | 'test'
}

// Round 1's configs, spelled out because castConfig.framing moves: the rule with the new knobs at 0 IS the round-1 rule.
const OFF = { w169: 0, textOnlyFrac: 0, maxInBubble: 1 }
const OLD_DEFAULTS: FramingConfig = {
  marginStd: 6,
  frameBand: 0.04,
  lineFrac: 0.9,
  lineTol: 12,
  lineThick: 0.012,
  cell: 16,
  minScale: 0.5,
  sizeSteps: 6,
  posStep: 0.05,
  wContent: 1,
  wFace: 0.5,
  wBubble: 1,
  wBlank: 0.3,
  blankThresh: 8,
  keepMin: 0.65,
  minFacePx: castConfig.minFacePx,
  ...OFF,
}
const PREV_TUNED: FramingConfig = { ...OLD_DEFAULTS, wFace: 0.25, wBubble: 0.5, keepMin: 0.8, minScale: 0.7 }
const base = (): FramingConfig => PREV_TUNED
const pct = (xs: number[], q: number) => xs[Math.min(xs.length - 1, Math.floor(q * xs.length))]
const f2 = (n: number) => n.toFixed(2)

function stats(ious: number[]) {
  const s = [...ious].sort((a, b) => a - b)
  return {
    n: s.length,
    p25: pct(s, 0.25),
    p50: pct(s, 0.5),
    p75: pct(s, 0.75),
    ge07: s.filter((v) => v >= 0.7).length / s.length,
    mean: s.reduce((a, b) => a + b, 0) / s.length,
  }
}
const row = (label: string, ious: number[]) => {
  const s = stats(ious)
  return `${label.padEnd(24)} n=${String(s.n).padStart(3)}  p25 ${f2(s.p25)}  p50 ${f2(s.p50)}  p75 ${f2(s.p75)}  IoU>=0.7 ${(s.ge07 * 100).toFixed(0)}%  mean ${f2(s.mean)}`
}

async function main() {
  const t0 = Date.now()
  const db = openDb()
  const items: Item[] = []
  const grays: Uint8Array[] = []
  let total = 0
  console.log(
    `faceMargin ${castConfig.faceMargin} (faces fed to the rule are new-detector faces expanded by it), minFacePx ${castConfig.minFacePx}`,
  )
  console.log(`framing defaults ${JSON.stringify(castConfig.framing)}\n`)

  for (const chapterId of [...TRAIN, ...TEST]) {
    const strip = await loadStrip(db, chapterId)
    const crops = await cropPanels(strip, panelsOf(db, chapterId), true)
    strip.close()
    const dets = await detectCached(crops, castConfig.facebubble.thresholds, castConfig.facebubble.size)
    for (const { row, image } of crops) {
      const d = dets.get(row.id)!
      const faces: FrameBox[] = d.face.map((f) => expandBox(f, castConfig.faceMargin, image.width, image.height))
      const bubbles: FrameBox[] = d.bubble.map((b) => ({ x1: b.x1, y1: b.y1, x2: b.x2, y2: b.y2 }))
      const gray = toGray(image)
      items.push({
        chapterId,
        panelId: row.id,
        bbox: row.bbox,
        width: image.width,
        height: image.height,
        offset: total,
        faces,
        bubbles,
        trim: row.trim!,
        nFaces: faces.length,
        nBubbles: bubbles.length,
        set: TRAIN.includes(chapterId) ? 'train' : 'test',
      })
      grays.push(gray)
      total += gray.length
    }
    console.log(`chapter ${chapterId}: ${crops.length} panels`)
  }
  db.close()
  const sab = new SharedArrayBuffer(total)
  const pixels = new Uint8Array(sab)
  grays.forEach((g, i) => pixels.set(g, items[i].offset))
  grays.length = 0
  const train = items.filter((i) => i.set === 'train')
  const test = items.filter((i) => i.set === 'test')
  console.log(`\nTRAIN ${train.length} panels, TEST ${test.length} panels (${((Date.now() - t0) / 1000).toFixed(0)}s to load)\n`)

  const choicesFile = process.argv.includes('--choices') ? process.argv[process.argv.indexOf('--choices') + 1] : undefined
  if (choicesFile) {
    checkChoices(test, pixels, JSON.parse(fs.readFileSync(choicesFile, 'utf8')) as Record<string, FrameChoice>)
    return
  }

  const run = (set: Item[], cfg: FramingConfig) =>
    set.map((p) => ({
      p,
      box: frame(
        {
          width: p.width,
          height: p.height,
          gray: pixels.subarray(p.offset, p.offset + p.width * p.height),
          faces: p.faces,
          bubbles: p.bubbles,
        },
        cfg,
      ),
    }))
  const ious = (r: ReturnType<typeof run>) => r.map(({ p, box }) => iouFrames(box, p.trim))

  // 1. round-1 baselines (the rule with the new knobs off)
  const t1 = Date.now()
  const defTrain = ious(run(train, OLD_DEFAULTS))
  console.log(`frame() ${((Date.now() - t1) / train.length).toFixed(1)} ms/panel`)
  const defTest = ious(run(test, OLD_DEFAULTS))
  const prevTrain = ious(run(train, PREV_TUNED))
  const prevTest = ious(run(test, PREV_TUNED))
  console.log('ROUND 1 (new knobs off)')
  console.log(row('TRAIN old defaults', defTrain))
  console.log(row('TRAIN prev tuned', prevTrain))
  console.log(row('TEST  old defaults', defTest))
  console.log(row('TEST  prev tuned', prevTest))
  // The rule as shipped (castConfig.framing), with the ratio break off and on: `keepMin` is the knob.
  const shipped: FramingConfig = { ...castConfig.framing, minFacePx: castConfig.minFacePx }
  for (const keepMin of [0, 0.8]) {
    console.log(row(`TRAIN shipped keepMin ${keepMin}`, ious(run(train, { ...shipped, keepMin }))))
    console.log(row(`TEST  shipped keepMin ${keepMin}`, ious(run(test, { ...shipped, keepMin }))))
  }

  // What separates a text-only panel: masked/unmasked saliency, for TRAIN panels where the plain content box
  // beats the round-1 frame by 0.1 IoU or more.
  {
    const dbg = train.map((p, i) => {
      const d: { textRatio?: number } = {}
      const g = pixels.subarray(p.offset, p.offset + p.width * p.height)
      const input = { width: p.width, height: p.height, gray: g, faces: p.faces, bubbles: p.bubbles }
      // textOnlyFrac 2 can never be met, so a panel with bubbles always takes the text window; the ratio comes out through `d`.
      const contentIou = iouFrames(frame(input, { ...PREV_TUNED, textOnlyFrac: 2 }, d), p.trim)
      return { ratio: d.textRatio ?? 1, win: contentIou - prevTrain[i] >= 0.1, nb: p.nBubbles }
    })
    const q = (xs: number[]) =>
      xs.length
        ? [0.1, 0.5, 0.9]
            .map((v) =>
              f2(
                pct(
                  [...xs].sort((a, b) => a - b),
                  v,
                ),
              ),
            )
            .join('/')
        : '-'
    const withB = dbg.filter((d) => d.nb > 0)
    console.log(
      `textRatio p10/p50/p90, panels with bubbles: text-window-wins ${q(withB.filter((d) => d.win).map((d) => d.ratio))} (n=${withB.filter((d) => d.win).length}); rest ${q(withB.filter((d) => !d.win).map((d) => d.ratio))} (n=${withB.filter((d) => !d.win).length})`,
    )
    for (const t of [0.05, 0.1, 0.2, 0.35, 0.5])
      console.log(
        `  textRatio < ${t}: ${withB.filter((d) => d.ratio < t && d.win).length} wins, ${withB.filter((d) => d.ratio < t && !d.win).length} others`,
      )
  }

  // Shape diagnostics (TRAIN, prev tuned): which aspect do humans pick, which does the rule pick, and where does IoU go.
  {
    const bins: [string, number, number][] = [
      ['<0.45', 0, 0.45],
      ['0.45-0.7', 0.45, 0.7],
      ['0.7-0.9', 0.7, 0.9],
      ['0.9-1.2', 0.9, 1.2],
      ['1.2-1.6', 1.2, 1.6],
      ['1.6-2.0', 1.6, 2.0],
      ['>2', 2, 1e9],
    ]
    const asp = (b: readonly number[]) => (b[2] - b[0]) / (b[3] - b[1])
    const boxes = run(train, PREV_TUNED).map((r) => r.box)
    console.log('aspect bin   hand  auto  | mean IoU of the rule on panels whose HAND trim is in the bin')
    for (const [name, lo, hi] of bins) {
      const idx = train.map((_, i) => i).filter((i) => asp(train[i].trim) >= lo && asp(train[i].trim) < hi)
      const nAuto = boxes.filter((b) => asp(b) >= lo && asp(b) < hi).length
      console.log(
        `  ${name.padEnd(9)} ${String(idx.length).padStart(4)}  ${String(nAuto).padStart(4)}  | ${idx.length ? f2(idx.reduce((a, i) => a + prevTrain[i], 0) / idx.length) : '-'}`,
      )
    }
    const sizeRatio = train
      .map((p, i) => ((boxes[i][2] - boxes[i][0]) * (boxes[i][3] - boxes[i][1])) / ((p.trim[2] - p.trim[0]) * (p.trim[3] - p.trim[1])))
      .sort((a, b) => a - b)
    console.log(`  area(auto)/area(hand) p10/p50/p90: ${[0.1, 0.5, 0.9].map((q) => f2(pct(sizeRatio, q))).join('/')}`)
    const content = run(train, { ...PREV_TUNED, textOnlyFrac: 2 }).map((r) => r.box)
    const full = train.map((p): [number, number, number, number] => [0, 0, p.width, p.height])
    console.log('text-only alternatives, TRAIN panels with bubbles and textRatio < t: mean IoU of prev auto / text window / full panel')
    const dbg = train.map((p) => {
      const d: { textRatio?: number } = {}
      frame(
        {
          width: p.width,
          height: p.height,
          gray: pixels.subarray(p.offset, p.offset + p.width * p.height),
          faces: p.faces,
          bubbles: p.bubbles,
        },
        PREV_TUNED,
        d,
      )
      return d.textRatio ?? 1
    })
    for (const t of [0.1, 0.2, 0.35, 0.5]) {
      const idx = train.map((_, i) => i).filter((i) => train[i].nBubbles > 0 && dbg[i] < t)
      const m = (f: (i: number) => number) => f2(idx.reduce((a, i) => a + f(i), 0) / Math.max(1, idx.length))
      console.log(
        `  t<${t}: n=${idx.length}  auto ${m((i) => prevTrain[i])}  window ${m((i) => iouFrames(content[i], train[i].trim))}  full ${m((i) => iouFrames(full[i], train[i].trim))}`,
      )
    }
  }
  if (process.env.FRAMING_TEXTONLY) {
    for (const p of [...train, ...test]) {
      const d: { textRatio?: number } = {}
      const input = {
        width: p.width,
        height: p.height,
        gray: pixels.subarray(p.offset, p.offset + p.width * p.height),
        faces: p.faces,
        bubbles: p.bubbles,
      }
      const auto = frame(input, PREV_TUNED, d)
      if (p.nBubbles > 0 && (d.textRatio ?? 1) < 0.35) {
        const u = [
          Math.min(...p.bubbles.map((b) => b.x1)),
          Math.min(...p.bubbles.map((b) => b.y1)),
          Math.max(...p.bubbles.map((b) => b.x2)),
          Math.max(...p.bubbles.map((b) => b.y2)),
        ].map(Math.round)
        console.log(
          `${p.set} ${p.width}x${p.height} ratio ${f2(d.textRatio ?? 1)} hand [${p.trim.join(',')}] auto [${auto.join(',')}] bubbles(${p.nBubbles}) [${u.join(',')}]`,
        )
      }
    }
  }
  if (process.env.FRAMING_GRID === '0') return

  // 2. grid on TRAIN, in worker threads over the shared pixels
  const combos: { id: number; cfg: FramingConfig; v: Record<string, number> }[] = []
  for (const textOnlyFrac of GRID.textOnlyFrac)
    for (const w169 of GRID.w169)
      for (const keepMin of GRID.keepMin)
        for (const maxInBubble of GRID.maxInBubble)
          for (const wFace of GRID.wFace)
            for (const wBubble of GRID.wBubble) {
              const v = { textOnlyFrac, w169, keepMin, maxInBubble, wFace, wBubble }
              combos.push({ id: combos.length, cfg: { ...base(), ...v }, v })
            }
  const trainPanels = train.map(({ width, height, offset, faces, bubbles, trim }): GridPanel => ({
    width,
    height,
    offset,
    faces,
    bubbles,
    trim,
  }))
  const N = 14
  console.log(`\ngrid: ${combos.length} combos x ${train.length} TRAIN panels on ${N} workers`)
  const t2 = Date.now()
  const results = (
    await Promise.all(
      Array.from({ length: N }, (_, k) => {
        const mine = combos.filter((c) => c.id % N === k).map(({ id, cfg }) => ({ id, cfg }))
        return new Promise<{ id: number; mean: number }[]>((resolve, reject) => {
          const w = new Worker(path.join(__dirname, 'framing-grid-worker.js'), {
            workerData: { gray: sab, panels: trainPanels, combos: mine },
          })
          w.once('message', resolve)
          w.once('error', reject)
        })
      }),
    )
  ).flat()
  console.log(`grid done in ${((Date.now() - t2) / 1000).toFixed(0)}s`)
  results.sort((a, b) => b.mean - a.mean)
  console.log(`prev tuned TRAIN mean ${f2(stats(prevTrain).mean)}; top 8 combos by TRAIN mean IoU:`)
  for (const r of results.slice(0, 8)) console.log(`  ${f2(r.mean)}  ${JSON.stringify(combos[r.id].v)}`)
  const worstCombo = results[results.length - 1]
  console.log(`  worst combo ${f2(worstCombo.mean)}  ${JSON.stringify(combos[worstCombo.id].v)}`)
  // Marginal effect of each knob: mean over all combos with that value (is the surface flat?).
  for (const [k, vals] of Object.entries(GRID)) {
    console.log(
      `  ${k}: ${vals.map((v) => `${v} -> ${f2(results.filter((r) => combos[r.id].v[k] === v).reduce((a, r) => a + r.mean, 0) / (combos.length / vals.length))}`).join('   ')}`,
    )
  }

  // 3. report tuned vs defaults vs the Python rule
  const tuned = { ...base(), ...combos[results[0].id].v }
  const tunedTrain = ious(run(train, tuned))
  const tunedRun = run(test, tuned)
  const tunedTest = ious(tunedRun)
  console.log(`\nTUNED ${JSON.stringify(combos[results[0].id].v)}`)
  console.log(row('TRAIN old defaults', defTrain))
  console.log(row('TRAIN prev tuned', prevTrain))
  console.log(row('TRAIN new tuned', tunedTrain))
  console.log(row('TEST  old defaults', defTest))
  console.log(row('TEST  prev tuned', prevTest))
  console.log(row('TEST  new tuned', tunedTest))
  console.log('old Python rule (all 732, used text_free): p25 0.70  p50 0.83  p75 0.91  IoU>=0.7 76%')

  // 4. contact sheet: the 30 worst TEST panels at the tuned params
  const worst = tunedRun
    .map((r, i) => ({ ...r, iou: tunedTest[i] }))
    .sort((a, b) => a.iou - b.iou)
    .slice(0, 30)
  const aspect = (b: readonly number[]) => (b[2] - b[0]) / (b[3] - b[1])
  const full = (p: Item, b: number[]) => b[0] === 0 && b[1] === 0 && b[2] === p.width && b[3] === p.height
  console.log('\nWORST 30 (TEST, tuned): iou  faces bubbles  hand-aspect auto-aspect  auto=full')
  for (const w of worst)
    console.log(
      `  ${f2(w.iou)}   ${w.p.nFaces}     ${w.p.nBubbles}      ${f2(aspect(w.p.trim))}        ${f2(aspect(w.box))}       ${full(w.p, w.box)}`,
    )
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  console.log(
    `  tally: with faces ${worst.filter((w) => w.p.nFaces > 0).length}/30, faceless ${worst.filter((w) => w.p.nFaces === 0).length}/30; ` +
      `with bubbles ${worst.filter((w) => w.p.nBubbles > 0).length}/30 (median ${med(worst.map((w) => w.p.nBubbles))}); ` +
      `median aspect hand ${f2(med(worst.map((w) => aspect(w.p.trim))))} vs auto ${f2(med(worst.map((w) => aspect(w.box))))}; ` +
      `auto = full panel ${worst.filter((w) => full(w.p, w.box)).length}/30; ` +
      `auto bigger than hand ${worst.filter((w) => (w.box[2] - w.box[0]) * (w.box[3] - w.box[1]) > (w.p.trim[2] - w.p.trim[0]) * (w.p.trim[3] - w.p.trim[1])).length}/30`,
  )
  const all = tunedRun.map((r, i) => ({ ...r, iou: tunedTest[i] }))
  const tally = (name: string, sel: (p: Item) => boolean) => {
    const g = all.filter((a) => sel(a.p))
    return `${name}: n=${g.length} median IoU ${g.length ? f2(med(g.map((a) => a.iou))) : '-'} share>=0.7 ${g.length ? ((g.filter((a) => a.iou >= 0.7).length / g.length) * 100).toFixed(0) : '-'}%`
  }
  console.log(
    `TEST by content (tuned) -> ${tally('faces', (p) => p.nFaces > 0)} | ${tally('faceless', (p) => p.nFaces === 0)} | ${tally('bubbles', (p) => p.nBubbles > 0)} | ${tally('no bubbles', (p) => p.nBubbles === 0)}`,
  )

  await contactSheet(worst, path.join(OUT, 'framing-worst.jpg'))
  console.log(`\ncontact sheet: ${path.join(process.cwd(), OUT, 'framing-worst.jpg')}   (total ${((Date.now() - t0) / 1000).toFixed(0)}s)`)
}

/** B2's gate: a frame-check's choices on held-out panels vs the hand trims, next to the auto frame alone. */
function checkChoices(test: Item[], pixels: Uint8Array, choices: Record<string, FrameChoice>) {
  const cfg: FramingConfig = { ...castConfig.framing, minFacePx: castConfig.minFacePx }
  const needs: Record<number, number[][]> = {}
  const scored: { auto: number; chosen: number; choice: FrameChoice }[] = []
  for (const p of test) {
    const debug: FrameDebug = { collect: { n: FRAME_CHECK.candidates, distinct: FRAME_CHECK.distinct } }
    const auto = frame(
      {
        width: p.width,
        height: p.height,
        gray: pixels.subarray(p.offset, p.offset + p.width * p.height),
        faces: p.faces,
        bubbles: p.bubbles,
      },
      cfg,
      debug,
    )
    const candidates = debug.candidates ?? []
    if (needsFrameCheck(candidates, p, FRAME_CHECK)) needs[p.panelId] = candidates.map((c) => c.frame)
    const choice = choices[p.panelId]
    if (!choice) continue
    const action = frameAction(
      choice,
      candidates.map((c) => c.frame),
      p,
    )
    scored.push({
      auto: iouFrames(auto, p.trim),
      chosen: iouFrames(action.kind === 'apply' ? action.frame : auto, p.trim),
      choice,
    })
  }
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, 'framing-needs.json'), JSON.stringify(needs))
  console.log(
    `TEST ${test.length} panels: ${Object.keys(needs).length} would be asked (list: ${path.join(OUT, 'framing-needs.json')}); ${scored.length} answered, ${scored.filter((s) => s.choice === 'none').length} none`,
  )
  if (scored.length === 0) return
  console.log(
    row(
      'answered, auto frame',
      scored.map((s) => s.auto),
    ),
  )
  console.log(
    row(
      'answered, check chose',
      scored.map((s) => s.chosen),
    ),
  )
  const eps = 1e-9
  console.log(
    `better ${scored.filter((s) => s.chosen > s.auto + eps).length}, worse ${scored.filter((s) => s.chosen < s.auto - eps).length}, same ${scored.filter((s) => Math.abs(s.chosen - s.auto) <= eps).length}`,
  )
  console.log(
    `gate: check mean IoU ${f2(stats(scored.map((s) => s.chosen)).mean)} must beat auto ${f2(stats(scored.map((s) => s.auto)).mean)}`,
  )
}

/** Hand trim yellow, auto frame magenta, bubbles thin cyan; one cell per panel, 6 x 5. */
async function contactSheet(worst: { p: Item; box: readonly number[]; iou: number }[], file: string) {
  const COLS = 6
  const CW = 330
  const CH = 440
  const rows = Math.ceil(worst.length / COLS)
  const strips = new Map<number, ChapterImageSource>()
  const db = openDb()
  const cells: OverlayOptions[] = []
  for (const [i, { p, box, iou }] of worst.entries()) {
    if (!strips.has(p.chapterId)) strips.set(p.chapterId, await loadStrip(db, p.chapterId))
    const image = (await cropPanel(strips.get(p.chapterId)!, p.bbox))!
    const s = Math.min((CW - 8) / p.width, (CH - 30) / p.height)
    const w = Math.max(1, Math.round(p.width * s))
    const h = Math.max(1, Math.round(p.height * s))
    const rect = (b: readonly number[], color: string, sw: number) =>
      `<rect x="${b[0] * s}" y="${b[1] * s}" width="${(b[2] - b[0]) * s}" height="${(b[3] - b[1]) * s}" fill="none" stroke="${color}" stroke-width="${sw}"/>`
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">` +
      p.bubbles.map((b) => rect([b.x1, b.y1, b.x2, b.y2], '#00e5ff', 1)).join('') +
      rect(p.trim, '#ffe600', 3) +
      rect(box, '#ff00cc', 3) +
      `</svg>`
    const img = await sharp(image.data, rawInput(image))
      .resize(w, h)
      .composite([{ input: Buffer.from(svg) }])
      .png()
      .toBuffer()
    const label = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="22"><text x="4" y="16" font-size="14" font-family="sans-serif" fill="#fff">#${i + 1} IoU ${f2(iou)} f${p.nFaces} b${p.nBubbles} ch${p.chapterId} p${p.panelId}</text></svg>`,
    )
    const x = (i % COLS) * CW
    const y = Math.floor(i / COLS) * CH
    cells.push({ input: img, left: x + 4, top: y + 26 }, { input: label, left: x, top: y + 2 })
  }
  for (const source of strips.values()) source.close()
  db.close()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  await sharp({ create: { width: COLS * CW, height: rows * CH, channels: 3, background: '#222' } })
    .composite(cells)
    .jpeg({ quality: 82 })
    .toFile(file)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
