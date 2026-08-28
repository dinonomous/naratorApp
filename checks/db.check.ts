/**
 * Self-check for the hand-written SQL in the repositories.
 *
 * Runs the REAL queries against a real in-memory SQLite database with the real
 * migrations applied — no electron, no userData file, no fixtures checked in.
 * That is possible because repositories get their handle from
 * `shared/db/connection.ts`, which imports nothing but types; `shared/db/index.ts`
 * (the electron-bound one) is never loaded here.
 *
 * The queries covered are the ones a typechecker cannot vouch for: two
 * correlated MAX(id) subqueries and a case-insensitive join. A wrong join or an
 * off-by-one range still compiles perfectly and silently returns the wrong rows.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import * as schema from '../main/shared/db/schema'
import { setDb } from '../main/shared/db/connection'
import * as castRepo from '../main/shared/db/repository/castMembers'
import * as summaryRepo from '../main/shared/db/repository/chapterSummaries'
import * as stateRepo from '../main/shared/db/repository/storyState'
import * as visionRepo from '../main/shared/db/repository/visionResults'
import * as narrationRepo from '../main/shared/db/repository/narrationResults'
import * as audioRepo from '../main/shared/db/repository/audioResults'

/**
 * Walks up from the compiled location to find `drizzle/`. Resolved rather than
 * hardcoded because the compiled output nests under node_modules/.cache — a
 * fixed `../../../..` silently encodes that depth and breaks the day it changes.
 */
