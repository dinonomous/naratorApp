/**
 * How good is a harness at labelling speakers? (docs/plans/desktop/26-agent-speakers.md)
 *
 *   pnpm eval:speaker-agent list [N]            N hand-labelled panels to give the harness (JSON on stdout)
 *   pnpm eval:speaker-agent [proposals.jsonl]   score its proposals against the hand labels
 *
 * The harness answers with get_panel_speakers → propose_speakers, which appends to
 * userData/speaker-proposals.jsonl (the default file here). The hand labels are `speaker_labels`, read from a COPY
 * of the dev app.db. The number to beat is the nearest-face guess (`baselineCorrect`), on the same bubbles.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { baselineCorrect, iou, scoreLabel, type Box, type Outcome, type StoredLabel } from '../../main/features/labelling/speakers'
import { defaultDbPath } from './dbPath'

type Proposal = {
  panelId: number
  slug: string
  chapterNumber: number
  panelIndex: number
  model?: string
  labels: StoredLabel[]
  unsure: Box[]
}

async function openCopy(): Promise<Database.Database> {
  const copy = path.join(os.tmpdir(), `speaker-agent-${process.pid}.db`)
  const live = new Database(defaultDbPath(), { readonly: true })
  await live.backup(copy)
  live.close()
  return new Database(copy, { readonly: true })
}

const boxes = (db: Database.Database, sql: string, panelId: number): Box[] => db.prepare(sql).all(panelId) as Box[]
const facesOf = (db: Database.Database, id: number) => boxes(db, 'select x1, y1, x2, y2 from panel_faces where panel_id = ?', id)
const bubblesOf = (db: Database.Database, id: number) => boxes(db, 'select x1, y1, x2, y2 from panel_bubbles where panel_id = ?', id)
const humanOf = (db: Database.Database, id: number) =>
  (
    db
      .prepare('select bx1, by1, bx2, by2, speaker, thought, fx1, fy1, fx2, fy2 from speaker_labels where panel_id = ?')
      .all(id) as StoredLabel[]
  ).map((l) => ({ ...l, thought: !!l.thought }))

/** Hand-labelled panels, multi-face ones first (where a guess is hardest), taken round-robin across series. */
function list(db: Database.Database, n: number): void {
  const rows = db
    .prepare(
      `select c.series_slug slug, c.chapter_number chapterNumber, p.panel_index panelIndex,
              (select count(*) from panel_faces f where f.panel_id = p.id) faces
       from panels p join chapters c on c.id = p.chapter_id
       where p.id in (select panel_id from speaker_labels) and p.bubbles_model is not null
       order by faces >= 2 desc, c.series_slug, c.chapter_number, p.panel_index`,
    )
    .all() as { slug: string; chapterNumber: number; panelIndex: number; faces: number }[]
  const bySeries = new Map<string, typeof rows>()
  for (const r of rows) bySeries.set(r.slug, [...(bySeries.get(r.slug) ?? []), r])
  const picked: typeof rows = []
  while (picked.length < n && [...bySeries.values()].some((q) => q.length))
    for (const q of bySeries.values()) if (q.length && picked.length < n) picked.push(q.shift()!)
  console.log(JSON.stringify(picked.map(({ slug, chapterNumber, panelIndex }) => ({ slug, chapterNumber, panelIndex }))))
}

type Tally = Record<Outcome, number> & { baseline: number; baselineOnAnswered: number; thoughtAgree: number; thoughtSeen: number }
const empty = (): Tally => ({
  correct: 0,
  wrong: 0,
  unsure: 0,
  missed: 0,
  baseline: 0,
  baselineOnAnswered: 0,
  thoughtAgree: 0,
  thoughtSeen: 0,
})
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-')

