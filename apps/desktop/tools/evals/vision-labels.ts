/**
 * Score the vision stage against the hand labels (plan 37 V1). Compares image layouts (per panel vs sheet) by scoring
 * two runs of the same chapters side by side. Reads a COPY of app.db, never the live file. No model, no paid call.
 *
 *   pnpm eval:vision-labels COPY.db                          chapters ranked by hand labels (pick the comparison set)
 *   pnpm eval:vision-labels COPY.db --chapters 12,13         score each chapter's latest vision rows
 *   pnpm eval:vision-labels COPY.db --chapters 12,13 --since 5400
 *       before = each panel's latest row with vision_results.id < 5400, after = latest with id >= 5400
 *       (take the id as `select max(id) from vision_results` just BEFORE the second run; chapters ids are DB ids, as listed).
 *
 * What the labels can and cannot score:
 *   - text_labels are BOXES, with no transcription, so there is no ground-truth text and no true CER. What they give:
 *     does a reviewed panel (not text-only) have any text, and did vision write a line for it (presence P/R).
 *     With --since, "text drift" is the CER between the two runs' dialogue on the same panels. It is agreement, not accuracy.
 *   - speaker_labels are bubble boxes with a speaker KIND (face / offscreen / narration) and a thought flag. Vision's
 *     lines carry no boxes, so lines are matched to labelled bubbles by READING ORDER (top to bottom, then left to
 *     right), only on panels where the counts agree; a panel whose counts differ is reported as a count mismatch and
 *     not paired. A line's kind is read from its speaker: Narrator -> narration, Off-panel -> offscreen, else face.
 *     Identity is scored only when the label's face box overlaps (IoU >= 0.3) a panel_faces row that has a cast name.
 */
import path from 'node:path'
import Database from 'better-sqlite3'
import { defaultDbPath } from './dbPath'

const args = process.argv.slice(2)
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}
const dbArg = args.find((a) => !a.startsWith('--') && a !== flag('chapters') && a !== flag('since'))
if (!dbArg) {
  console.error('usage: pnpm eval:vision-labels COPY-of-app.db [--chapters id,id] [--since vision_results.id]')
  process.exit(1)
}
if (path.resolve(dbArg) === path.resolve(defaultDbPath())) {
  console.error('That is the live app.db. Pass a COPY (cp app.db /tmp/app-copy.db).')
  process.exit(1)
}
const db = new Database(dbArg, { readonly: true })
const TEXT_ONLY_MODEL = 'ocr/ppocr-en' // repository/visionResults.ts, repeated: that file pulls in the DB layer

