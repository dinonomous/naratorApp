/**
 * The panel-detector gate (docs/plans/desktop/13-panel-detector-integration.md P3, plan 11 swap rule): today's
 * chunk pipeline (best.onnx) vs the new one (panel_detector.onnx + combineWindows + refill) against the corrected
 * panels of the four TEST chapters. Plain node + onnxruntime-node, CPU; reads a COPY of the dev app.db.
 *
 *   pnpm eval:chunk            (contact sheets -> tools/evals/out/chunk-<series>-<ch>.jpg)
 *
 * Each strip is decoded ONCE (full width, whole height) and windows are cropRaw'd from it: same bytes as
 * decodeImage(path, window), without re-inflating the PNG from the top for every window of a 143k-px strip.
 * Per-window detections are cached across variants (a window is the same input whatever the variant), and a
 * variant's seconds = the summed cost of the windows it used + its combine time, so variants stay comparable.
 *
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
import { castConfig } from '../../main/core/config'
import { defaultDbPath } from './dbPath'
import { contentBox, toGray, type FramingConfig } from '../../main/features/cast/framing'
import { runFacebubble } from '../../main/ml/facebubble'
import type { FacebubbleDetections } from '../../main/ml/rfdetrDecode'
import {
  combineWindows,
  findHoles,
  joinPieces,
  refillWindows,
  type ChunkCombineConfig,
  type DetectWindow,
} from '../../main/features/chunking/combine'
import { runPanelWindow } from '../../main/ml/panelDetect'
import {
  computeLetterbox,
  decodeYoloOutput,
  iou,
  pickPanels,
  standardNms,
  type Box,
  type RawBox,
  type ScoredBox,
} from '../../main/shared/media/panelGeometry'
import { letterboxTensor, type RawImage } from '../../main/shared/media/rawImage'
import type { ChapterImageSource } from '../../main/shared/media/chapterImage'
import { openStoredChapter } from './chapterSources'

// The gate chapters (plan 11): one per test series.
const CHAPTERS: [string, number][] = [
  ['the-mafia-nanny-legacy', 40],
  ['return-of-the-mad-demon', 1],
  ['morgana-and-oz', 3],
  ['lore-olympus', 4],
]

// OLD pipeline = main/features/chunking/chunk.ts slidingWindowDetect (+ ULTRALYTICS_DEFAULT_IOU) and core/config.ts
// chunkerConfig, copied because core/config imports electron.
const OLD = { windowH: 4000, stride: 2000, imgsz: 512, conf: 0.5, nmsIou: 0.7, minPanelHeight: 100, edgeClipMargin: 24 }

// NEW pipeline defaults: combine.ts's doc comment (edgeMargin 10, dupIou 0.6, containFrac 0.85, central, minPanelHeight 100,
// minGap 300), conf 0.3 and per-window NMS 0.45 (the parity fixture's values), 4000 windows, input [1280,256].
const NEW = { windowH: 4000, inputSize: [1280, 256] as const, conf: 0.3, nmsIou: 0.45, blankStd: 6 }

interface Variant {
  name: string
  stride: number
  refill: boolean
  cfg: ChunkCombineConfig
}
const BASE_CFG: ChunkCombineConfig = { edgeMargin: 10, dupIou: 0.6, containFrac: 0.85, pick: 'central', minPanelHeight: 100, minGap: 300 }
const DEFAULT: Variant = { name: 'default', stride: 2000, refill: true, cfg: BASE_CFG }
// One axis at a time from the default, never the cross product.
const VARIANTS: Variant[] = [
  DEFAULT,
  { ...DEFAULT, name: 'stride2000 no-refill', refill: false },
  { ...DEFAULT, name: 'stride1250 no-refill', stride: 1250, refill: false },
  { ...DEFAULT, name: 'pick score', cfg: { ...BASE_CFG, pick: 'score' } },
  { ...DEFAULT, name: 'pick weighted', cfg: { ...BASE_CFG, pick: 'weighted' } },
  { ...DEFAULT, name: 'edgeMargin 6', cfg: { ...BASE_CFG, edgeMargin: 6 } },
  { ...DEFAULT, name: 'edgeMargin 16', cfg: { ...BASE_CFG, edgeMargin: 16 } },
]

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

type Cache = Map<string, { boxes: ScoredBox[]; ms: number }>
async function cached(cache: Cache, key: string, run: () => Promise<ScoredBox[]>): Promise<{ boxes: ScoredBox[]; ms: number }> {
  let hit = cache.get(key)
  if (!hit) {
    const t = performance.now()
    const boxes = await run()
    hit = { boxes, ms: performance.now() - t }
    cache.set(key, hit)
  }
  return hit
}

/** Today's path: window loop + edgeClipped flags exactly as slidingWindowDetect, then pickPanels, then the write-time clamp. */
async function oldPipeline(img: ChapterImageSource, session: InferenceSession, cache: Cache): Promise<{ boxes: Box[]; sec: number }> {
  let ms = 0
  const raw: RawBox[] = []
  let y = 0
  while (y < img.height) {
    const yEnd = Math.min(y + OLD.windowH, img.height)
    const winH = yEnd - y
    if (winH < 64) break
    const hit = await cached(cache, `old:${y}:${yEnd}`, async () => {
      const win = (await img.readRegion({ left: 0, top: y, width: img.width, height: winH }))!
      const tensor = new Tensor('float32', await letterboxTensor(win, OLD.imgsz), [1, win.channels, OLD.imgsz, OLD.imgsz])
      const out = (await session.run({ [session.inputNames[0]]: tensor }))[session.outputNames[0]]
      const lb = computeLetterbox(win.width, win.height, OLD.imgsz)
      return standardNms(decodeYoloOutput({ data: out.data as Float32Array, dims: out.dims as number[] }, lb, OLD.conf), OLD.nmsIou)
    })
    ms += hit.ms
    for (const box of hit.boxes) {
      if (box.y2 + y - (box.y1 + y) < OLD.minPanelHeight) continue
      const clippedTop = box.y1 <= OLD.edgeClipMargin && y > 0
      const clippedBot = box.y2 >= winH - OLD.edgeClipMargin && yEnd < img.height
      raw.push({
        x1: Math.trunc(box.x1),
        y1: Math.trunc(box.y1 + y),
        x2: Math.trunc(box.x2),
        y2: Math.trunc(box.y2 + y),
        conf: box.conf,
        edgeClipped: clippedTop || clippedBot,
      })
    }
    if (yEnd === img.height) break
    y += OLD.stride
  }
  const t = performance.now()
  const boxes = pickPanels(raw).map((b) => clampBox(b, img.width, img.height))
  return { boxes, sec: (ms + performance.now() - t) / 1000 }
}