function findMigrationsFolder(): string {
  let dir = __dirname
  for (let i = 0; i < 10; i++) {
    const candidate = path.join(dir, 'drizzle')
    if (fs.existsSync(path.join(candidate, 'meta'))) return candidate
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  throw new Error(`could not locate the drizzle/ migrations folder from ${__dirname}`)
}

const sqlite = new Database(':memory:')
const db = drizzle(sqlite, { schema })
setDb(db)
migrate(db, { migrationsFolder: findMigrationsFolder() })
// Production turns FKs on after migrating (shared/db/index.ts). Without this the
// replace-on-insert ordering below would pass here and fail in the real app.
sqlite.pragma('foreign_keys = ON')

sqlite.exec(`
  INSERT INTO series (slug,title) VALUES ('s','S'),('other','O');
  INSERT INTO chapters (id,series_slug,chapter_number) VALUES (1,'s',1),(2,'s',2),(3,'s',3),(4,'s',4),(9,'other',1);
  INSERT INTO scenes (id,chapter_id,scene_index) VALUES (1,1,1),(2,2,1);
  INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES
    (10,1,1,1),(11,1,1,2),(12,1,1,3),(13,1,1,4),(14,1,1,5),(20,2,2,1),(21,2,2,2);
  -- several versions per panel, inserted out of order; panel 14 gets none
  INSERT INTO vision_results (id,panel_id,scene,is_meaningful) VALUES
    (100,10,'p1-v1',1),(101,11,'p2-v1',1),(102,10,'p1-v2',1),
    (103,12,'p3-only',1),(104,11,'p2-v2',1),(105,11,'p2-v3',1),
    (106,13,'p4-v1',1),(107,20,'ch2-p1',1);
`)

// ── latest vision result per panel, in panel order ─────────────────────────
// Was 1 + N queries (a getLatestVisionResult per panel); now one statement, so
// the correlated MAX(id) has to reproduce "newest row wins" exactly.
const vision = visionRepo.listLatestVisionResultsByChapter(1)
assert.deepEqual(
  vision.map((r) => r.scene),
  ['p1-v2', 'p2-v3', 'p3-only', 'p4-v1'],
  'newest row per panel, ascending by panel_index, panel with no result omitted',
)
assert.deepEqual(vision.map((r) => r.panelIndex), [1, 2, 3, 4])
// Agrees with the single-panel function it has to stay consistent with.
for (const r of vision) {
  assert.equal(r.id, visionRepo.getLatestVisionResult(r.panelId)!.id)
}
assert.equal(visionRepo.listLatestVisionResultsByChapter(2).length, 1, 'other chapters unaffected')
assert.equal(visionRepo.listLatestVisionResultsByChapter(999).length, 0, 'unknown chapter -> empty')

// ── cast members detected on a batch's panels ──────────────────────────────
sqlite.exec(`
  INSERT INTO cast_members (id,series_slug,name) VALUES
    (1,'s','Rose'),(2,'s','Kaito'),(3,'s','Unseen'),(4,'other','Rose');
  INSERT INTO panel_faces (id,panel_id,x1,y1,x2,y2,name) VALUES
    (1,10,0,0,1,1,'rose'),(2,10,0,0,1,1,'ROSE'),(3,11,0,0,1,1,'Kaito'),
    (4,12,0,0,1,1,NULL),(5,20,0,0,1,1,'Unseen');
`)
const named = (rows: { name: string }[]) => rows.map((r) => r.name).sort()
assert.deepEqual(
  named(castRepo.listCastMembersOnPanels('s', [10, 11, 12])),
  ['Kaito', 'Rose'],
  'case-insensitive match, deduped across two faces, NULL face name ignored',
)
assert.deepEqual(named(castRepo.listCastMembersOnPanels('s', [20])), ['Unseen'])
assert.deepEqual(named(castRepo.listCastMembersOnPanels('other', [10])), ['Rose'], 'series-scoped')
assert.deepEqual(castRepo.listCastMembersOnPanels('s', []), [], 'no panels -> no query, no rows')
assert.deepEqual(castRepo.listCastMembersOnPanels('s', [13]), [], 'panel with no faces')

// ── chapter summaries ──────────────────────────────────────────────────────
sqlite.exec(`
  INSERT INTO chapter_summaries (id,chapter_id,type,text) VALUES
    (1,1,'story','ch1-old'),(2,1,'story','ch1-new'),
    (3,2,'story','ch2'),(4,2,'other','ch2-wrongtype'),
    (5,3,'story','ch3-old'),(6,3,'story','ch3-new'),(7,9,'story','otherseries');
`)
assert.deepEqual(
  summaryRepo.listLatestBySeries('s', 'story', 1, 3),
  [
    { chapterNumber: 1, text: 'ch1-new' },
    { chapterNumber: 2, text: 'ch2' },
    { chapterNumber: 3, text: 'ch3-new' },
  ],
  'newest per chapter, ascending, type-filtered, series-scoped',
)
assert.deepEqual(summaryRepo.listLatestBySeries('s', 'story', 2, 2), [{ chapterNumber: 2, text: 'ch2' }])
assert.deepEqual(summaryRepo.listLatestBySeries('s', 'story', 8, 9), [], 'range outside the series')

// Addressed by chapter NUMBER — replaced a getChapterByNumber + getLatest pair,
// so it must agree with the per-chapter-id function.
assert.equal(summaryRepo.getLatestByChapterNumber('s', 1, 'story'), 'ch1-new')
assert.equal(summaryRepo.getLatestByChapterNumber('s', 1, 'story'), summaryRepo.getLatestChapterSummary(1, 'story')!.text)
assert.equal(summaryRepo.getLatestByChapterNumber('s', 4, 'story'), '', 'chapter exists, no summary')
assert.equal(summaryRepo.getLatestByChapterNumber('s', 99, 'story'), '', 'no such chapter')
assert.equal(summaryRepo.getLatestByChapterNumber('other', 1, 'story'), 'otherseries', 'series-scoped')

// ── story state read-modify-write ──────────────────────────────────────────
// Every mutation rewrites the whole JSON blob, so composing must not clobber.
stateRepo.updateStoryState('s', (x) => ({ ...x, totalSummary: 'A', openHooks: ['h1'] }))
stateRepo.updateStoryState('s', (x) => ({ ...x, openHooks: [...x.openHooks, 'h2'] }))
const state = stateRepo.getStoryState('s')
assert.deepEqual(state.openHooks, ['h1', 'h2'], 'sequential updates compose')
assert.equal(state.totalSummary, 'A', 'an unrelated field survives a later update')
assert.equal(state.foldedThroughChapter, 0, 'fields added later backfill from DEFAULT_STATE')
assert.deepEqual(stateRepo.getStoryState('never-seen').openHooks, [], 'unknown series -> defaults')

// ── stage results REPLACE, they never accumulate versions ──────────────────
// Re-running a stage on a chapter used to append a row per run and only the
// newest was ever read, so the rest were unreadable dead weight. These pin the
// replace, and the delete ORDER that makes it possible.
{
  const panelId = visionRepo.listLatestVisionResultsByChapter(1)[0]?.panelId
  assert.ok(panelId, 'fixture must have a panel with a vision result')

  const countIn = (table: string, col: string, id: number) =>
    (sqlite.prepare(`SELECT COUNT(*) c FROM ${table} WHERE ${col} = ?`).get(id) as { c: number }).c

  // vision: a second run leaves one row, and it is the new one.
  visionRepo.insertVisionResult({ panelId, scene: 'rerun-1' })
  visionRepo.insertVisionResult({ panelId, scene: 'rerun-2' })
  assert.equal(countIn('vision_results', 'panel_id', panelId), 1, 'vision must replace, not append')
  assert.equal(visionRepo.getLatestVisionResult(panelId)!.scene, 'rerun-2')

  // narration + audio: audio FKs into narration with no cascade, so replacing
  // narration while a wav row points at it is the case that would throw.
  const n1 = narrationRepo.insertNarrationResult({ panelId, text: 'first' })
  audioRepo.insertAudioResult({ panelId, narrationResultId: n1.id, durationSeconds: 1 })
  assert.equal(countIn('audio_results', 'panel_id', panelId), 1)

  const n2 = narrationRepo.insertNarrationResult({ panelId, text: 'second' })
  assert.equal(countIn('narration_results', 'panel_id', panelId), 1, 'narration must replace')
  assert.equal(narrationRepo.getLatestNarrationResult(panelId)!.text, 'second')
  assert.equal(
    countIn('audio_results', 'panel_id', panelId),
    0,
    'audio synthesized from the replaced text must go with it, or the FK blocks the delete',
  )

  // audio replaces per panel too.
  audioRepo.insertAudioResult({ panelId, narrationResultId: n2.id, durationSeconds: 1 })
  audioRepo.insertAudioResult({ panelId, narrationResultId: n2.id, durationSeconds: 2 })
  assert.equal(countIn('audio_results', 'panel_id', panelId), 1, 'audio must replace')
  assert.equal(audioRepo.getLatestAudioResult(panelId)!.durationSeconds, 2)

  // summaries are keyed by (chapter, type) — a rerun replaces its own type only.
  summaryRepo.insertChapterSummary({ chapterId: 1, type: 'story', text: 'story-v2' })
  summaryRepo.insertChapterSummary({ chapterId: 1, type: 'narration', text: 'narr-v1' })
  summaryRepo.insertChapterSummary({ chapterId: 1, type: 'narration', text: 'narr-v2' })
  const summaries = sqlite
    .prepare('SELECT type, text FROM chapter_summaries WHERE chapter_id = 1 ORDER BY type')
    .all() as { type: string; text: string }[]
  assert.deepEqual(summaries, [
    { type: 'narration', text: 'narr-v2' },
    { type: 'story', text: 'story-v2' },
  ], 'each type keeps exactly one row and does not evict the other')
}

// A re-run must not leave the previous run's lines on panels it skipped.
{
  const pid = visionRepo.listLatestVisionResultsByChapter(1)[0].panelId
  narrationRepo.replaceChapterNarration(1, [{ panelId: pid, text: 'run one' }])
  const n = narrationRepo.getLatestNarrationResult(pid)!
  audioRepo.insertAudioResult({ panelId: pid, narrationResultId: n.id, durationSeconds: 1 })

  // Run two narrates NOTHING for that panel — its old line must not survive.
  narrationRepo.replaceChapterNarration(1, [])
  assert.equal(
    narrationRepo.listLatestNarrationResultsByChapter(1).length,
    0,
    'a skipped panel must lose its previous line, not silently keep it',
  )
}

console.log('db.check.ts: all assertions passed')