type Box = { x1: number; y1: number; x2: number; y2: number }
const iou = (a: Box, b: Box) => {
  const w = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)
  const h = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1)
  if (w <= 0 || h <= 0) return 0
  const i = w * h
  return i / ((a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - i)
}
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
function levenshtein(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-')

// --- list mode ---------------------------------------------------------------------------------------------------
const chapterArg = flag('chapters')
if (!chapterArg) {
  const rows = db
    .prepare(
      `SELECT c.id, c.series_slug slug, c.chapter_number n,
              (SELECT count(*) FROM speaker_labels s JOIN panels p ON p.id = s.panel_id WHERE p.chapter_id = c.id) bubbles,
              (SELECT count(*) FROM text_reviews r JOIN panels p ON p.id = r.panel_id WHERE p.chapter_id = c.id AND r.text_only = 0) reviewed,
              (SELECT count(DISTINCT v.panel_id) FROM vision_results v JOIN panels p ON p.id = v.panel_id
                WHERE p.chapter_id = c.id AND v.model != '${TEXT_ONLY_MODEL}' AND v.extraction_failed = 0) seen,
              (SELECT group_concat(DISTINCT v.model) FROM vision_results v JOIN panels p ON p.id = v.panel_id WHERE p.chapter_id = c.id AND v.model != '${TEXT_ONLY_MODEL}') models
       FROM chapters c ORDER BY bubbles DESC, reviewed DESC LIMIT 20`,
    )
    .all() as { id: number; slug: string; n: number; bubbles: number; reviewed: number; seen: number; models: string | null }[]
  const maxId = (db.prepare('SELECT max(id) m FROM vision_results').get() as { m: number }).m
  console.log(`chapters with the most labels (max vision_results.id now: ${maxId})\n`)
  console.log('chapter id  series / no.                       bubbles  reviewed  panels w/ vision  models')
  for (const r of rows)
    console.log(
      `${String(r.id).padStart(10)}  ${`${r.slug.slice(0, 26)} #${r.n}`.padEnd(32)} ${String(r.bubbles).padStart(6)}  ${String(r.reviewed).padStart(8)}  ${String(r.seen).padStart(16)}  ${r.models ?? ''}`,
    )
  process.exit(0)
}

// --- scoring -----------------------------------------------------------------------------------------------------
const since = flag('since') ? Number(flag('since')) : null
const chapterIds = chapterArg.split(',').map(Number)

interface Line {
  speaker: string
  thought: boolean
  text: string
}
function parseLines(dialogue: string | null): Line[] {
  return (dialogue ?? '')
    .split('\n')
    .map((l) => /^\s*(.+?)(\s*\(thinking\))?\s*:\s*"(.*)"\s*$/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => ({ speaker: m[1].trim(), thought: !!m[2], text: m[3] }))
}
const kindOf = (speaker: string) => (/^narrator$/i.test(speaker) ? 'narration' : /^off-?panel$/i.test(speaker) ? 'offscreen' : 'face')

interface Tally {
  panels: number
  presenceTP: number
  presenceFP: number
  presenceFN: number
  presenceTN: number
  lines: number
  bubbles: number
  speakerPanels: number
  countMismatch: number
  paired: number
  kindOk: number
  thoughtOk: number
  named: number
  nameOk: number
}
const KEYS = [
  'panels',
  'presenceTP',
  'presenceFP',
  'presenceFN',
  'presenceTN',
  'lines',
  'bubbles',
  'speakerPanels',
  'countMismatch',
  'paired',
  'kindOk',
  'thoughtOk',
  'named',
  'nameOk',
] as const
const empty = (): Tally => Object.fromEntries(KEYS.map((k) => [k, 0])) as unknown as Tally
const add = (a: Tally, b: Tally) => {
  for (const k of Object.keys(a) as (keyof Tally)[]) a[k] += b[k]
}

const rowOf = db.prepare(
  `SELECT id, character_dialogue d FROM vision_results WHERE panel_id = ? AND model != '${TEXT_ONLY_MODEL}' AND extraction_failed = 0 AND id >= ? AND id < ? ORDER BY id DESC LIMIT 1`,
)
const bubblesOf = db.prepare(
  'SELECT bx1 x1, by1 y1, bx2 x2, by2 y2, speaker, thought, fx1, fy1, fx2, fy2 FROM speaker_labels WHERE panel_id = ?',
)
const facesOf = db.prepare('SELECT x1, y1, x2, y2, name FROM panel_faces WHERE panel_id = ?')
const reviewOf = db.prepare(
  'SELECT text_only t, (SELECT count(*) FROM text_labels l WHERE l.panel_id = r.panel_id) boxes FROM text_reviews r WHERE panel_id = ?',
)

function scorePanel(panelId: number, dialogue: string, t: Tally): void {
  const lines = parseLines(dialogue)
  t.panels++
  const review = reviewOf.get(panelId) as { t: number; boxes: number } | undefined
  if (review && !review.t) {
    if (review.boxes > 0) lines.length > 0 ? t.presenceTP++ : t.presenceFN++
    else lines.length > 0 ? t.presenceFP++ : t.presenceTN++
  }
  const labels = bubblesOf.all(panelId) as (Box & {
    speaker: string
    thought: number
    fx1: number | null
    fy1: number | null
    fx2: number | null
    fy2: number | null
  })[]
  if (labels.length === 0) return
  t.speakerPanels++
  t.lines += lines.length
  t.bubbles += labels.length
  if (lines.length !== labels.length) {
    t.countMismatch++
    return
  }
  const ordered = [...labels].sort((a, b) => (a.y1 + a.y2) / 2 - (b.y1 + b.y2) / 2 || a.x1 - b.x1)
  const faces = facesOf.all(panelId) as (Box & { name: string | null })[]
  ordered.forEach((label, i) => {
    const line = lines[i]
    t.paired++
    if (kindOf(line.speaker) === label.speaker) t.kindOk++
    if (line.thought === !!label.thought) t.thoughtOk++
    if (label.speaker === 'face' && label.fx1 !== null) {
      const box = { x1: label.fx1, y1: label.fy1!, x2: label.fx2!, y2: label.fy2! }
      const face = faces
        .map((f) => ({ f, s: iou(f, box) }))
        .filter((x) => x.s >= 0.3)
        .sort((a, b) => b.s - a.s)[0]?.f
      if (face?.name) {
        t.named++
        if (norm(line.speaker) === norm(face.name)) t.nameOk++
      }
    }
  })
}

const FAR = Number.MAX_SAFE_INTEGER
const runs =
  since === null
    ? [{ name: 'latest', from: 0, to: FAR }]
    : [
        { name: 'before', from: 0, to: since },
        { name: 'after', from: since, to: FAR },
      ]
const totals = runs.map(() => empty())
const drift = { n: 0, chars: 0, edits: 0 }

function report(label: string, t: Tally): string {
  return (
    `${label.padEnd(22)} panels ${String(t.panels).padStart(4)} | text presence P ${pct(t.presenceTP, t.presenceTP + t.presenceFP)} R ${pct(t.presenceTP, t.presenceTP + t.presenceFN)} ` +
    `(FP ${t.presenceFP} FN ${t.presenceFN}) | lines/bubbles ${t.lines}/${t.bubbles}, count mismatch ${t.countMismatch}/${t.speakerPanels} panels | ` +
    `kind ${pct(t.kindOk, t.paired)} thought ${pct(t.thoughtOk, t.paired)} name ${pct(t.nameOk, t.named)} (n=${t.paired}/${t.named})`
  )
}

for (const chapterId of chapterIds) {
  const ch = db.prepare('SELECT series_slug s, chapter_number n FROM chapters WHERE id = ?').get(chapterId) as
    { s: string; n: number } | undefined
  if (!ch) {
    console.warn(`chapter id ${chapterId}: not in this database`)
    continue
  }
  const panels = (
    db
      .prepare(
        `SELECT p.id FROM panels p WHERE p.chapter_id = ? AND (p.id IN (SELECT panel_id FROM speaker_labels) OR p.id IN (SELECT panel_id FROM text_reviews)) ORDER BY p.panel_index`,
      )
      .all(chapterId) as { id: number }[]
  ).map((p) => p.id)
  const chapterTallies = runs.map(() => empty())
  for (const id of panels) {
    const got = runs.map((r) => rowOf.get(id, r.from, r.to) as { id: number; d: string | null } | undefined)
    // A panel counts only when every run has an answer, so before/after are scored on the same panels.
    if (got.some((g) => !g)) continue
    got.forEach((g, i) => scorePanel(id, g!.d ?? '', chapterTallies[i]))
    if (got.length === 2) {
      const a = norm(
        parseLines(got[0]!.d)
          .map((l) => l.text)
          .join(' '),
      )
      const b = norm(
        parseLines(got[1]!.d)
          .map((l) => l.text)
          .join(' '),
      )
      if (a || b) {
        drift.n++
        drift.chars += Math.max(a.length, 1)
        drift.edits += levenshtein(a, b)
      }
    }
  }
  console.log(`\nchapter ${chapterId}  ${ch.s} #${ch.n}  (${panels.length} labelled panels)`)
  chapterTallies.forEach((t, i) => {
    console.log('  ' + report(runs[i].name, t))
    add(totals[i], t)
  })
}

console.log('\nTOTAL')
totals.forEach((t, i) => console.log('  ' + report(runs[i].name, t)))
if (runs.length === 2 && drift.n > 0)
  console.log(
    `  text drift before->after: CER ${((100 * drift.edits) / drift.chars).toFixed(1)}% over ${drift.n} panels (agreement between runs, not accuracy)`,
  )
