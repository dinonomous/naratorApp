/**
 * facebubble (S4 part A): does the new face detector find what the old one did, and which faceMargin keeps
 * identity grouping at least as good? Everything is the app's own code: runFacebubble (the worker's pass),
 * clipTensor (the CLIP worker's preprocessing), expandBox, groupFaces, castConfig.groupSim, and
 * grouping-eval's `score`. Plain node + onnxruntime-node (CPU); reads a COPY of app.db, never the live file.
 *
 * Two label sets, both keyed by series/chapter + panel_index + the exact stored box:
 *   - the three `*-faces.json` hand labels (tiny: 3 to 8 faces a chapter), and
 *   - face-bench/bench.json, the 616 human-verified faces, which is what makes the margin choice mean something.
 * A chapter whose labels no longer match the stored rows (panels re-chunked since) is skipped, and says so.
 *
 *   pnpm eval:facebubble /path/to/copy-of-app.db
 */
import './electronStub'
import fs from 'node:fs'
import path from 'node:path'
import { InferenceSession, Tensor } from 'onnxruntime-node'
import { castConfig } from '../../main/core/config'
import { clipTensor, CLIP_SIZE } from '../../main/ml/clipPreprocess'
import { groupFaces } from '../../main/features/cast/faceGroups'
import { fromBlob, meanVector, l2Normalize } from '../../main/features/cast/faceVector'
import { expandBox, iou, type Box } from '../../main/shared/media/panelGeometry'
import { cropRaw, type RawImage } from '../../main/shared/media/rawImage'
import { score, type Face, type Truth } from './grouping-eval'
import { labelFileFor, type FaceLabel } from './export-labels'
import { cropPanel, detectCached, loadStrip, openDb, panelsOf } from './panelCrops'

const MARGINS = [0, 0.1, 0.2, 0.28]
const MATCH_IOU = 0.5
const HAND = [
  { series: 'morgana-and-oz', chapter: 1 },
  { series: 'the-mafia-nanny-legacy', chapter: 26 },
  { series: 'the-mafia-nanny-legacy', chapter: 31 },
]

interface LabelledChapter {
  series: string
  chapter: number
  /** `label: null` = a verified face with no cast name (scenery / extra): counts for recall, not for grouping. */
  labels: FaceLabel[]
}

const box = (b: readonly number[]): Box => ({ x1: b[0], y1: b[1], x2: b[2], y2: b[3] })
const f3 = (n: number) => n.toFixed(3)
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)

function handSet(): LabelledChapter[] {
  return HAND.map(({ series, chapter }) => ({
    series,
    chapter,
    labels: JSON.parse(fs.readFileSync(labelFileFor(series, chapter), 'utf8')).labels,
  }))
}

function benchSet(): LabelledChapter[] {
  const bench = JSON.parse(fs.readFileSync(path.join('tools', 'evals', 'face-bench', 'bench.json'), 'utf8')) as {
    faces: { key: string; series: string; chapter: number; panel: number; box: [number, number, number, number] }[]
    bench: { key: string; label: string }[]
  }
  const face = new Map(bench.faces.map((f) => [f.key, f]))
  const by = new Map<string, LabelledChapter>()
  for (const b of bench.bench) {
    const f = face.get(b.key)!
    const k = `${f.series}/${f.chapter}`
    if (!by.has(k)) by.set(k, { series: f.series, chapter: f.chapter, labels: [] })
    by.get(k)!.labels.push({ panelIndex: f.panel, box: f.box, label: b.label === '__extra__' ? null : b.label })
  }
  return [...by.values()].sort((a, b) => a.chapter - b.chapter)
}

function truthFor(ch: LabelledChapter): Truth {
  const names = [...new Set(ch.labels.map((l) => l.label).filter((n): n is string => !!n))]
  return {
    series: ch.series,
    chapter: ch.chapter,
    chapterId: 0,
    characters: names.map((n) => ({ id: n.toLowerCase(), name: n, shouldEnrol: true, appearsInPanels: [] })),
    scenery: [],
  }
}

