#!/usr/bin/env node
// Snapshot one chapter's whole pipeline output as a comparable baseline, so a
// different narration model can be judged against the current one on evidence
// instead of impressions.
//
// It captures the four things that actually differ between providers:
//   cost      — calls / tokens / latency per stage, parsed out of main.log.
//               The log is the only record: usageTracker logs but never
//               persists, so there is no table to read.
//   rhythm    — mean and median words per line, and the count of lines short
//               enough to be a punchline. See eval-narration.mjs for why this
//               is the metric that separates the reference transcript from
//               what the pipeline currently writes.
//   rules     — the constraints a weaker model drops first: intensity staying
//               inside 0..1, skip discipline, cliche filler, and whether the
//               cast names it proposed are names or descriptions.
//   content   — the narration itself, so the two can be read side by side.
//
// Usage:
//   node tools/scripts/baseline.mjs <userData dir> <chapterId> [out.json]
//   node tools/scripts/baseline.mjs --compare before.json after.json
import fs from 'fs'
import path from 'path'
import Database from 'better-sqlite3'

const argv = process.argv.slice(2)

// ── compare mode ────────────────────────────────────────────────────────────
if (argv[0] === '--compare') {
  const [, a, b] = argv
  if (!a || !b) die('Usage: node tools/scripts/baseline.mjs --compare before.json after.json')
  const A = JSON.parse(fs.readFileSync(a, 'utf8'))
  const B = JSON.parse(fs.readFileSync(b, 'utf8'))
  const row = (label, x, y, fmt = (v) => v) => {
    const same = String(x) === String(y)
    console.log(`  ${label.padEnd(30)} ${String(fmt(x)).padStart(12)}  ->  ${String(fmt(y)).padEnd(12)}${same ? '' : ' *'}`)
  }
  console.log(`\n${A.model.narration}   ->   ${B.model.narration}\n`)
  console.log('COST')
  row('narration calls', A.cost.narration.calls, B.cost.narration.calls)
  row('narration input tokens', A.cost.narration.inputTokens, B.cost.narration.inputTokens)
  row('narration output tokens', A.cost.narration.outputTokens, B.cost.narration.outputTokens)
  row('narration failures', A.cost.narration.failures, B.cost.narration.failures)
  row('narration median latency ms', A.cost.narration.medianMs, B.cost.narration.medianMs)
  console.log('RHYTHM  (reference transcript: mean 5.4, most lines under 10)')
  row('mean words/line', A.rhythm.mean, B.rhythm.mean)
  row('median words/line', A.rhythm.median, B.rhythm.median)
  row('lines under 6 words', A.rhythm.under6, B.rhythm.under6)
  row('lines under 10 words', A.rhythm.under10, B.rhythm.under10)
  console.log('RULE FOLLOWING  (lower is better)')
  row('intensity out of 0..1', A.rules.intensityOutOfRange, B.rules.intensityOutOfRange)
  row('skip rate %', A.rules.skipPct, B.rules.skipPct)
  row('skipped despite dialogue', A.rules.suspiciousSkips, B.rules.suspiciousSkips)
  row('cliche filler lines', A.rules.clicheLines, B.rules.clicheLines)
  row('cast: descriptions not names', A.rules.descriptiveCastNames, B.rules.descriptiveCastNames)
  console.log('')
  process.exit(0)
}

// ── snapshot mode ───────────────────────────────────────────────────────────
const [userDataDir, chapterIdArg, outFile] = argv
if (!userDataDir || !chapterIdArg) {
  die('Usage: node tools/scripts/baseline.mjs <userData dir> <chapterId> [out.json]')
}
const chapterId = Number(chapterIdArg)
const db = new Database(path.join(userDataDir, 'app.db'), { readonly: true })

const chapter = db
  .prepare(
    `select c.id, c.chapter_number, c.series_slug, s.narrator_mode, s.narration_person, s.genre, s.default_tone
     from chapters c join series s on s.slug = c.series_slug where c.id = ?`,
  )
  .get(chapterId)
if (!chapter) die(`No chapter with id ${chapterId}`)

// Latest row per panel — a re-run inserts rather than updates.
const latest = (table, cols) =>
  db
    .prepare(
      `select p.panel_index, ${cols}, t.created_at
       from panels p join ${table} t on t.id = (select id from ${table} where panel_id = p.id order by id desc limit 1)
       where p.chapter_id = ? order by p.panel_index`,
    )
    .all(chapterId)

const narration = latest('narration_results', 't.text, t.emotion, t.intensity, t.voice_pause')
const vision = latest('vision_results', 't.character_dialogue, t.scene, t.environment')
const characters = db
  .prepare('select name, description, first_seen_chapter, first_seen_panel from characters where series_slug = ?')
  .all(chapter.series_slug)

if (narration.length === 0) die(`Chapter ${chapterId} has no narration rows yet.`)

