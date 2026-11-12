/**
 * Per-1000-word craft metrics of narration texts, as a table (a port of the Aug 28 norm_metrics.py: its five
 * patterns are copied unchanged, then the plan 33 additions). No model call.
 *
 *   pnpm exec tsc -p tools/evals/tsconfig.json
 *   node node_modules/.cache/evals/tools/evals/narration-metrics.js <file> <label> [<file> <label> …] [--names Alan,Evan]
 *   node node_modules/.cache/evals/tools/evals/narration-metrics.js --dump-db <COPY-of-app.db> <slug> <N> <outfile>
 *
 * --dump-db writes chapter N's current English narration (one line per panel, panel order) for the first form.
 * Rates are per 1000 words, since RecapZone's auto-captions have no punctuation (sentence percentages mean nothing).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import * as schema from '../../main/shared/db/schema'
import { setDb } from '../../main/shared/db/connection'
import * as chaptersRepo from '../../main/shared/db/repository/chapters'
import * as narrationResultsRepo from '../../main/shared/db/repository/narrationResults'
import { DEFAULT_LANGUAGE } from '../../main/shared/language'

// The first five are norm_metrics.py's PATS, verbatim.
const PATS: Record<string, RegExp> = {
  'quoted speech': /"[^"]{2,}"|“[^”]{2,}”/gi,
  'reported-speech verbs':
    /\b(said|says|told|asks?|asked|demand(?:s|ed)?|promis(?:es|ed|ing)|remind(?:s|ed|ing)|warn(?:s|ed|ing)|repl(?:ies|ied)|retort(?:s|ed)|admit(?:s|ted)|insist(?:s|ed)|claim(?:s|ed)|explain(?:s|ed)|beg(?:s|ged)|order(?:s|ed)|threaten(?:s|ed)|announce(?:s|d)|declare(?:s|d)|mutter(?:s|ed)|snap(?:s|ped)|call(?:s|ed) (?:him|her|them) )\b/gi,
  'visual inventory':
    /\b(wearing|dressed|suit|coat|dress|glasses|hair|eyes wide|eyes go|mouth|lips|jaw|smirk|frown|posture|robe|armou?r|cloak|uniform|scarf|crimson|golden|silver)\b/gi,
  connectives: /\b(so|but|then|before|until|which|when|because|instead|and then|by then|meanwhile|as if|even though)\b/gi,
  'viewer address': /\b(you|your|we|us|our)\b/gi,
  // plan 33 additions
  'page words': /\b(panel|caption|off-screen|off-panel|the narrator)\b/gi,
  'em dashes': /—/g,
  'our-MC refs': /\bour (mc|hero|guy|girl|boy|protagonist|lead|heroine)\b/gi,
}

const count = (re: RegExp, t: string) => t.match(re)?.length ?? 0
const words = (t: string) => t.split(/\s+/).filter(Boolean).length

/** First two words of every sentence, for openings that start 3+ sentences. */
function repeatedOpenings(t: string): Map<string, number> {
  const by = new Map<string, number>()
  for (const s of t.split(/(?<=[.!?])\s+/)) {
    const w = s
      .toLowerCase()
      .replace(/[^a-z0-9'\s-]/g, ' ')
      .split(/\s+/)
      .filter(Boolean)
    if (w.length < 2) continue
    const key = `${w[0]} ${w[1]}`
    by.set(key, (by.get(key) ?? 0) + 1)
  }
  return new Map([...by].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]))
}

function dumpDb(dbPath: string, slug: string, chapterNumber: number, outFile: string): void {
  if (path.resolve(dbPath).startsWith(path.join(os.homedir(), '.config') + path.sep))
    throw new Error('--dump-db needs a COPY of app.db, not the live file')
  setDb(drizzle(new Database(dbPath, { readonly: true }), { schema }))
  const chapter = chaptersRepo.getChapterByNumber(slug, chapterNumber)
  if (!chapter) throw new Error(`no chapter ${chapterNumber} in series "${slug}"`)
  const lines = narrationResultsRepo
    .listLatestNarrationResultsByChapter(chapter.id, DEFAULT_LANGUAGE)
    .map((r) => r.text.trim())
    .filter(Boolean)
  fs.writeFileSync(outFile, lines.join('\n') + '\n')
  console.log(`${outFile}: ${lines.length} panel lines, ${words(lines.join(' '))} words`)
}

function main(): void {
  const args = process.argv.slice(2)
  if (args[0] === '--dump-db') return dumpDb(args[1], args[2], Number(args[3]), args[4])

  const ni = args.indexOf('--names')
  const names =
    ni >= 0
      ? args
          .splice(ni, 2)[1]
          .split(',')
          .map((n) => n.trim())
          .filter(Boolean)
      : []
  const rows: { label: string; text: string }[] = []
  for (let i = 0; i + 1 < args.length; i += 2) rows.push({ label: args[i + 1], text: fs.readFileSync(args[i], 'utf8') })
  if (rows.length === 0) throw new Error('usage: <file> <label> [<file> <label> …] [--names a,b,c] | --dump-db <db> <slug> <N> <outfile>')

  const metrics = rows.map(({ label, text }) => {
    const n = words(text)
    const per = (c: number) => (1000 * c) / n
    const m: Record<string, number> = {}
    for (const [k, re] of Object.entries(PATS)) m[k] = per(count(re, text))
    const openings = repeatedOpenings(text)
    m['repeated openings'] = per([...openings.values()].reduce((a, b) => a + b, 0))
    if (names.length > 0) {
      const each = names.map((nm) => per(count(new RegExp(`\\b${nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), text)))
      names.forEach((nm, i) => (m[`name: ${nm}`.slice(0, 24)] = each[i]))
      m['name mentions (all)'] = each.reduce((a, b) => a + b, 0)
    }
    return { label, n, m, openings }
  })

  const w = Math.max(...metrics.map((r) => r.label.length)) + 2
  console.log(''.padEnd(24) + metrics.map((r) => r.label.padStart(w)).join(''))
  console.log('words'.padEnd(24) + metrics.map((r) => String(r.n).padStart(w)).join(''))
  for (const k of Object.keys(metrics[0].m)) console.log(k.padEnd(24) + metrics.map((r) => r.m[k].toFixed(1).padStart(w)).join(''))
  for (const r of metrics) {
    const top = [...r.openings]
      .slice(0, 6)
      .map(([k, c]) => `"${k}" x${c}`)
      .join(', ')
    if (top) console.log(`repeated openings, ${r.label}: ${top}`)
  }
}

main()