/** window -> runPanelWindow -> combine -> holes -> refill windows -> combine again -> joinPieces -> clamp. */
async function newPipeline(
  img: ChapterImageSource,
  blank: Uint8Array,
  session: InferenceSession,
  cache: Cache,
  v: Variant,
): Promise<{ boxes: Box[]; sec: number; holes: number }> {
  let ms = 0
  const detect = async (y0: number, y1: number): Promise<DetectWindow> => {
    const hit = await cached(cache, `new:${y0}:${y1}`, async () => {
      const win = (await img.readRegion({ left: 0, top: y0, width: img.width, height: y1 - y0 }))!
      return runPanelWindow(session, (d, dims) => new Tensor('float32', d, dims), win, NEW.inputSize, NEW.conf, NEW.nmsIou)
    })
    ms += hit.ms
    return { y0, y1, imgTopEdge: y0 === 0, imgBottomEdge: y1 === img.height, boxes: hit.boxes }
  }
  const windows: DetectWindow[] = []
  for (let y = 0; y < img.height; y += v.stride) {
    const yEnd = Math.min(y + NEW.windowH, img.height)
    if (yEnd - y < 64) break
    windows.push(await detect(y, yEnd))
    if (yEnd === img.height) break
  }
  const t0 = performance.now()
  let { panels, pieces } = combineWindows(windows, img.width, img.height, v.cfg)
  let holes = 0
  if (v.refill) {
    const found = findHoles(panels, (y) => blank[y] === 1, img.height, v.cfg.minGap)
    holes = found.length
    const extra: DetectWindow[] = []
    ms += performance.now() - t0
    for (const [y0, y1] of refillWindows(found, img.height, NEW.windowH)) extra.push(await detect(y0, y1))
    const t1 = performance.now()
    ;({ panels, pieces } = combineWindows([...windows, ...extra], img.width, img.height, v.cfg))
    ms += performance.now() - t1
  } else ms += performance.now() - t0
  const t2 = performance.now()
  const boxes = [...panels, ...joinPieces(pieces, panels)]
    .map((b) => clampBox(b, img.width, img.height))
    .filter((b) => b.y2 - b.y1 >= v.cfg.minPanelHeight)
    .sort((a, b) => a.y1 - b.y1)
  return { boxes, sec: (ms + performance.now() - t2) / 1000, holes }
}

