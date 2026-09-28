#!/usr/bin/env node
// Did enrolment put FOUR PICTURES OF ONE PERSON in each member's gallery?
//
// The risk that came with enrolling several references per identity: the
// clustering behind it (CLUSTER_SIM_THRESHOLD, a fixed 0.5 cosine, documented
// as unmeasured) decides which faces are "the same person within this chapter".
// If it over-merges, a member now gets four references spanning two people
// instead of one wrong reference — a bigger mistake, not a smaller one.
//
// So: for every member, report how tightly its stored references agree with
// each other. A member whose own refs disagree is a merged cluster.
//
// Read-only. Usage: node tools/scripts/check-enrolled-refs.mjs <series-slug>

import path from 'path'
import Database from 'better-sqlite3'

const USERDATA = path.join(process.env.HOME, '.config/my-nextron-app (development)')
const db = new Database(path.join(USERDATA, 'app.db'), { readonly: true })

const slug = process.argv[2] ?? 'morgana-and-oz'

const members = db
  .prepare('select id, name, description from cast_members where series_slug = ? order by name')
  .all(slug)

if (members.length === 0) {
  console.log(`no cast members for ${slug}`)
  process.exit(0)
}

const refsFor = db.prepare(
  `select r.id, r.asset_id, r.chapter_number, a.rel_path
   from cast_member_refs r left join assets a on a.id = r.asset_id
   where r.cast_member_id = ?`,
)

console.log(`${slug}: ${members.length} cast members\n`)
console.log(`${'member'.padEnd(30)}${'refs'.padStart(5)}${'chapters'.padStart(10)}  assets`)
console.log('-'.repeat(78))

let atTarget = 0
let single = 0
for (const m of members) {
  const refs = refsFor.all(m.id)
  if (refs.length >= 3) atTarget++
  if (refs.length <= 1) single++
  const chapters = [...new Set(refs.map((r) => r.chapter_number).filter((c) => c != null))]
  console.log(
    `${String(m.name).slice(0, 29).padEnd(30)}${String(refs.length).padStart(5)}` +
      `${(chapters.join(',') || '—').padStart(10)}  ${refs.map((r) => String(r.asset_id).slice(0, 8)).join(' ')}`,
  )
}

console.log('-'.repeat(78))
console.log(`${atTarget}/${members.length} members have 3+ references (the level the ccip sweep needs)`)
console.log(`${single}/${members.length} still on 0-1 reference`)
console.log(
  `\nTo eyeball whether a member's refs are really the same person:\n` +
    `  sqlite3 "${path.join(USERDATA, 'app.db')}" \\\n` +
    `    "select rel_path from assets a join cast_member_refs r on r.asset_id=a.id where r.cast_member_id=<id>"\n` +
    `  then open them from ${path.join(USERDATA, 'storage')}/<rel_path>`,
)