async function main() {
  const db = openDb()
  const clip = await InferenceSession.create(path.join('resources', 'models', 'vision_model.onnx'), { executionProviders: ['cpu'] })
  const embed = async (crops: RawImage[]) => {
    const out: Float32Array[] = []
    for (let i = 0; i < crops.length; i += 8) {
      const planes = await Promise.all(crops.slice(i, i + 8).map(clipTensor))
      const batch = new Float32Array(planes.length * planes[0].length)
      planes.forEach((p, k) => batch.set(p, k * p.length))
      const r = await clip.run({ [clip.inputNames[0]]: new Tensor('float32', batch, [planes.length, 3, CLIP_SIZE, CLIP_SIZE]) })
      const data = r[clip.outputNames[0]].data as Float32Array
      const dim = data.length / planes.length
      planes.forEach((_, k) => out.push(l2Normalize(data.slice(k * dim, (k + 1) * dim))))
    }
    return out
  }
  const chapterId = (series: string, n: number) =>
    (db.prepare('SELECT id FROM chapters WHERE series_slug = ? AND chapter_number = ?').get(series, n) as { id: number } | undefined)?.id

  console.log(`castConfig.groupSim=${castConfig.groupSim} faceMargin=${castConfig.faceMargin} minFacePx=${castConfig.minFacePx}`)
  console.log(`facebubble thresholds ${JSON.stringify(castConfig.facebubble.thresholds)}`)

  for (const [setName, chapters] of [
    ['HAND LABELS (*-faces.json)', handSet()],
    ['FACE BENCH (face-bench/bench.json)', benchSet()],
  ] as const) {
    console.log(`\n==================== ${setName} ====================`)
    const grp: string[] = []
    // per row label ('old', 'new 0.10', ...) -> one entry per chapter
    const agg = new Map<string, { purity: number; completeness: number; product: number; labelled: number }[]>()
    const detAgg = new Map<
      number,
      { hit: number; labels: number; matched: number; inLabelled: number; inOld: number; faces: number; oldIn: number; old: number }
    >()
    const push = (k: string, s: ReturnType<typeof score>, labelled: number) => agg.set(k, [...(agg.get(k) ?? []), { ...s, labelled }])

    for (const ch of chapters) {
      const id = chapterId(ch.series, ch.chapter)
      const tag = `${ch.series.slice(0, 6)} ch${String(ch.chapter).padEnd(2)}`
      if (id === undefined) {
        console.log(`${tag}: not in this DB, skipped`)
        continue
      }
      const rows = db
        .prepare(
          `SELECT f.id, f.embedding, f.x1, f.y1, f.x2, f.y2, p.panel_index AS panelIndex FROM panel_faces f JOIN panels p ON p.id = f.panel_id WHERE p.chapter_id = ?`,
        )
        .all(id) as { id: number; embedding: Buffer | null; x1: number; y1: number; x2: number; y2: number; panelIndex: number }[]
      const key = (pi: number, b: readonly number[]) => `${pi}:${b.join(',')}`
      const stored = new Set(rows.map((r) => key(r.panelIndex, [r.x1, r.y1, r.x2, r.y2])))
      const live = ch.labels.filter((l) => stored.has(key(l.panelIndex, l.box)))
      if (live.length < ch.labels.length / 2) {
        console.log(`${tag}: ${live.length}/${ch.labels.length} labels match a stored row (panels re-chunked since labelling), skipped`)
        continue
      }
      const labels = live // the rest no longer exist in the DB
      const truth = truthFor({ ...ch, labels })
      const nameToId = (n: string | null) =>
        n === null ? null : (truth.characters.find((c) => c.name?.toLowerCase() === n.toLowerCase())?.id ?? null)
      const run = (faces: Face[]) =>
        score(
          groupFaces(faces, (f) => f.vector, meanVector(faces.map((f) => f.vector)), castConfig.groupSim),
          truth,
        )

      const panels = panelsOf(db, id)
      const strip = await loadStrip(db, id)
      const crops = panels.flatMap((row) => {
        const image = cropPanel(strip, row.bbox)
        return image ? [{ row, image }] : []
      })
      process.stdout.write(`${tag}: ${panels.length} panels, ${labels.length} labels...\n`)
      const dets = await detectCached(crops, castConfig.facebubble.thresholds, castConfig.facebubble.size)
      const byIndex = new Map(crops.map((c) => [c.row.panelIndex, c]))

      // OLD detector: the stored rows, their stored CLIP vectors, truth by exact box.
      const labelOf = new Map(labels.map((l) => [key(l.panelIndex, l.box), l.label]))
      const oldFaces: Face[] = rows
        .filter((r) => r.embedding)
        .map((r) => ({
          id: r.id,
          panelIndex: r.panelIndex,
          vector: fromBlob(r.embedding!),
          truth: nameToId(labelOf.get(key(r.panelIndex, [r.x1, r.y1, r.x2, r.y2])) ?? null),
        }))
      const so = run(oldFaces)
      grp.push(`${tag} OLD (stored)        ${fmt(so)}  [${oldFaces.filter((f) => f.truth).length} labelled of ${oldFaces.length}]`)
      push('old (stored rows)', so, oldFaces.filter((f) => f.truth).length)

      for (const margin of MARGINS) {
        const faces: { panelIndex: number; box: Box }[] = []
        for (const { row, image } of crops) {
          for (const f of dets.get(row.id)!.face)
            faces.push({ panelIndex: row.panelIndex, box: expandBox(f, margin, image.width, image.height) })
        }
        const matches = (f: { panelIndex: number; box: Box }, list: { panelIndex: number; box: readonly number[] }[]) =>
          list.some((l) => l.panelIndex === f.panelIndex && iou(f.box, box(l.box)) >= MATCH_IOU)
        const labelled = new Set(labels.map((l) => l.panelIndex))
        const oldList = rows.map((r) => ({ panelIndex: r.panelIndex, box: [r.x1, r.y1, r.x2, r.y2] }))
        const inLabelled = faces.filter((f) => labelled.has(f.panelIndex))
        const d = detAgg.get(margin) ?? { hit: 0, labels: 0, matched: 0, inLabelled: 0, inOld: 0, faces: 0, oldIn: 0, old: 0 }
        d.hit += labels.filter((l) => faces.some((f) => f.panelIndex === l.panelIndex && iou(f.box, box(l.box)) >= MATCH_IOU)).length
        d.labels += labels.length
        d.matched += inLabelled.filter((f) => matches(f, labels)).length
        d.inLabelled += inLabelled.length
        d.inOld += faces.filter((f) => matches(f, oldList)).length
        d.faces += faces.length
        d.oldIn += oldList.filter((o) => faces.some((f) => f.panelIndex === o.panelIndex && iou(f.box, box(o.box)) >= MATCH_IOU)).length
        d.old += oldList.length
        detAgg.set(margin, d)

        // Grouping: crop at this margin (under minFacePx = no vector, as in the app), carry the label by IoU.
        const todo = faces.flatMap((f, i) => {
          const c = cropRaw(byIndex.get(f.panelIndex)!.image, {
            left: f.box.x1,
            top: f.box.y1,
            width: f.box.x2 - f.box.x1,
            height: f.box.y2 - f.box.y1,
          })
          return c && Math.min(c.width, c.height) >= castConfig.minFacePx ? [{ i, c }] : []
        })
        const vecs = await embed(todo.map((t) => t.c))
        const embedded: Face[] = todo.map((t, k) => {
          const f = faces[t.i]
          let best: FaceLabel | undefined
          let bi = MATCH_IOU
          for (const l of labels) {
            if (l.panelIndex !== f.panelIndex) continue
            const v = iou(f.box, box(l.box))
            if (v >= bi) [best, bi] = [l, v]
          }
          return { id: t.i, panelIndex: f.panelIndex, vector: vecs[k], truth: best ? nameToId(best.label) : null }
        })
        const s = run(embedded)
        const nl = embedded.filter((f) => f.truth).length
        grp.push(`${tag} NEW margin ${margin.toFixed(2)}  ${fmt(s)}  [${nl} labelled of ${embedded.length}]`)
        push(`new ${margin.toFixed(2)}`, s, nl)
      }
    }

    console.log('\nDETECTION: new faces (expanded by margin) vs the labels, IoU >= 0.5, pooled over the set')
    console.log('  recall   = labelled faces found (scenery/extra-marked labels count as faces)')
    console.log('  prec(lb) = new faces in labelled panels that match a label; a LOWER bound, unlabelled faces there are unjudged')
    console.log('  vs-old   = new faces that match a stored old-detector row / old rows that match a new face')
    console.log('margin  labels  recall  prec(lb)  new-faces  new-in-old      old-in-new')
    for (const [m, d] of detAgg) {
      console.log(
        `${m.toFixed(2)}    ${String(d.labels).padStart(5)}  ${f3(d.hit / d.labels)}  ${f3(d.matched / Math.max(1, d.inLabelled))}     ${String(d.faces).padStart(6)}     ${d.inOld}/${d.faces} (${f3(d.inOld / d.faces)})  ${d.oldIn}/${d.old} (${f3(d.oldIn / d.old)})`,
      )
    }
    console.log(`\nGROUPING per chapter at groupSim ${castConfig.groupSim} (purity x completeness = product)`)
    console.log(grp.join('\n'))
    console.log('\nGROUPING mean over chapters')
    console.log('row                  chapters  labelled  purity  complete  product')
    for (const [k, v] of agg) {
      console.log(
        `${k.padEnd(20)} ${String(v.length).padStart(7)}  ${String(v.reduce((a, x) => a + x.labelled, 0)).padStart(8)}  ${f3(mean(v.map((x) => x.purity)))}  ${f3(mean(v.map((x) => x.completeness)))}     ${f3(mean(v.map((x) => x.product)))}`,
      )
    }
  }
  db.close()
}

function fmt(s: ReturnType<typeof score>) {
  return `groups ${String(s.groups).padStart(3)} purity ${f3(s.purity)} complete ${f3(s.completeness)} product ${f3(s.product)}`
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
