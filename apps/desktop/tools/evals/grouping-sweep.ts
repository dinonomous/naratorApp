/**
 * Sweeps castId's face grouping (production `groupFaces`) against hand labels keyed by panel_faces id, with and
 * without its two options: the same-panel rule and the singleton attach pass.
 *
 *   pnpm eval:grouping-sweep --db <COPY of app.db> --truth <faceId→{label}.json> --series <slug>
 *
 * Built for True Beauty (docs/plans/desktop/17, /tmp/plan17/ground-truth.json): a series the fine-tuned encoder
 * never saw. Every labelled face of a chapter is clustered as if nothing were named (a new series' first run).
 * Chapters split DEV (odd) / TEST (even): pick on DEV, read TEST.
 *
 * Scored per same-person PAIR: a merge of two people names a whole group wrong later, a split costs a click.
 * `__extra__` / `__nonface__` faces take part in clustering but not in pairs; `extras in cast` counts those that
 * landed in a group holding a real character. `__unsure__` is left out entirely.
 */
import fs from 'node:fs'
import { groupFaces } from '../../main/features/cast/faceGroups'
import { fromBlob, meanVector } from '../../main/features/cast/faceVector'

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { DatabaseSync } = require('node:sqlite')

const arg = (name: string): string => {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0 || !process.argv[i + 1]) throw new Error(`missing --${name}`)
  return process.argv[i + 1]
}
const truth = JSON.parse(fs.readFileSync(arg('truth'), 'utf8')) as Record<string, { label: string }>
const series = arg('series')
const db = new DatabaseSync(arg('db'), { readOnly: true })

const UNKNOWN = new Set(['__extra__', '__nonface__', '__new__'])
interface Face {
  id: number
  chapter: number
  panel: number
  label: string
  v: Float32Array
}
const rows = db
  .prepare(
    `SELECT f.id, f.embedding e, f.panel_id panel, c.chapter_number chapter FROM panel_faces f
     JOIN panels p ON p.id = f.panel_id JOIN chapters c ON c.id = p.chapter_id
     WHERE c.series_slug = ? AND f.embedding IS NOT NULL`,
  )
  .all(series) as { id: number; e: Uint8Array; panel: number; chapter: number }[]
const all = rows.map((r) => ({ ...r, v: fromBlob(Buffer.from(r.e)) }))
// The app centres on the gallery mean; across a whole series the face mean is the nearest stand-in.
const mean = meanVector(all.map((r) => r.v))
const faces: Face[] = all
  .filter((r) => truth[r.id] && truth[r.id].label !== '__unsure__')
  .map((r) => ({ id: r.id, chapter: r.chapter, panel: r.panel, label: truth[r.id].label, v: r.v }))

type Opts = { threshold: number; samePanel: boolean; attach: number | null }

function score(o: Opts, split: 'dev' | 'test') {
  let tp = 0
  let fp = 0
  let fn = 0
  let extras = 0
  let groups = 0
  let singletons = 0
  for (const ch of [...new Set(faces.map((f) => f.chapter))].filter((c) => (c % 2 === 1) === (split === 'dev'))) {
    const items = faces.filter((f) => f.chapter === ch)
    const out = groupFaces(items, (f) => f.v, mean, o.threshold, {
      panelOf: o.samePanel ? (f) => f.panel : undefined,
      attachThreshold: o.attach ?? undefined,
    })
    groups += out.length
    singletons += out.filter((g) => g.members.length === 1).length
    const groupOf = new Map<number, number>()
    out.forEach((g, i) => g.members.forEach((f) => groupOf.set(f.id, i)))
    const known = items.filter((f) => !UNKNOWN.has(f.label))
    for (let i = 0; i < known.length; i++)
      for (let j = i + 1; j < known.length; j++) {
        const same = known[i].label === known[j].label
        const together = groupOf.get(known[i].id) === groupOf.get(known[j].id)
        if (same && together) tp++
        else if (together) fp++
        else if (same) fn++
      }
    for (const g of out) if (g.members.some((f) => !UNKNOWN.has(f.label))) extras += g.members.filter((f) => UNKNOWN.has(f.label)).length
  }
  const precision = tp + fp ? (100 * tp) / (tp + fp) : 0
  const recall = tp + fn ? (100 * tp) / (tp + fn) : 0
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0
  return { precision, recall, f1, extras, groups, singletons }
}

const fmt = (o: Opts, s: ReturnType<typeof score>) =>
  `${o.threshold.toFixed(2)} ${o.samePanel ? 'panel' : '     '} ${o.attach === null ? '  -  ' : o.attach.toFixed(2)} | ` +
  `P ${s.precision.toFixed(1).padStart(5)} R ${s.recall.toFixed(1).padStart(5)} F1 ${s.f1.toFixed(1).padStart(5)} | ` +
  `groups ${String(s.groups).padStart(3)} single ${String(s.singletons).padStart(3)} extras-in-cast ${s.extras}`

console.log(`${series}: ${faces.length} labelled faces (${faces.filter((f) => !UNKNOWN.has(f.label)).length} cast)`)
const grid: Opts[] = []
for (const threshold of [0.15, 0.2, 0.25, 0.3, 0.35, 0.4])
  for (const samePanel of [false, true])
    for (const attach of [null, threshold - 0.05, threshold - 0.1]) grid.push({ threshold, samePanel, attach })

const dev = grid.map((o) => ({ o, s: score(o, 'dev') }))
console.log('\nDEV (odd chapters), sorted by F1 among precision >= 90:')
for (const { o, s } of dev
  .filter((d) => d.s.precision >= 90)
  .sort((a, b) => b.s.f1 - a.s.f1)
  .slice(0, 10))
  console.log('  ' + fmt(o, s))
const best = dev.filter((d) => d.s.precision >= 90).sort((a, b) => b.s.f1 - a.s.f1)[0]

console.log('\nTEST (even chapters):')
const shipped: Opts = { threshold: 0.35, samePanel: false, attach: null }
console.log('  shipped  ' + fmt(shipped, score(shipped, 'test')))
if (best) console.log('  dev-best ' + fmt(best.o, score(best.o, 'test')))
for (const o of [
  { threshold: 0.25, samePanel: false, attach: null },
  { threshold: 0.2, samePanel: false, attach: null },
  { threshold: 0.25, samePanel: true, attach: null },
  { threshold: 0.25, samePanel: true, attach: 0.2 },
  { threshold: 0.2, samePanel: true, attach: null },
  { threshold: 0.2, samePanel: true, attach: 0.15 },
])
  console.log('           ' + fmt(o, score(o, 'test')))