/** Row is blank when its luma std over the strip width is under NEW.blankStd (full-res, one pass over the decoded strip). */
async function blankRows(source: ChapterImageSource): Promise<Uint8Array> {
  const out = new Uint8Array(source.height)
  const luma = new Float64Array(source.width)
  for (let top = 0; top < source.height; top += 4000) {
    const img = (await source.readRegion({ left: 0, top, width: source.width, height: Math.min(4000, source.height - top) }))!
    for (let y = 0; y < img.height; y++) {
      let sum = 0
      for (let x = 0, o = y * img.width * 3; x < img.width; x++, o += 3)
        sum += luma[x] = (img.data[o] * 299 + img.data[o + 1] * 587 + img.data[o + 2] * 114) / 1000
      const mean = sum / img.width
      let sq = 0
      for (let x = 0; x < img.width; x++) sq += (luma[x] - mean) ** 2
      out[top + y] = Math.sqrt(sq / img.width) < NEW.blankStd ? 1 : 0
    }
  }
  return out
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

async function main() {
  const dbPath = defaultDbPath()
  const storage = path.join(path.dirname(dbPath), 'storage')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chunk-eval-'))
  const copy = path.join(tmp, 'app.db')
  const src = new Database(dbPath, { readonly: true })
  await src.backup(copy)
  src.close()
  const db = new Database(copy, { readonly: true })

  const outDir = path.join('tools', 'evals', 'out')
  fs.mkdirSync(outDir, { recursive: true })
  const oldSession = await InferenceSession.create(path.join('resources', 'models', 'best.onnx'), { executionProviders: ['cpu'] })
  const newSession = await InferenceSession.create(path.join('resources', 'models', 'panel_detector.onnx'), { executionProviders: ['cpu'] })

  const names = ['old', ...VARIANTS.map((v) => v.name)]
  const results = new Map<string, Metrics[]>(names.map((n) => [n, []])) // under the caption ignore rule
  const rawResults = new Map<string, Metrics[]>(names.map((n) => [n, []])) // no ignore rule
  const holeCounts: number[] = []

  for (const [slug, ch] of CHAPTERS) {
    const row = db.prepare('SELECT id FROM chapters WHERE series_slug = ? AND chapter_number = ?').get(slug, ch) as { id: number }
    const gt = db
      .prepare(
        'SELECT bbox_x1 x1, bbox_y1 y1, bbox_x2 x2, bbox_y2 y2 FROM panels WHERE chapter_id = ? AND bbox_x1 IS NOT NULL ORDER BY panel_index',
      )
      .all(row.id) as Box[]
    console.log(`\n== ${slug} #${ch}: ${gt.length} GT panels`)
    const img = await openStoredChapter(db, row.id, storage)
    console.log(`   strip ${img.width}x${img.height}`)
    const blank = await blankRows(img)

    const key = `${slug}:${ch}:${img.revision}`
    const ignoredGt = new Set<number>()
    for (const [i, g] of gt.entries()) {
      const c = await captionOnly(img, key, g)
      if (c.flag) {
        ignoredGt.add(i)
        console.log(
          `  caption-only GT #${i + 1}: y ${Math.round(g.y1)} h ${Math.round(g.y2 - g.y1)}  residual saliency ${c.sal.toFixed(2)}`,
        )
      }
    }
    console.log(`  ${ignoredGt.size} of ${gt.length} GT panels ignored as caption-only`)
    const capOf = (boxes: Box[]) => async (pi: number) => (await captionOnly(img, key, boxes[pi])).flag
    const record = (name: string, ev: { raw: Result; ign: Result }, sec: number, extra = '') => {
      rawResults.get(name)!.push({ ...ev.raw.metrics, sec })
      results.get(name)!.push({ ...ev.ign.metrics, sec })
      console.log(`  ${name.padEnd(22)} raw ${fmt(rawResults.get(name)!.at(-1)!)}${extra}`)
      console.log(`  ${''.padEnd(22)} ign ${fmt(results.get(name)!.at(-1)!)}  capPred ${ev.ign.metrics.captionPreds}`)
    }

    const o = await oldPipeline(img, oldSession, new Map())
    const om = await evaluate(gt, o.boxes, ignoredGt, capOf(o.boxes))
    record('old', om, o.sec, `  bias ${om.raw.bias.map((v) => v.toFixed(1))}`)

    const cache: Cache = new Map()
    for (const v of VARIANTS) {
      const n = await newPipeline(img, blank, newSession, cache, v)
      const m = await evaluate(gt, n.boxes, ignoredGt, capOf(n.boxes))
      record(
        v.name,
        m,
        n.sec,
        `${v.refill ? `  (${n.holes} holes)` : ''}${v === DEFAULT ? `  bias ${m.raw.bias.map((x) => x.toFixed(1))}` : ''}`,
      )
      if (v === DEFAULT) {
        holeCounts.push(n.holes)
        await contactSheet(img, gt, n.boxes, m.ign, path.join(outDir, `chunk-${slug}-${ch}.jpg`))
      }
    }
    fs.writeFileSync(CAP_CACHE, JSON.stringify(capCache))
    img.close()
  }

  const total = (r: Map<string, Metrics[]>, n: string) => r.get(n)!.reduce((s, m) => s + m.missed + m.extra + m.over40, 0)
  // best = lowest summed (missed + extra + >40px) over the four chapters under the ignore rule; the default wins ties.
  const best = VARIANTS.reduce((b, v) => (total(results, v.name) < total(results, b.name) ? v : b), DEFAULT)

  for (const [title, r] of [
    ['WITHOUT the caption ignore rule', rawResults],
    ['WITH the caption ignore rule', results],
  ] as const) {
    console.log(`\n===== summary ${title} (missed / extra / >40px) per series =====`)
    console.log('variant'.padEnd(22), CHAPTERS.map(([s]) => s.slice(0, 18).padEnd(18)).join(' '), ' total')
    for (const n of names)
      console.log(
        n.padEnd(22),
        r
          .get(n)!
          .map((m) => `${m.missed}/${m.extra}/${m.over40}`.padEnd(18))
          .join(' '),
        ` ${total(r, n)}`,
      )
  }
  console.log(
    '\nignored GT / caption preds (default variant) per series:',
    results
      .get('default')!
      .map((m) => `${m.ignored}/${m.captionPreds}`)
      .join('  '),
  )

  for (const [title, r] of [
    ['with ignore rule', results],
    ['without ignore rule', rawResults],
  ] as const) {
    for (const label of ['default', best.name === 'default' ? null : best.name]) {
      if (!label) continue
      console.log(
        `\nswap rule ${title}, ${label === 'default' ? 'default variant' : `best variant (${label})`}: new <= old on missed, extra and >40px`,
      )
      CHAPTERS.forEach(([s, c], i) => {
        const a = r.get('old')![i]
        const b = r.get(label)![i]
        const ok = b.missed <= a.missed && b.extra <= a.extra && b.over40 <= a.over40
        console.log(
          `  ${ok ? 'PASS' : 'FAIL'} ${s} #${c}: missed ${b.missed} vs ${a.missed}, extra ${b.extra} vs ${a.extra}, >40px ${b.over40} vs ${a.over40}`,
        )
      })
    }
  }
  console.log(`\nbest variant: ${best.name}; default holes per chapter: ${holeCounts.join(', ')}`)

  db.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