// ── cost, from the log, bounded by this run's DB timestamps ─────────────────
// Without the bound every previous run's calls are counted too; main.log holds
// every run the app has ever done.
// Per STAGE, not per chapter: re-running narration alone leaves the old vision
// rows in place, so a chapter-wide window stretches back over every earlier run
// and attributes their calls (and their model name) to this one.
const windowOf = (rows) => {
  const st = rows
    .map((r) => r.created_at)
    .filter(Boolean)
    .sort()
  return st.length ? { lo: st[0], hi: st[st.length - 1] } : null
}
const narrationWindow = windowOf(narration)
const visionWindow = windowOf(vision)

const TZ_MIN = -new Date().getTimezoneOffset() // e.g. +330 for UTC+5:30
const utcToLocal = (utc, padMinutes) =>
  new Date(new Date(utc.replace(' ', 'T') + 'Z').getTime() + (TZ_MIN + padMinutes) * 60000).toISOString().slice(0, 19).replace('T', ' ')
// A stage's calls precede the rows they produce, and one batch can take minutes
// on a slow provider, so pad generously on the low side.
const localWindow = (w) => (w ? { lo: utcToLocal(w.lo, -40), hi: utcToLocal(w.hi, 10) } : null)
const STAGE_WINDOW = {
  narration: localWindow(narrationWindow),
  // Cast enrollment is fired from inside the narration stage.
  castEnroll: localWindow(narrationWindow),
  vision: localWindow(visionWindow),
}

const logPath = path.join(userDataDir, 'logs', 'main.log')
const LINE = /^\[([\d-]+ [\d:.]+)\].*\[llm-usage\] (\S+) model=(\S+) in=(\d+) (?:cached=(\d+) )?out=(\d+) total=(\d+) (\d+)ms (ok|FAILED)/
const usage = []
if (fs.existsSync(logPath)) {
  for (const line of fs.readFileSync(logPath, 'utf8').split('\n')) {
    const m = LINE.exec(line)
    if (!m) continue
    const at = m[1].slice(0, 19)
    // electron-log stamps LOCAL time, SQLite stamps UTC. Both are written on
    // this machine, so the running process's own offset converts between them.
    const w = STAGE_WINDOW[m[2]]
    if (!w || at < w.lo || at > w.hi) continue
    usage.push({
      at,
      label: m[2],
      model: m[3],
      inputTokens: +m[4],
      cachedTokens: +(m[5] ?? 0),
      outputTokens: +m[6],
      ms: +m[8],
      ok: m[9] === 'ok',
    })
  }
}
// Keep only the LAST contiguous burst of calls for a label. The window has to
// be padded generously on the low side (one batch can take minutes on a slow
// provider), which is wide enough to swallow a previous run of the same chapter
// — and re-running is exactly what this tool exists to support. Calls inside one
// run are seconds to a couple of minutes apart; separate runs are far further.
const RUN_GAP_MS = 10 * 60 * 1000
const lastBurst = (rows) => {
  if (rows.length === 0) return rows
  const ts = (r) => new Date(r.at.replace(' ', 'T')).getTime()
  const sorted = [...rows].sort((a, b) => ts(a) - ts(b))
  let start = sorted.length - 1
  while (start > 0 && ts(sorted[start]) - ts(sorted[start - 1]) < RUN_GAP_MS) start--
  return sorted.slice(start)
}

const byLabel = (label) => {
  const rows = lastBurst(usage.filter((u) => u.label === label))
  const lat = rows
    .filter((r) => r.ok)
    .map((r) => r.ms)
    .sort((a, b) => a - b)
  return {
    calls: rows.length,
    failures: rows.filter((r) => !r.ok).length,
    inputTokens: sum(rows.map((r) => r.inputTokens)),
    cachedTokens: sum(rows.map((r) => r.cachedTokens)),
    outputTokens: sum(rows.map((r) => r.outputTokens)),
    medianMs: lat.length ? lat[Math.floor(lat.length / 2)] : 0,
  }
}

// ── rhythm ──────────────────────────────────────────────────────────────────
const narrated = narration.filter((r) => (r.text || '').trim())
const wc = narrated.map((r) => r.text.trim().split(/\s+/).length)
const sorted = [...wc].sort((a, b) => a - b)
const rhythm = {
  narratedLines: narrated.length,
  mean: round1(sum(wc) / (wc.length || 1)),
  median: sorted[Math.floor(sorted.length / 2)] ?? 0,
  under6: wc.filter((w) => w < 6).length,
  under10: wc.filter((w) => w < 10).length,
  longest: Math.max(0, ...wc),
}