function report(name: string, t: Tally): void {
  const total = t.correct + t.wrong + t.unsure + t.missed
  const answered = t.correct + t.wrong
  console.log(
    `${name.padEnd(12)} labels ${String(total).padStart(4)} | harness right ${pct(t.correct, answered)} of answered (${t.correct}/${answered}), ` +
      `unsure ${pct(t.unsure, total)}, missed ${pct(t.missed, total)} | nearest-face guess ${pct(t.baseline, total)} overall, ` +
      `${pct(t.baselineOnAnswered, answered)} on the same answered bubbles | thought agrees ${pct(t.thoughtAgree, t.thoughtSeen)}`,
  )
}

async function score(file: string): Promise<void> {
  const db = await openCopy()
  const latest = new Map<number, Proposal>()
  for (const line of fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())) {
    const row = JSON.parse(line) as Proposal
    latest.set(row.panelId, row)
  }
  const all = empty()
  const multi = empty()
  const drawn = { bubbles: [] as number[], faces: [] as number[] }
  const misses: string[] = []
  for (const p of latest.values()) {
    const faces = facesOf(db, p.panelId)
    const human = humanOf(db, p.panelId)
    for (const h of human) {
      const { outcome, thoughtAgrees } = scoreLabel(h, p.labels, p.unsure)
      const base = baselineCorrect(h, faces)
      for (const t of faces.length >= 2 ? [all, multi] : [all]) {
        t[outcome]++
        if (base) t.baseline++
        if (base && (outcome === 'correct' || outcome === 'wrong')) t.baselineOnAnswered++
        if (thoughtAgrees !== null) [t.thoughtSeen, t.thoughtAgree] = [t.thoughtSeen + 1, t.thoughtAgree + (thoughtAgrees ? 1 : 0)]
      }
      if (outcome === 'wrong')
        misses.push(`${p.slug} #${p.chapterNumber} panel ${p.panelIndex}: person said ${h.speaker}${h.thought ? ' (thought)' : ''}`)
    }
    // A box the harness drew is one that matches no detection; scored by its best overlap with the person's boxes.
    const detectedBubbles = bubblesOf(db, p.panelId)
    const best = (b: Box, among: Box[]) => Math.max(0, ...among.map((a) => iou(a, b)))
    const humanFaces = human.flatMap((h) => (h.fx1 === null ? [] : [{ x1: h.fx1, y1: h.fy1!, x2: h.fx2!, y2: h.fy2! }]))
    for (const l of p.labels) {
      const b = { x1: l.bx1, y1: l.by1, x2: l.bx2, y2: l.by2 }
      if (best(b, detectedBubbles) < 0.99)
        drawn.bubbles.push(
          best(
            b,
            human.map((h) => ({ x1: h.bx1, y1: h.by1, x2: h.bx2, y2: h.by2 })),
          ),
        )
      if (l.fx1 !== null) {
        const f = { x1: l.fx1, y1: l.fy1!, x2: l.fx2!, y2: l.fy2! }
        if (best(f, faces) < 0.99) drawn.faces.push(best(f, humanFaces))
      }
    }
  }
  const models = [...new Set([...latest.values()].map((p) => p.model ?? '?'))].join(', ')
  console.log(`${latest.size} panels, model(s): ${models}\n`)
  report('all', all)
  report('multi-face', multi)
  for (const [kind, ious] of Object.entries(drawn))
    if (ious.length)
      console.log(
        `drawn ${kind}: ${ious.length}, IoU >= 0.5 with a person's box: ${pct(ious.filter((v) => v >= 0.5).length, ious.length)}, mean IoU ${(ious.reduce((a, b) => a + b, 0) / ious.length).toFixed(2)}`,
      )
  if (misses.length) console.log(`\nwrong (${misses.length}):\n  ${misses.join('\n  ')}`)
}

async function main(): Promise<void> {
  const [cmd, arg] = process.argv.slice(2)
  if (cmd === 'list') return list(await openCopy(), Number(arg ?? 40))
  return score(cmd ?? path.join(path.dirname(defaultDbPath()), 'speaker-proposals.jsonl'))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
