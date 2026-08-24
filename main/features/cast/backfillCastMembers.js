// One-off data migration: characters + character_references -> cast_members +
// cast_member_refs. DELETE THIS FILE once the old tables are dropped (step 4).
//
//   node main/features/cast/backfillCastMembers.js [--db <path>]
//
// Drizzle generates DDL, not data moves, so the copy lives here rather than in
// drizzle/ (which must not be hand-edited — see CLAUDE.md). Run it AFTER the app
// has started once so migration 0011 has created the new tables.
//
// Idempotent: re-running copies only what's missing, so a partial run is safe to
// repeat. Copies nothing back — this is one-directional by design; to roll back,
// the old tables are still intact and untouched.
const path = require('path')
const Database = require('better-sqlite3')

// Same dev-machine userData dir the prototype uses (cv-character-id/config.js).
const DEFAULT_DB = path.join('/home/dineshwar/.config/my-nextron-app (development)', 'app.db')

function backfill(dbPath) {
  const db = new Database(dbPath)
  const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((r) => r.name)
  for (const required of ['cast_members', 'cast_member_refs']) {
    if (!tables.includes(required)) {
      throw new Error(`${required} does not exist — start the app once so migration 0011 applies, then re-run.`)
    }
  }

  // Ids are carried across verbatim so cast_member_refs.cast_member_id keeps
  // pointing at the right member without a lookup table, and so anything still
  // holding a character id keeps resolving during the transition.
  const copy = db.transaction(() => {
    const members = db.prepare(`
      INSERT INTO cast_members (id, series_slug, name, description, first_seen_chapter, first_seen_panel, created_at)
      SELECT c.id, c.series_slug, c.name, c.description, c.first_seen_chapter, c.first_seen_panel, c.created_at
      FROM characters c
      WHERE c.id NOT IN (SELECT id FROM cast_members)
    `).run()

    // embedding stays NULL: nothing has been embedded through the app yet, and a
    // vector is only valid alongside the embedding_model that produced it.
    const refs = db.prepare(`
      INSERT INTO cast_member_refs (id, cast_member_id, asset_id, label, chapter_number, created_at)
      SELECT r.id, r.character_id, r.asset_id, r.label, 0, r.created_at
      FROM character_references r
      WHERE r.id NOT IN (SELECT id FROM cast_member_refs)
    `).run()

    return { members: members.changes, refs: refs.changes }
  })

  const copied = copy()

  const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n
  const before = { characters: count('characters'), refs: count('character_references') }
  const after = { members: count('cast_members'), refs: count('cast_member_refs') }

  // Every reference must survive the copy: a lost row is a face image that
  // sweepOrphanedAssets will delete once it stops reading character_references.
  if (after.members !== before.characters || after.refs !== before.refs) {
    throw new Error(`row count mismatch — old ${JSON.stringify(before)} new ${JSON.stringify(after)}; old tables left intact`)
  }

  const orphanRefs = db.prepare(`
    SELECT COUNT(*) AS n FROM cast_member_refs r
    WHERE r.cast_member_id NOT IN (SELECT id FROM cast_members)
  `).get().n
  if (orphanRefs > 0) throw new Error(`${orphanRefs} refs point at a missing cast member`)

  db.close()
  return { copied, before, after }
}

if (require.main === module) {
  const argIdx = process.argv.indexOf('--db')
  const dbPath = argIdx > -1 ? process.argv[argIdx + 1] : DEFAULT_DB
  try {
    const { copied, before, after } = backfill(dbPath)
    console.log(`copied ${copied.members} members, ${copied.refs} refs`)
    console.log(`characters ${before.characters} -> cast_members ${after.members}`)
    console.log(`character_references ${before.refs} -> cast_member_refs ${after.refs}`)
    console.log('old tables left intact — nothing dropped')
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }
}

module.exports = { backfill }