// ── rule following ──────────────────────────────────────────────────────────
const CLICHE = /\b(the weight of|a sense of dread|the gravity of|a stark contrast|a stark reminder)\b/i
const empty = narration.filter((r) => !(r.text || '').trim())
// A cast entry is a description, not a name, when the chapter's own narration
// and dialogue never say it — the same test the pipeline itself failed on.
const chapterText = [...narration.map((r) => r.text || ''), ...vision.map((r) => r.character_dialogue || '')]
  .join(' ')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
const rules = {
  intensityOutOfRange: narration.filter((r) => (r.intensity ?? 0) > 1 || (r.intensity ?? 0) < 0).length,
  intensityMin: Math.min(...narration.map((r) => r.intensity ?? 0)),
  intensityMax: Math.max(...narration.map((r) => r.intensity ?? 0)),
  skipPct: Math.round((100 * empty.length) / narration.length),
  suspiciousSkips: empty.filter((r) => (r.character_dialogue || '').trim() || visionDialogue(r.panel_index)).length,
  clicheLines: narrated.filter((r) => CLICHE.test(r.text)).length,
  emotions: countBy(narration.map((r) => r.emotion)),
  castRegistered: characters.length,
  descriptiveCastNames: characters
    .filter(
      (c) =>
        !chapterText.includes(
          c.name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ' ')
            .trim(),
        ),
    )
    .map((c) => c.name).length,
}

const snapshot = {
  capturedAt: new Date().toISOString(),
  chapter: {
    id: chapter.id,
    number: chapter.chapter_number,
    series: chapter.series_slug,
    genre: chapter.genre,
    tone: chapter.default_tone,
    narratorMode: chapter.narrator_mode,
    narrationPerson: chapter.narration_person,
  },
  model: {
    // Last, not first: a model switch mid-window would otherwise report the
    // one that was replaced.
    narration: usage.filter((u) => u.label === 'narration').at(-1)?.model ?? 'unknown',
    vision: usage.filter((u) => u.label === 'vision').at(-1)?.model ?? 'unknown',
  },
  cost: { narration: byLabel('narration'), vision: byLabel('vision'), castEnroll: byLabel('castEnroll') },
  rhythm,
  rules,
  characters,
  narration: narration.map((r) => ({
    panel: r.panel_index,
    text: r.text,
    emotion: r.emotion,
    intensity: r.intensity,
  })),
  visionSpeakers: countBy(
    vision.flatMap((r) =>
      (r.character_dialogue || '')
        .split('\n')
        .map((l) => /^\s*([^:]{1,45}):/.exec(l)?.[1]?.trim())
        .filter(Boolean),
    ),
  ),
}

const out = outFile || `baseline-ch${chapterId}-${snapshot.model.narration.replace(/[^\w.-]/g, '_')}.json`
fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true })
fs.writeFileSync(out, JSON.stringify(snapshot, null, 2))

console.log(`${chapter.series_slug} #${chapter.chapter_number}  mode=${chapter.narrator_mode}`)
console.log(`  narration window: ${STAGE_WINDOW.narration?.lo} .. ${STAGE_WINDOW.narration?.hi} (local)`)
console.log(`  narration model : ${snapshot.model.narration}`)
console.log(`  vision model    : ${snapshot.model.vision}`)
console.log(`  cost  narration : ${fmtCost(snapshot.cost.narration)}`)
console.log(`        vision    : ${fmtCost(snapshot.cost.vision)}`)
console.log(`        castEnroll: ${fmtCost(snapshot.cost.castEnroll)}`)
console.log(`  rhythm          : mean ${rhythm.mean}, median ${rhythm.median}, ${rhythm.under6} under 6w, ${rhythm.under10} under 10w`)
console.log(
  `  rules           : intensity ${rules.intensityMin}..${rules.intensityMax} (${rules.intensityOutOfRange} out of range), skip ${rules.skipPct}%, ${rules.suspiciousSkips} skipped-with-dialogue, ${rules.clicheLines} cliche`,
)
console.log(`  cast            : ${rules.castRegistered} registered, ${rules.descriptiveCastNames} look like descriptions`)
console.log(
  `  emotions        : ${Object.entries(rules.emotions)
    .map(([k, v]) => `${k}:${v}`)
    .join(' ')}`,
)
console.log(`\nwrote ${out}`)

// ── helpers ─────────────────────────────────────────────────────────────────
function visionDialogue(panelIndex) {
  return (vision.find((v) => v.panel_index === panelIndex)?.character_dialogue || '').trim()
}
function fmtCost(c) {
  return `${c.calls} calls, ${c.inputTokens} in / ${c.outputTokens} out (${c.cachedTokens} cached), ${c.failures} failed, median ${c.medianMs}ms`
}
function sum(a) {
  return a.reduce((x, y) => x + y, 0)
}
function round1(n) {
  return Math.round(n * 10) / 10
}
function countBy(list) {
  const m = {}
  for (const v of list) m[v] = (m[v] || 0) + 1
  return Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]))
}
function die(msg) {
  console.error(msg)
  process.exit(1)
}
