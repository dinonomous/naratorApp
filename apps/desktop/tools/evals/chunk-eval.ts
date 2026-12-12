/**
 * The panel-detector gate on the CURRENT chunk path: ml/panelDetect.ts's window pass (panel_detector.onnx, the same
 * runPanelWindow the yolo worker runs) + chunk.ts's window loop and `pickPanels`, judged against the corrected panels of
 * the gate chapters. Plain node + onnxruntime-node, CPU; reads a COPY of the dev app.db (backed up to a temp dir).
 *
 *   pnpm eval:chunk                                 gate chapters; contact sheets -> tools/evals/out/chunk-<series>-<ch>.jpg
 *   pnpm eval:chunk -- --chapters slug:3,slug:7     other chapters (e.g. held-out ones)
 *   pnpm eval:chunk -- --corrected answers.json     also score a panelCheck's answers ({"<panelId>": {x1,y1,x2,y2}}) against
 *                                                   the hand boxes (plan 37 B0), no model run needed
 *
 * Two kinds of ground truth, both from the database:
 *  - the stored `bbox_*` of a chapter a person reviewed (the gate): every panel of the chapter, run against the detector;
 *  - `panels.auto_bbox` (the detector's own box, kept when a person moves `bbox_*`): a panel where they differ is a
 *    hand fix, and the pair (auto, hand) needs no model run. Only chapters chunked after that column existed have it;
 *    older panels are null and count as "no detector box on record".
 *
 * Each strip is decoded ONCE (full width, whole height) and windows are cropRaw'd from it.
 * Caption-only cards (text on a plain background, no art) are NOT panels by the user's convention, so every metric is
 * reported twice: raw, and under the ignore rule (see captionOnly / evaluate).
 */
import './electronStub'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import sharp from 'sharp'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { castConfig, chunkerConfig } from '../../main/core/config'
import { defaultDbPath } from './dbPath'
import { contentBox, toGray, type FramingConfig } from '../../main/features/cast/framing'
import { runFacebubble } from '../../main/ml/facebubble'
import type { FacebubbleDetections } from '../../main/ml/rfdetrDecode'
import { runPanelWindow } from '../../main/ml/panelDetect'
import { iou, pickPanels, type Box, type RawBox } from '../../main/shared/media/panelGeometry'
import type { RawImage } from '../../main/shared/media/rawImage'
import type { ChapterImageSource } from '../../main/shared/media/chapterImage'
import { openStoredChapter } from './chapterSources'

// The gate chapters (plan 11): one per test series.
const GATE: [string, number][] = [
  ['the-mafia-nanny-legacy', 40],
  ['return-of-the-mad-demon', 1],
  ['morgana-and-oz', 3],
  ['lore-olympus', 4],
]

// chunk.ts's per-window NMS (ultralytics' default), copied because chunk.ts imports the worker pool (electron).
const WINDOW_IOU = 0.7

interface Metrics {
  gt: number
  pred: number
  missed: number
  extra: number
  at90: number
  p50: number
  over40: number
  /** GT panels skipped as caption-only, and predictions dropped as caption-only (ignore run only). */
  ignored: number
  captionPreds: number
  sec: number
}
interface Result {
  metrics: Omit<Metrics, 'sec'>
  missedGt: number[]
  extraPred: number[]
  ignoredGt: number[]
  captionPred: number[]
  /** Mean signed (pred - gt) per coordinate x1,y1,x2,y2 over matched pairs: a systematic offset shows here, p50 hides its sign. */
  bias: number[]
}

/**
 * Greedy one-to-one matching by descending IoU, pairs under 0.5 never match. Returns the plain result (`raw`) and the one
 * under the caption rule (`ign`): an ignored GT is never missed, a prediction matched to one is neither TP nor extra, and an
 * unmatched caption-only prediction is `captionPreds`, not extra.
 */
