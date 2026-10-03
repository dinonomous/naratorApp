#!/usr/bin/env node
// Heuristic narration quality checks — zero LLM cost, runs directly against
// the DB. Operationalizes two concrete defects found by manual review
// (chapter 7 vs chapter 8 of the-mafia-nanny-legacy, 2026-08-08):
//
//   1. "Suspicious skip" — a panel with real character_dialogue captured by
//      vision, but empty narration. A handful of these are legitimate
//      (ambiguous/duplicate beats); a high rate means the model is treating
//      the PANEL SKIP rule as a default instead of an exception.
//   2. "Rhythm collapse" — comedy is timing, and timing here is sentence
//      length. Measured on return-of-the-mad-demon ch.1 (riot mode): mean
//      14.7 words/line, and ZERO lines under six words across 96 narrated
//      panels. The reference transcript the mode was designed from averages
//      5.4 words with most lines under ten — "Wrong." is its biggest laugh.
//      The cause is structural: one panel -> one narration string makes the
//      model normalize to one tidy medium sentence per panel, because a
//      fragment feels incomplete when each panel is optimized in isolation.
//      A chapter with no short lines has no punchlines, whatever the words say.
//   3. "Shallow high-intensity" — a narrated (non-skip) panel with
//      intensity >= 0.6 whose narration mostly just echoes what it was
//      given, rather than interpreting it. Two sub-cases, checked against
//      whichever source the panel actually had:
//        - dialogue panels: overlap against character_dialogue. A short
//          line with real interpretive framing ("She does not have time for
//          polite conversation." for dialogue "Which. One.") is NOT
//          shallow — economy is craft. A line that just parrots the
//          dialogue back ("The Gare Express. The train station." for
//          dialogue "The Gare Express.") is.
//        - silent/visual panels (no dialogue): overlap against
//          scene+environment instead — this is the check that catches the
//          panel-75 case (a purely visual beat: blood, a heartbeat sound
//          effect, a menacing figure — narrated as "his shirt disheveled
//          and stained," which is just the vision `scene` field restated).
//      Word-count alone was tried first and produced false positives on
//      punchy-but-good short dialogue lines — dropped after manual review
//      disagreed with it on 3/4 flagged panels.
//
// Usage: node tools/scripts/eval-narration.mjs <userData storage dir> <chapterId>
import path from 'path'
import Database from 'better-sqlite3'

const [, , storageDir, chapterIdArg] = process.argv
if (!storageDir || !chapterIdArg) {
  console.error('Usage: node tools/scripts/eval-narration.mjs <userData dir> <chapterId>')
  process.exit(1)
}
const chapterId = Number(chapterIdArg)
const db = new Database(path.join(storageDir, 'app.db'), { readonly: true })

const rows = db
  .prepare(
    `select p.panel_index, nr.text as narration, nr.intensity,
            vr.scene, vr.environment, vr.character_dialogue
     from panels p
     join narration_results nr on nr.id = (select id from narration_results where panel_id = p.id order by id desc limit 1)
     left join vision_results vr on vr.id = (select id from vision_results where panel_id = p.id order by id desc limit 1)
     where p.chapter_id = ?
     order by p.panel_index`,
  )
  .all(chapterId)

// Strips punctuation (quotes, colons, periods...) before splitting — raw
// character_dialogue is stored as `speaker: "line text."`, so without this
// "express." and "express.\"" never match and overlap is undercounted.
const words = (s) =>
  (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
const overlap = (a, b) => {
  const setB = new Set(words(b))
  const wa = words(a)
  if (wa.length === 0) return 0
  return wa.filter((w) => setB.has(w)).length / wa.length
}

const total = rows.length
const empty = rows.filter((r) => !r.narration?.trim())
const suspiciousSkips = empty.filter((r) => r.character_dialogue?.trim())

const narrated = rows.filter((r) => r.narration?.trim())
const highIntensity = narrated.filter((r) => (r.intensity ?? 0) >= 0.6)
const shallowHighIntensity = highIntensity.filter((r) => {
  if (r.character_dialogue?.trim()) return overlap(r.narration, r.character_dialogue) > 0.6
  const factsText = `${r.scene || ''} ${r.environment || ''}`
  return overlap(r.narration, factsText) > 0.5
})

// --- rhythm ---
const wc = narrated.map((r) => r.narration.trim().split(/\s+/).length)
const mean = wc.reduce((a, b) => a + b, 0) / (wc.length || 1)
const sorted = [...wc].sort((a, b) => a - b)
const median = sorted[Math.floor(sorted.length / 2)] ?? 0
const under6 = wc.filter((w) => w < 6).length
const under10 = wc.filter((w) => w < 10).length
const bucket = (w) => (w <= 5 ? '1-5' : w <= 10 ? '6-10' : w <= 15 ? '11-15' : w <= 20 ? '16-20' : w <= 25 ? '21-25' : '26+')
const hist = new Map(['1-5', '6-10', '11-15', '16-20', '21-25', '26+'].map((k) => [k, 0]))
for (const w of wc) hist.set(bucket(w), hist.get(bucket(w)) + 1)

console.log(`chapter ${chapterId}: ${total} panels`)
console.log(`  rhythm: mean ${mean.toFixed(1)} words/line, median ${median}`)
for (const [k, v] of hist) console.log(`    ${k.padStart(5)} words: ${'#'.repeat(v)} ${v}`)
console.log(
  `  short lines: ${under6}/${narrated.length} under 6 words, ${under10}/${narrated.length} under 10` +
    (under6 === 0 ? '  <-- NO PUNCHLINES: not one line short enough to land' : ''),
)
console.log(`  skip rate: ${empty.length}/${total} (${((100 * empty.length) / total).toFixed(0)}%)`)
console.log(
  `  suspicious skips (had dialogue, got no narration): ${suspiciousSkips.length} -> panels [${suspiciousSkips.map((r) => r.panel_index).join(', ')}]`,
)
console.log(`  high-intensity (>=0.6) panels: ${highIntensity.length}`)
console.log(
  `  shallow high-intensity (mostly echoes the dialogue): ${shallowHighIntensity.length}/${highIntensity.length} -> panels [${shallowHighIntensity.map((r) => r.panel_index).join(', ')}]`,
)