async function evaluate(
  gt: Box[],
  pred: Box[],
  ignoredGt: Set<number>,
  isCaption: (pi: number) => Promise<boolean>,
): Promise<{ raw: Result; ign: Result }> {
  const pairs: { g: number; p: number; iou: number }[] = []
  gt.forEach((g, gi) =>
    pred.forEach((p, pi) => {
      const v = iou(g, p)
      if (v >= 0.5) pairs.push({ g: gi, p: pi, iou: v })
    }),
  )
  pairs.sort((a, b) => b.iou - a.iou)
  const gUsed = new Set<number>()
  const pUsed = new Set<number>()
  const matches: { g: number; p: number; iou: number }[] = []
  for (const m of pairs) {
    if (gUsed.has(m.g) || pUsed.has(m.p)) continue
    gUsed.add(m.g)
    pUsed.add(m.p)
    matches.push(m)
  }
  const result = (keep: (g: number) => boolean, ignored: number[], captionPred: number[], predDropped: number): Result => {
    const ms = matches.filter((m) => keep(m.g))
    const sum = [0, 0, 0, 0]
    const errs = ms.map((m) => {
      const a = gt[m.g]
      const b = pred[m.p]
      sum[0] += b.x1 - a.x1
      sum[1] += b.y1 - a.y1
      sum[2] += b.x2 - a.x2
      sum[3] += b.y2 - a.y2
      return Math.max(Math.abs(a.x1 - b.x1), Math.abs(a.y1 - b.y1), Math.abs(a.x2 - b.x2), Math.abs(a.y2 - b.y2))
    })
    const sorted = [...errs].sort((a, b) => a - b)
    const missedGt = gt.map((_, i) => i).filter((i) => !gUsed.has(i) && keep(i))
    const extraPred = pred.map((_, i) => i).filter((i) => !pUsed.has(i) && !captionPred.includes(i))
    return {
      metrics: {
        gt: gt.length - ignored.length,
        pred: pred.length - predDropped,
        missed: missedGt.length,
        extra: extraPred.length,
        at90: ms.filter((m) => m.iou >= 0.9).length,
        p50: sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0,
        over40: errs.filter((e) => e > 40).length,
        ignored: ignored.length,
        captionPreds: captionPred.length,
      },
      missedGt,
      extraPred,
      ignoredGt: ignored,
      captionPred,
      bias: sum.map((v) => v / Math.max(1, errs.length)),
    }
  }
  const unmatched = pred.map((_, i) => i).filter((i) => !pUsed.has(i))
  const captionPred: number[] = []
  for (const i of unmatched) if (await isCaption(i)) captionPred.push(i)
  const toIgnored = matches.filter((m) => ignoredGt.has(m.g)).length
  return {
    raw: result(() => true, [], [], 0),
    ign: result((g) => !ignoredGt.has(g), [...ignoredGt], captionPred, toIgnored + captionPred.length),
  }
}

const clampBox = (b: Box, w: number, h: number): Box => ({
  x1: Math.max(0, b.x1),
  y1: Math.max(0, b.y1),
  x2: Math.min(w, b.x2),
  y2: Math.min(h, b.y2),
})

/** chunk.ts slidingWindowDetect exactly (window loop, edgeClipped flags, same config), then pickPanels and the write-time clamp. */
async function currentPipeline(img: ChapterImageSource, session: InferenceSession): Promise<{ boxes: Box[]; sec: number }> {
  const t0 = performance.now()
  const { yoloWindowHeight: windowH, yoloStride: stride, edgeClipMargin: margin, minPanelHeight } = chunkerConfig
  const raw: RawBox[] = []
  for (let y = 0; y < img.height; y += stride) {
    const yEnd = Math.min(y + windowH, img.height)
    const winH = yEnd - y
    if (winH < 64) break
    const win = (await img.readRegion({ left: 0, top: y, width: img.width, height: winH }))!
    const boxes = await runPanelWindow(
      session,
      (d, dims) => new Tensor('float32', d, dims),
      win,
      chunkerConfig.yoloInputSize,
      chunkerConfig.yoloConf,
      WINDOW_IOU,
    )
    for (const box of boxes) {
      if (box.y2 - box.y1 < minPanelHeight) continue
      raw.push({
        x1: Math.trunc(box.x1),
        y1: Math.trunc(box.y1 + y),
        x2: Math.trunc(box.x2),
        y2: Math.trunc(box.y2 + y),
        conf: box.conf,
        edgeClipped: (box.y1 <= margin && y > 0) || (box.y2 >= winH - margin && yEnd < img.height),
      })
    }
    if (yEnd === img.height) break
  }
  return { boxes: pickPanels(raw).map((b) => clampBox(b, img.width, img.height)), sec: (performance.now() - t0) / 1000 }
}

const CELL_W = 400
const CELL_H = 560
const COLS = 4
const MAX_TILES = 40

/** One tile per miss (GT red) / extra (pred magenta) / ignored caption (grey), +-200px of context; other boxes in the crop drawn thin. */
async function contactSheet(img: ChapterImageSource, gt: Box[], pred: Box[], m: Result, outFile: string): Promise<void> {
  const items = [
    ...m.missedGt.map((i) => ({
      label: `MISS gt#${i + 1} y${Math.round(gt[i].y1)} h${Math.round(gt[i].y2 - gt[i].y1)}`,
      box: gt[i],
      color: '#ff2020',
      others: pred.map((b) => ({ b, color: '#ff00ff' })),
    })),
    ...m.extraPred.map((i) => ({
      label: `EXTRA y${Math.round(pred[i].y1)} h${Math.round(pred[i].y2 - pred[i].y1)}`,
      box: pred[i],
      color: '#ff00ff',
      others: gt.map((b) => ({ b, color: '#ff2020' })),
    })),
    ...m.ignoredGt.map((i) => ({
      label: `IGNORED caption gt#${i + 1} y${Math.round(gt[i].y1)} h${Math.round(gt[i].y2 - gt[i].y1)}`,
      box: gt[i],
      color: '#999999',
      others: pred.map((b) => ({ b, color: '#ff00ff' })),
    })),
    ...m.captionPred.map((i) => ({
      label: `CAPTION-PRED y${Math.round(pred[i].y1)} h${Math.round(pred[i].y2 - pred[i].y1)}`,
      box: pred[i],
      color: '#999999',
      others: gt.map((b) => ({ b, color: '#ff2020' })),
    })),
  ]
  if (items.length === 0) return
  const shown = items.slice(0, MAX_TILES)
  const tiles = await Promise.all(
    shown.map(async (it) => {
      const top = Math.max(0, Math.floor(it.box.y1) - 200)
      const bottom = Math.min(img.height, Math.ceil(it.box.y2) + 200)
      const region = (await img.readRegion({ left: 0, top, width: img.width, height: bottom - top }))!
      const s = Math.min(CELL_W / region.width, (CELL_H - 18) / region.height)
      const w = Math.round(region.width * s)
      const h = Math.round(region.height * s)
      const rect = (b: Box, color: string, sw: number) =>
        `<rect x="${(b.x1 * s).toFixed(1)}" y="${((b.y1 - top) * s).toFixed(1)}" width="${((b.x2 - b.x1) * s).toFixed(1)}" height="${((b.y2 - b.y1) * s).toFixed(1)}" fill="none" stroke="${color}" stroke-width="${sw}"/>`
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${it.others
        .filter((o) => o.b.y2 > top && o.b.y1 < bottom && o.b !== it.box)
        .map((o) => rect(o.b, o.color, 1))
        .join('')}${rect(it.box, it.color, 3)}</svg>`
      const body = await sharp(region.data, { raw: { width: region.width, height: region.height, channels: 3 } })
        .resize(w, h)
        .composite([{ input: Buffer.from(svg) }])
        .png()
        .toBuffer()
      const label = `<svg xmlns="http://www.w3.org/2000/svg" width="${CELL_W}" height="18"><text x="4" y="13" font-family="sans-serif" font-size="12" fill="#fff">${it.label}</text></svg>`
      return sharp({ create: { width: CELL_W, height: CELL_H, channels: 3, background: '#222' } })
        .composite([
          { input: Buffer.from(label), top: 0, left: 0 },
          { input: body, top: 18, left: 0 },
        ])
        .png()
        .toBuffer()
    }),
  )
  const rows = Math.ceil(tiles.length / COLS)
  await sharp({ create: { width: COLS * (CELL_W + 4), height: rows * (CELL_H + 4), channels: 3, background: '#000' } })
    .composite(tiles.map((input, i) => ({ input, left: (i % COLS) * (CELL_W + 4), top: Math.floor(i / COLS) * (CELL_H + 4) })))
    .jpeg({ quality: 82 })
    .toFile(outFile)
  console.log(
    `  sheet ${outFile}: ${shown.length}/${items.length} tiles (${m.missedGt.length} misses, ${m.extraPred.length} extras, then ${m.ignoredGt.length} ignored GT + ${m.captionPred.length} caption preds in grey)`,
  )
}

const fmt = (m: Metrics) =>
  `gt ${String(m.gt).padStart(3)} pred ${String(m.pred).padStart(3)} missed ${String(m.missed).padStart(3)} extra ${String(m.extra).padStart(3)} @.9 ${String(m.at90).padStart(3)} p50 ${m.p50.toFixed(1).padStart(5)} >40px ${String(m.over40).padStart(3)}  ${m.sec.toFixed(1).padStart(5)}s`

// Caption-only test: facebubble on the crop, bubble + text_free boxes masked (padded), then what is left of the content box
// (framing.ts contentBox, margins and frame lines stripped) has ~no edges. Saliency = framing.ts's mean Sobel |gx|+|gy| over
// the content box's interior (1px ring skipped); under castConfig.framing.blankThresh (8) -> caption-only. A content box
// of nothing, or under 2% of it left unmasked, counts as no art too.
const MASK_PAD = 6
const MIN_UNMASKED_FRAC = 0.02
const CAP_CACHE = path.join('tools', 'evals', 'out', 'chunk-caption-dets.json')
const THRESH = castConfig.facebubble.thresholds
type CapCache = { thresholds: typeof THRESH; dets: Record<string, FacebubbleDetections> }
let capCache: CapCache = { thresholds: THRESH, dets: {} }
if (fs.existsSync(CAP_CACHE)) {
  const saved: CapCache = JSON.parse(fs.readFileSync(CAP_CACHE, 'utf8'))
  if (JSON.stringify(saved.thresholds) === JSON.stringify(THRESH)) capCache = saved
}
let faceSession: Promise<InferenceSession> | undefined

function residualSaliency(crop: RawImage, det: FacebubbleDetections): number {
  const { width: W, height: H } = crop
  const g = toGray(crop)
  const cb = contentBox(g, W, H, { ...castConfig.framing, minFacePx: castConfig.minFacePx } as FramingConfig) // contentBox reads only the margin/frame fields
  if (!cb) return 0
  const [cl, ct, cr, cbt] = cb
  const mask = new Uint8Array(W * H)
  for (const b of [...det.bubble, ...det.text_free]) {
    for (let y = Math.max(0, Math.floor(b.y1 - MASK_PAD)); y < Math.min(H, Math.ceil(b.y2 + MASK_PAD)); y++)
      mask.fill(1, y * W + Math.max(0, Math.floor(b.x1 - MASK_PAD)), y * W + Math.min(W, Math.ceil(b.x2 + MASK_PAD)))
  }
  let sum = 0
  let n = 0
  for (let y = ct + 1; y < cbt - 1; y++) {
    for (let x = cl + 1; x < cr - 1; x++) {
      const i = y * W + x
      if (mask[i]) continue
      const gx = g[i - W + 1] + 2 * g[i + 1] + g[i + W + 1] - (g[i - W - 1] + 2 * g[i - 1] + g[i + W - 1])
      const gy = g[i + W - 1] + 2 * g[i + W] + g[i + W + 1] - (g[i - W - 1] + 2 * g[i - W] + g[i - W + 1])
      sum += Math.abs(gx) + Math.abs(gy)
      n++
    }
  }
  return n < MIN_UNMASKED_FRAC * (cr - cl) * (cbt - ct) ? 0 : sum / n
}

async function captionOnly(strip: ChapterImageSource, key: string, box: Box): Promise<{ flag: boolean; sal: number }> {
  const crop = await strip.readRegion({
    left: Math.max(0, box.x1),
    top: Math.max(0, box.y1),
    width: Math.min(strip.width, box.x2) - Math.max(0, box.x1),
    height: Math.min(strip.height, box.y2) - Math.max(0, box.y1),
  })
  if (!crop || crop.width < 8 || crop.height < 8) return { flag: false, sal: NaN }
  const k = `${key}:${[box.x1, box.y1, box.x2, box.y2].map(Math.round).join(',')}`
  if (!capCache.dets[k]) {
    faceSession ??= InferenceSession.create(path.join('resources', 'models', 'facebubble.onnx'), { executionProviders: ['cpu'] })
    capCache.dets[k] = await runFacebubble(
      (await faceSession) as never,
      (d, dims) => new Tensor('float32', d, dims),
      crop,
      castConfig.facebubble.size,
      THRESH,
    )
  }
  const sal = residualSaliency(crop, capCache.dets[k])
  return { flag: sal < castConfig.framing.blankThresh, sal }
}

const arg = (name: string) => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const parseBox = (j: string | null): Box | null => {
  if (!j) return null
  const [x1, y1, x2, y2] = JSON.parse(j) as number[]
  return { x1, y1, x2, y2 }
}
const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN)

interface PanelRow {
  id: number
  chapter_id: number
  x1: number
  y1: number
  x2: number
  y2: number
  auto_bbox: string | null
}

/**
 * What the stored boxes say without running the model: panels where a person moved the detector's box (auto_bbox != bbox),
 * and, given a check's answers, whether the answer is closer to the hand box than the detector's own box was.
 */
function handFixReport(db: Database.Database, chapterIds: number[], corrected: Record<string, Box> | undefined) {
  // The dev DB gets the column when the app next starts and migrates.
  const hasAuto = (db.pragma('table_info(panels)') as { name: string }[]).some((c) => c.name === 'auto_bbox')
  const rows = db
    .prepare(
      `SELECT id, chapter_id, bbox_x1 x1, bbox_y1 y1, bbox_x2 x2, bbox_y2 y2, ${hasAuto ? 'auto_bbox' : 'NULL'} auto_bbox FROM panels
       WHERE bbox_x1 IS NOT NULL AND chapter_id IN (${chapterIds.map(() => '?').join(',') || 'NULL'})`,
    )
    .all(...chapterIds) as PanelRow[]
  const withAuto = rows.filter((r) => r.auto_bbox)
  const moved = withAuto.filter((r) => iou(parseBox(r.auto_bbox)!, r) < 1)
  console.log(`\n== hand fixes (auto_bbox vs bbox) over ${chapterIds.length} chapters`)
  console.log(
    `   ${rows.length} panels, ${withAuto.length} with a detector box on record, ${moved.length} moved by hand` +
      (withAuto.length === 0 ? '  (no ground truth of this kind yet: panels chunked before auto_bbox have none)' : ''),
  )
  if (moved.length)
    console.log(`   mean IoU detector-vs-hand on the moved ones: ${mean(moved.map((r) => iou(parseBox(r.auto_bbox)!, r))).toFixed(3)}`)
  if (!corrected) return
  const scored = withAuto.filter((r) => corrected[r.id])
  const rowsFor = (set: PanelRow[]) => ({
    n: set.length,
    auto: mean(set.map((r) => iou(parseBox(r.auto_bbox)!, r))),
    check: mean(set.map((r) => iou(corrected[r.id], r))),
    better: set.filter((r) => iou(corrected[r.id], r) > iou(parseBox(r.auto_bbox)!, r) + 1e-9).length,
    worse: set.filter((r) => iou(corrected[r.id], r) < iou(parseBox(r.auto_bbox)!, r) - 1e-9).length,
  })
  const line = (name: string, s: ReturnType<typeof rowsFor>) =>
    console.log(
      `   ${name.padEnd(22)} n ${s.n}  IoU auto ${s.auto.toFixed(3)} -> check ${s.check.toFixed(3)}  better ${s.better} worse ${s.worse}`,
    )
  const answered = Object.keys(corrected).length
  console.log(`   ${answered} answers, ${scored.length} on panels with a detector box`)
  line('all answered', rowsFor(scored))
  line('hand-moved only', rowsFor(scored.filter((r) => moved.includes(r))))
  line('untouched (must not harm)', rowsFor(scored.filter((r) => !moved.includes(r))))
}

async function main() {
  const dbPath = defaultDbPath()
  const storage = path.join(path.dirname(dbPath), 'storage')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chunk-eval-'))
  const copy = path.join(tmp, 'app.db')
  const src = new Database(dbPath, { readonly: true })
  await src.backup(copy)
  src.close()
  const db = new Database(copy, { readonly: true })

  const chapters: [string, number][] = arg('--chapters')
    ? arg('--chapters')!
        .split(',')
        .map((s) => [s.slice(0, s.lastIndexOf(':')), Number(s.slice(s.lastIndexOf(':') + 1))])
    : GATE
  const idOf = (slug: string, ch: number) =>
    (db.prepare('SELECT id FROM chapters WHERE series_slug = ? AND chapter_number = ?').get(slug, ch) as { id: number }).id
  const correctedFile = arg('--corrected')
  handFixReport(
    db,
    chapters.map(([s, c]) => idOf(s, c)),
    correctedFile ? (JSON.parse(fs.readFileSync(correctedFile, 'utf8')) as Record<string, Box>) : undefined,
  )
  if (correctedFile) {
    db.close()
    fs.rmSync(tmp, { recursive: true, force: true })
    return
  }

  const outDir = path.join('tools', 'evals', 'out')
  fs.mkdirSync(outDir, { recursive: true })
  const session = await InferenceSession.create(path.join('resources', 'models', 'panel_detector.onnx'), { executionProviders: ['cpu'] })
  const raws: Metrics[] = []
  const igns: Metrics[] = []

  for (const [slug, ch] of chapters) {
    const id = idOf(slug, ch)
    const gt = db
      .prepare(
        'SELECT bbox_x1 x1, bbox_y1 y1, bbox_x2 x2, bbox_y2 y2 FROM panels WHERE chapter_id = ? AND bbox_x1 IS NOT NULL ORDER BY panel_index',
      )
      .all(id) as Box[]
    console.log(`\n== ${slug} #${ch}: ${gt.length} GT panels`)
    const img = await openStoredChapter(db, id, storage)
    console.log(`   strip ${img.width}x${img.height}`)
    const key = `${slug}:${ch}:${img.revision}`
    const ignoredGt = new Set<number>()
    for (const [i, g] of gt.entries()) if ((await captionOnly(img, key, g)).flag) ignoredGt.add(i)
    console.log(`  ${ignoredGt.size} of ${gt.length} GT panels ignored as caption-only`)

    const p = await currentPipeline(img, session)
    const m = await evaluate(gt, p.boxes, ignoredGt, async (pi) => (await captionOnly(img, key, p.boxes[pi])).flag)
    raws.push({ ...m.raw.metrics, sec: p.sec })
    igns.push({ ...m.ign.metrics, sec: p.sec })
    console.log(`  raw ${fmt(raws.at(-1)!)}  bias ${m.raw.bias.map((v) => v.toFixed(1))}`)
    console.log(`  ign ${fmt(igns.at(-1)!)}  capPred ${m.ign.metrics.captionPreds}`)
    await contactSheet(img, gt, p.boxes, m.ign, path.join(outDir, `chunk-${slug}-${ch}.jpg`))
    fs.writeFileSync(CAP_CACHE, JSON.stringify(capCache))
    img.close()
  }

  const sum = (r: Metrics[], k: 'missed' | 'extra' | 'over40') => r.reduce((s, m) => s + m[k], 0)
  console.log('\n===== summary: missed / extra / >40px =====')
  for (const [name, r] of [
    ['raw', raws],
    ['ignore rule', igns],
  ] as const)
    console.log(
      `${name.padEnd(12)} ${sum(r, 'missed')} / ${sum(r, 'extra')} / ${sum(r, 'over40')}   per chapter: ${r.map((m) => `${m.missed}/${m.extra}/${m.over40}`).join('  ')}`,
    )

  db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
