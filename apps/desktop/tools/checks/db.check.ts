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
import { readMigrationFiles } from 'drizzle-orm/migrator'
import * as schema from '../../main/shared/db/schema'
import { setDb } from '../../main/shared/db/connection'
import { adoptSquashedBaseline, carryFullRecaps, PRE_SQUASH_HEAD } from '../../main/shared/db/baseline'
import * as castRepo from '../../main/shared/db/repository/castMembers'
import * as summaryRepo from '../../main/shared/db/repository/chapterSummaries'
import * as notesRepo from '../../main/shared/db/repository/characterNotes'
import * as visionRepo from '../../main/shared/db/repository/visionResults'
import * as narrationRepo from '../../main/shared/db/repository/narrationResults'
import * as audioRepo from '../../main/shared/db/repository/audioResults'
import * as seriesRepo from '../../main/shared/db/repository/series'
import * as chaptersRepo from '../../main/shared/db/repository/chapters'
import * as panelsRepo from '../../main/shared/db/repository/panels'
import * as scenesRepo from '../../main/shared/db/repository/scenes'
import * as facesRepo from '../../main/shared/db/repository/panelFaces'
import { faceDataVersion } from '../../main/shared/db/repository/faceData'
import * as rangesRepo from '../../main/shared/db/repository/chapterRanges'
import * as shortsRepo from '../../main/shared/db/repository/shorts'
import { parseShortScript } from '../../main/features/shorts/script'
import * as jobsRepo from '../../main/shared/db/repository/jobs'
import * as audioLayersRepo from '../../main/shared/db/repository/audioLayers'
import * as musicRepo from '../../main/shared/db/repository/musicTracks'
import * as musicAnalysisRepo from '../../main/shared/db/repository/musicAnalysis'
import * as bubblesRepo from '../../main/shared/db/repository/panelBubbles'
import * as textLabelsRepo from '../../main/shared/db/repository/textLabels'
import * as panelRotationsRepo from '../../main/shared/db/repository/panelRotations'
import * as faceGroupsRepo from '../../main/shared/db/repository/faceGroups'
import { listAssetUsage } from '../../main/shared/db/repository/assetUsage'
import * as appSettingsRepo from '../../main/shared/db/repository/appSettings'
import * as llmCallsRepo from '../../main/shared/db/repository/llmCalls'
import * as outboxRepo from '../../main/shared/db/repository/analyticsOutbox'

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
// Was 1 + N queries (one per panel); now one statement, so
// the correlated MAX(id) has to reproduce "newest row wins" exactly.
const vision = visionRepo.listLatestVisionResultsByChapter(1)
assert.deepEqual(
  vision.map((r) => r.scene),
  ['p1-v2', 'p2-v3', 'p3-only', 'p4-v1'],
  'newest row per panel, ascending by panel_index, panel with no result omitted',
)
assert.deepEqual(
  vision.map((r) => r.panelIndex),
  [1, 2, 3, 4],
)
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

// ── identity resolution by name OR alias ───────────────────────────────────
// The duplicate-character bug: a model returning a nickname ("Michael" for a
// member enrolled as "Mickey") missed `getCastMemberByName` and the caller then
// created a SECOND member for a face already in the gallery. Only a name string
// was ever consulted, never the face. `Niccolo (Nico)` / `Valentine (Val)` in
// the live registry are that bug, worked around by hand.
assert.equal(castRepo.getCastMemberByName('s', 'Michael'), undefined, 'precondition: no such canonical name')
assert.ok(castRepo.addAlias(1, 'Michael'), 'first alias is recorded')
assert.equal(castRepo.addAlias(1, 'Michael'), false, 'duplicate alias is a no-op')
assert.equal(castRepo.addAlias(1, 'rose'), false, 'canonical name is not re-added as an alias')
assert.equal(castRepo.addAlias(1, '   '), false, 'blank alias rejected')

assert.equal(castRepo.findByNameOrAlias('s', 'Michael')?.id, 1, 'alias resolves to the identity')
assert.equal(castRepo.findByNameOrAlias('s', 'MICHAEL')?.id, 1, 'alias match is case-insensitive')
assert.equal(castRepo.findByNameOrAlias('s', 'Rose')?.id, 1, 'canonical name still resolves')
assert.equal(castRepo.findByNameOrAlias('s', 'Nobody'), undefined, 'unknown name resolves to nothing')
// Series scoping must survive the alias path, or one series' nickname could
// silently claim another series' character.
assert.equal(castRepo.findByNameOrAlias('other', 'Michael'), undefined, 'aliases are series-scoped')
assert.deepEqual(castRepo.aliasesOf(castRepo.getCastMember(1)!), ['Michael'])

// A malformed column must degrade to "no aliases", never throw: identity
// lookup runs on every enrolment and one bad row cannot break the registry.
sqlite.exec(`UPDATE cast_members SET aliases='not json' WHERE id=2`)
assert.deepEqual(castRepo.aliasesOf(castRepo.getCastMember(2)!), [], 'malformed aliases parse as empty')
assert.equal(castRepo.findByNameOrAlias('s', 'Kaito')?.id, 2, 'canonical lookup survives a bad alias blob')
sqlite.exec(`UPDATE cast_members SET aliases='{"a":1}' WHERE id=2`)
assert.deepEqual(castRepo.aliasesOf(castRepo.getCastMember(2)!), [], 'non-array JSON parses as empty')
sqlite.exec(`UPDATE cast_members SET aliases='["ok",5,null]' WHERE id=2`)
assert.deepEqual(castRepo.aliasesOf(castRepo.getCastMember(2)!), ['ok'], 'non-string entries dropped')

// ── series delete cascade ──────────────────────────────────────────────────
// Deleting a series has to empty sixteen tables in an order no FK is violated
// in, and this database has `foreign_keys = ON` (line above), so a missed table
// fails here exactly as it did in the app: "FOREIGN KEY constraint failed".
//
// Written for a `series.remove` that reset a series-wide row (the old story_state blob) instead of deleting it.
// That table is gone (plan 31); a member's character notes now go with the member, by cascade.
{
  const seriesSlug = 'cascade-test'
  sqlite.exec(`
    INSERT INTO assets (id,kind,mime,size,rel_path) VALUES
      ('a-thumb','image','image/png',1,'a'),('a-raw','image','image/png',1,'b'),
      ('a-vid','video','video/mp4',1,'c'),('a-face','image','image/jpeg',1,'d'),
      ('a-range','video','video/mp4',1,'e');
    INSERT INTO series (slug,title,thumbnail_asset_id) VALUES ('${seriesSlug}','X','a-thumb');
    INSERT INTO chapters (id,series_slug,chapter_number,raw_image_asset_id,video_asset_id)
      VALUES (900,'${seriesSlug}',1,'a-raw','a-vid');
    INSERT INTO scenes (id,chapter_id,scene_index) VALUES (900,900,0);
    INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES (900,900,900,0);
    INSERT INTO vision_results (id,panel_id,scene) VALUES (900,900,'s');
    INSERT INTO narration_results (id,panel_id,text) VALUES (900,900,'n');
    INSERT INTO audio_results (id,panel_id,narration_result_id,duration_seconds)
      VALUES (900,900,900,1.0);
    INSERT INTO panel_faces (id,panel_id,x1,y1,x2,y2,name) VALUES (900,900,0,0,1,1,'Ghost');
    INSERT INTO chapter_summaries (id,chapter_id,type,text) VALUES (900,900,'detailed','t');
    INSERT INTO cast_members (id,series_slug,name) VALUES (900,'${seriesSlug}','Ghost');
    INSERT INTO cast_member_refs (id,cast_member_id,asset_id,label,chapter_number)
      VALUES (900,900,'a-face','face',1);
    INSERT INTO chapter_ranges (id,series_slug,label,chapter_ids_json,video_asset_id)
      VALUES (900,'${seriesSlug}','R','[900]','a-range');
    INSERT INTO character_notes (id,cast_member_id,chapter_number,note) VALUES (900,900,1,'haunts the hall');
    INSERT INTO jobs (id,type,entity_type,entity_id,status) VALUES
      (900,'vision','chapter','900','done'),
      (901,'panel_narration_refresh','panel','900','done'),
      (902,'thumbnail','series','${seriesSlug}','done');
  `)

  // The same order series.remove uses, minus the fs-only asset deletion.
  for (const panel of panelsRepo.listPanelsByChapter(900)) {
    visionRepo.deleteByPanel(panel.id)
    facesRepo.deleteByPanel(panel.id)
    audioRepo.deleteByPanel(panel.id)
    narrationRepo.deleteByPanel(panel.id)
    jobsRepo.deleteByEntity('panel', String(panel.id))
    panelsRepo.deletePanel(panel.id)
  }
  scenesRepo.deleteByChapter(900)
  summaryRepo.deleteByChapter(900)
  jobsRepo.deleteByEntity('chapter', '900')
  chaptersRepo.deleteChapter(900)
  rangesRepo.deleteChapterRange(900)
  castRepo.deleteRefsByCastMember(900)
  castRepo.deleteCastMember(900)
  jobsRepo.deleteByEntity('series', seriesSlug)

  // The row this whole block exists for. Throws on a missed table.
  assert.doesNotThrow(() => seriesRepo.deleteSeries(seriesSlug), 'deleting the series must not violate a foreign key')

  const left = (t: string) => (sqlite.prepare(`SELECT count(*) n FROM ${t} WHERE rowid >= 900`).get() as { n: number }).n
  for (const t of [
    'chapters',
    'scenes',
    'panels',
    'vision_results',
    'narration_results',
    'audio_results',
    'panel_faces',
    'chapter_summaries',
    'cast_members',
    'cast_member_refs',
    'character_notes',
    'chapter_ranges',
    'jobs',
  ])
    assert.equal(left(t), 0, `${t} still has rows after the series was deleted`)

  assert.equal(seriesRepo.getSeries(seriesSlug), undefined)
}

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

// A range's member chapters come back in one statement; order is the caller's job.
assert.deepEqual(
  chaptersRepo
    .listChaptersByIds([4, 1, 9, 404])
    .map((c) => c.id)
    .sort(),
  [1, 4, 9],
  'unknown ids are simply absent',
)
assert.deepEqual(chaptersRepo.listChaptersByIds([]), [])
assert.deepEqual(summaryRepo.listLatestBySeries('s', 'story', 8, 9), [], 'range outside the series')

// ── character notes, as of a chapter (plan 31) ────────────────────────────
// What the narrator knows about someone going into chapter N is the latest note from a chapter BEFORE N, so a
// chapter narrated again never reads what later chapters wrote about them.
{
  sqlite.exec(`
    INSERT INTO series (slug,title) VALUES ('notes','N');
    INSERT INTO chapters (id,series_slug,chapter_number) VALUES (1950,'notes',1),(1951,'notes',4),(1952,'notes',9);
    INSERT INTO scenes (id,chapter_id,scene_index) VALUES (1950,1950,0),(1951,1951,0),(1952,1952,0);
    INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES (1950,1950,1950,0),(1951,1951,1951,0),(1952,1952,1952,0);
    INSERT INTO panel_faces (id,panel_id,x1,y1,x2,y2,name) VALUES (1950,1950,0,0,1,1,'Myaon'),(1951,1951,0,0,1,1,'myaon');
    INSERT INTO cast_members (id,series_slug,name) VALUES (1950,'notes','Myaon'),(1951,'notes','Mya');
  `)
  notesRepo.setNote(1950, 1, 'archer; dislikes Alan')
  notesRepo.setNote(1950, 4, 'archer; fell for Alan after he froze her')
  assert.equal(notesRepo.notesAsOf([1950], 4).get(1950)?.note, 'archer; dislikes Alan', 'chapter 4 reads only what came before it')
  assert.equal(notesRepo.notesAsOf([1950], 9).get(1950)?.note, 'archer; fell for Alan after he froze her')
  assert.equal(notesRepo.notesAsOf([1950], 1).has(1950), false, 'nothing before the first note')

  notesRepo.setNote(1950, 4, 'archer; flirts with Alan, who keeps refusing')
  assert.equal(
    (sqlite.prepare('SELECT count(*) n FROM character_notes WHERE cast_member_id = 1950 AND chapter_number = 4').get() as { n: number }).n,
    1,
    'a re-run of a chapter replaces its own note',
  )

  notesRepo.setNote(1951, 2, 'goes by Mya')
  notesRepo.moveNotes(1951, 1950)
  assert.equal(notesRepo.notesAsOf([1950], 3).get(1950)?.note, 'goes by Mya', "a merge keeps the loser's notes, in chapter order")

  const seen = notesRepo.lastSeenBefore('notes', ['Myaon', 'Nobody'], 9)
  assert.equal(seen.get('myaon'), 4, 'last named face before chapter 9, matched case-insensitively')
  assert.equal(seen.has('nobody'), false)
  assert.equal(notesRepo.lastSeenBefore('notes', ['Myaon'], 4).get('myaon'), 1, 'chapter 4 itself does not count')
}

// ── side stories (plan 37 K1) ──────────────────────────────────────────────
// A filler is out of story memory, in both directions.
{
  sqlite.exec(`
    INSERT INTO series (slug,title) VALUES ('kinds','K');
    INSERT INTO chapters (id,series_slug,chapter_number,kind,raw_image_revision) VALUES
      (1960,'kinds',1,'main','r'),(1961,'kinds',2,'filler','r'),(1962,'kinds',3,'main','r'),(1963,'kinds',4,'main','r'),(1964,'kinds',5,'main',NULL);
    INSERT INTO chapter_summaries (id,chapter_id,type,text) VALUES (1960,1960,'line','main one'),(1961,1961,'line','side two'),(1962,1962,'line','main three');
    INSERT INTO scenes (id,chapter_id,scene_index) VALUES (1960,1960,0),(1961,1961,0),(1962,1962,0);
    INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES (1960,1960,1960,0),(1961,1961,1961,0),(1962,1962,1962,0);
    INSERT INTO cast_members (id,series_slug,name) VALUES (1960,'kinds','Kai');
  `)
  assert.deepEqual(
    summaryRepo.listLatestBySeries('kinds', 'line', 0, 9, true).map((r) => r.text),
    ['main one', 'main three'],
    'memory reads skip the side story',
  )
  assert.equal(summaryRepo.listLatestBySeries('kinds', 'line', 0, 9).length, 3, 'a plain read still sees every chapter')
  notesRepo.setNote(1960, 1, 'a thief')
  notesRepo.setNote(1960, 2, 'a cook, in the side story')
  assert.equal(notesRepo.notesAsOf([1960], 4).get(1960)?.note, 'a cook, in the side story', 'without the skip list the side note leaks')
  assert.equal(
    notesRepo.notesAsOf([1960], 4, chaptersRepo.fillerNumbers('kinds')).get(1960)?.note,
    'a thief',
    'a side story note is not read',
  )
  assert.deepEqual(chaptersRepo.fillerNumbers('kinds'), [2])
}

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
  assert.equal(visionRepo.listLatestVisionResultsByChapter(1).find((r) => r.panelId === panelId)!.scene, 'rerun-2')

  // narration + audio: audio FKs into narration with no cascade, so replacing
  // narration while a wav row points at it is the case that would throw.
  const n1 = narrationRepo.insertNarrationResult({ panelId, text: 'first' })
  audioRepo.insertAudioResult({ panelId, narrationResultId: n1.id, durationSeconds: 1 })
  assert.equal(countIn('audio_results', 'panel_id', panelId), 1)

  const n2 = narrationRepo.insertNarrationResult({ panelId, text: 'second' })
  assert.equal(countIn('narration_results', 'panel_id', panelId), 1, 'narration must replace')
  assert.equal(narrationRepo.getLatestNarrationResult(panelId, 'en')!.text, 'second')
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
  const summaries = sqlite.prepare('SELECT type, text FROM chapter_summaries WHERE chapter_id = 1 ORDER BY type').all() as {
    type: string
    text: string
  }[]
  assert.deepEqual(
    summaries,
    [
      { type: 'narration', text: 'narr-v2' },
      { type: 'story', text: 'story-v2' },
    ],
    'each type keeps exactly one row and does not evict the other',
  )
}

// A re-run must not leave the previous run's lines on panels it skipped.
{
  const pid = visionRepo.listLatestVisionResultsByChapter(1)[0].panelId
  narrationRepo.replaceChapterNarration(1, 'en', [{ panelId: pid, text: 'run one' }])
  const n = narrationRepo.getLatestNarrationResult(pid, 'en')!
  audioRepo.insertAudioResult({ panelId: pid, narrationResultId: n.id, durationSeconds: 1 })

  // Run two narrates NOTHING for that panel — its old line must not survive.
  narrationRepo.replaceChapterNarration(1, 'en', [])
  assert.equal(
    narrationRepo.listLatestNarrationResultsByChapter(1, 'en').length,
    0,
    'a skipped panel must lose its previous line, not silently keep it',
  )
}

// Two languages on one panel are separate lines: each read, replace and "latest" is per language.
{
  const pid = visionRepo.listLatestVisionResultsByChapter(1)[0].panelId
  const latest = (lang: string) => narrationRepo.getLatestNarrationResult(pid, lang)?.text
  narrationRepo.replaceChapterNarration(1, 'en', [{ panelId: pid, text: 'english one' }])
  const en1 = narrationRepo.getLatestNarrationResult(pid, 'en')!
  assert.equal(en1.language, 'en', 'a writer that is given a language stamps it')
  assert.equal(en1.sourceNarrationId, null)
  narrationRepo.insertNarrationResult({ panelId: pid, text: 'zz one', language: 'zz', sourceNarrationId: en1.id })
  assert.equal(latest('en'), 'english one')
  assert.equal(latest('zz'), 'zz one')
  assert.equal(narrationRepo.getLatestNarrationResult(pid, 'zz')!.sourceNarrationId, en1.id)
  assert.equal(narrationRepo.getLatestNarrationResult(pid, 'qq'), undefined, 'a language with no row reads as none')
  assert.deepEqual(
    narrationRepo.listLatestNarrationResultsByChapter(1, 'en').map((r) => r.text),
    ['english one'],
  )
  assert.deepEqual(
    narrationRepo.listLatestNarrationResultsByChapter(1, 'zz').map((r) => r.text),
    ['zz one'],
  )

  // The latest row of a language wins for that language only, and replacing English leaves 'zz' alone.
  const zz = narrationRepo.getLatestNarrationResult(pid, 'zz')!
  narrationRepo.insertNarrationResult({ panelId: pid, text: 'zz two', language: 'zz' })
  assert.equal(latest('zz'), 'zz two')
  assert.equal(latest('en'), 'english one')
  // An English insert adds no source link of its own and keeps the 'zz' row.
  assert.ok(zz.id < narrationRepo.getLatestNarrationResult(pid, 'zz')!.id)
  narrationRepo.insertNarrationResult({ panelId: pid, text: 'english two' })
  assert.equal(latest('en'), 'english two', 'the latest English row wins for en')
  assert.equal(latest('zz'), 'zz two')
  assert.equal(
    (sqlite.prepare("SELECT COUNT(*) c FROM narration_results WHERE panel_id = ? AND language = 'en'").get(pid) as { c: number }).c,
    1,
    'English still replaces itself',
  )

  // Audio voiced from a language goes with that language's replace, not another's.
  const enRow = narrationRepo.getLatestNarrationResult(pid, 'en')!
  audioRepo.insertAudioResult({ panelId: pid, narrationResultId: enRow.id, durationSeconds: 1, wordTimings: '[]', aligner: 'x' })
  assert.deepEqual(
    (({ wordTimings, aligner }) => ({ wordTimings, aligner }))(audioRepo.getLatestAudioResult(pid)!),
    { wordTimings: '[]', aligner: 'x' },
    'alignment columns round-trip',
  )
  narrationRepo.replaceChapterNarration(1, 'zz', [])
  assert.equal(latest('zz'), undefined, 'replacing zz with nothing clears zz')
  assert.equal(latest('en'), 'english two', '... and leaves English alone')
  assert.ok(audioRepo.getLatestAudioResult(pid), 'English audio survives a zz replace')
  narrationRepo.replaceChapterNarration(1, 'en', [])
}

// ── Asset usage, and the invariant the asset manager depends on ───────────
//
// `listAssetUsage()` must see exactly the references `sweepOrphanedAssets()`
// sees. If the manager thinks a file is unused while the sweep protects it, the
// user deletes it and leaves a dangling FK; if it thinks a file is used while
// the sweep reclaims it, the file vanishes under them.
{
  sqlite.exec(`
    INSERT INTO assets (id,kind,mime,size,rel_path,origin) VALUES
      ('u-thumb','image','image/png',1,'ut','generated'),
      ('u-raw','image','image/png',1,'ur','generated'),
      ('u-vid','video','video/mp4',1,'uv','generated'),
      ('u-face','image','image/jpeg',1,'uf','generated'),
      ('u-outro','video','video/mp4',1,'uo','import'),
      ('u-music','audio','audio/wav',1,'um','import'),
      ('u-recap','video','video/mp4',1,'up','generated'),
      ('u-intro','video','video/mp4',1,'ui','generated'),
      ('u-sv','video','video/mp4',1,'usv','generated'),
      ('u-svv','audio','audio/wav',1,'usvv','generated'),
      ('u-svm','audio','audio/mp3',1,'usvm','import'),
      ('u-loose','video','video/mp4',1,'ul','generated');
    INSERT INTO series (slug,title,thumbnail_asset_id,end_credits_asset_id,full_recap_asset_id)
      VALUES ('usage','U','u-thumb','u-outro','u-recap');
    INSERT INTO chapters (id,series_slug,chapter_number,raw_image_asset_id,video_asset_id)
      VALUES (950,'usage',7,'u-raw','u-vid');
    INSERT INTO cast_members (id,series_slug,name) VALUES (950,'usage','Rin');
    INSERT INTO cast_member_refs (id,cast_member_id,asset_id,label,chapter_number)
      VALUES (950,950,'u-face','face',7);
    INSERT INTO audio_layers (id,chapter_id,asset_id,start_seconds,gain,track)
      VALUES (950,950,'u-music',3.5,1,0);
    INSERT INTO chapter_ranges (id,series_slug,label,chapter_ids_json,intro_asset_id)
      VALUES (950,'usage','Part 1','[950]','u-intro');
    INSERT INTO shorts (id,series_slug,title,music_asset_id,video_asset_id,voice_only_asset_id)
      VALUES (950,'usage','Reel','u-svm','u-sv','u-svv');
  `)

  const usage = listAssetUsage()
  const labels = (id: string) => (usage.get(id) ?? []).map((u) => u.label)

  assert.deepEqual(labels('u-vid'), ['Chapter 7 video'])
  assert.deepEqual(labels('u-raw'), ['Chapter 7 raw image'])
  assert.deepEqual(labels('u-thumb'), ['Series thumbnail'])
  assert.deepEqual(labels('u-outro'), ['End credits'])
  assert.deepEqual(labels('u-face'), ['Rin reference'])
  assert.deepEqual(labels('u-music'), ['Sound on chapter 7'])
  assert.deepEqual(labels('u-recap'), ['Full recap'], "the series' full recap column")
  assert.deepEqual(labels('u-intro'), ['Part 1 intro'], "a range's rendered intro is held by the range")
  assert.deepEqual(labels('u-sv'), ['Reel video'], "a short's rendered video")
  assert.deepEqual(labels('u-svv'), ['Reel voice only'])
  assert.deepEqual(labels('u-svm'), ['Reel music'], "a short's chosen track")
  assert.deepEqual(labels('u-loose'), [], 'nothing points at this one')

  // Chapter/series context has to come through, or the manager cannot link
  // a file back to where it is used.
  const [musicUse] = usage.get('u-music')!
  assert.equal(musicUse.chapterNumber, 7)
  assert.equal(musicUse.seriesSlug, 'usage')
}

// ── shorts repository (plan 32) ─────────────────────────────────────────────
{
  const a = shortsRepo.createShort({ seriesSlug: 'usage', title: 'A' })
  const b = shortsRepo.createShort({ seriesSlug: 'usage', title: 'B' })
  assert.equal(a.status, 'draft')
  assert.equal(a.musicLevelDb, 0)
  assert.equal(a.voiceSpeed, 1)
  assert.deepEqual(parseShortScript(a.script).sentences, [], 'the column default is an empty script')
  assert.ok(shortsRepo.listShortsBySeries('usage')[0].id > shortsRepo.listShortsBySeries('usage')[1].id, 'newest first')

  const upd = shortsRepo.updateShort(a.id, { status: 'rendering', dropSeconds: 26.02, direction: 'comedy' })!
  assert.equal(upd.dropSeconds, 26.02)
  assert.equal(shortsRepo.getShort(a.id)!.direction, 'comedy')
  shortsRepo.updateShort(b.id, { status: 'rendered' })

  assert.equal(shortsRepo.reclaimInterruptedShortRenders(), 1, 'only the rendering row')
  const reclaimed = shortsRepo.getShort(a.id)!
  assert.equal(reclaimed.status, 'failed')
  assert.match(reclaimed.error ?? '', /closed/)
  assert.equal(shortsRepo.getShort(b.id)!.status, 'rendered', 'a finished render is untouched')

  shortsRepo.deleteShort(a.id)
  shortsRepo.deleteShort(b.id)
  assert.equal(shortsRepo.getShort(a.id), undefined)
  assert.deepEqual(
    shortsRepo.listShortsBySeries('usage').map((s) => s.id),
    [950],
    'other rows survive',
  )
}

// ── The music library and re-scoring ──────────────────────────────────────
//
// Scoring replaces the chapter's beds. The rows it must NOT touch are the
// sounds a person placed — losing those to a re-score is unrecoverable work.
{
  sqlite.exec(`
    INSERT INTO assets (id,kind,mime,size,rel_path,origin) VALUES
      ('m-dark','audio','audio/mp3',1,'md','import'),
      ('m-warm','audio','audio/mp3',1,'mw','import');
    INSERT INTO audio_layers (id,chapter_id,asset_id,start_seconds,gain,track)
      VALUES (960,950,'u-music',12,1,0);
    INSERT INTO audio_layers (id,chapter_id,asset_id,start_seconds,gain,track,music_emotion,clip_seconds,fade_seconds)
      VALUES (961,950,'m-dark',0,0.18,1,'tension',40,1.5);
  `)

  assert.deepEqual(
    audioLayersRepo.listManualByChapter(950).map((l) => l.id),
    [950, 960],
    'a hand-placed sound is one with no emotion on it',
  )

  const removed = audioLayersRepo.deleteMusicByChapter(950)
  assert.deepEqual(
    removed.map((l) => l.id),
    [961],
    'only generated beds are replaced',
  )
  assert.equal(removed[0].clipSeconds, 40)
  assert.equal(removed[0].fadeSeconds, 1.5)
  assert.deepEqual(
    audioLayersRepo.listByChapter(950).map((l) => l.id),
    [950, 960],
    're-scoring must leave hand-placed sounds exactly where they were',
  )

  // Tagging the same mood twice is one entry, or the scorer's rotation would
  // hand that track out twice as often for no reason the user asked for.
  musicRepo.upsertMusicTrack({ assetId: 'm-dark', emotion: 'tension' })
  musicRepo.upsertMusicTrack({ assetId: 'm-dark', emotion: 'tension' })
  musicRepo.upsertMusicTrack({ assetId: 'm-dark', emotion: 'sadness' })
  assert.equal(musicRepo.listMusicTracksByAsset('m-dark').length, 2, 'one file, two moods')
  assert.equal(musicRepo.countByAsset('m-dark'), 2)

  // A tagged track is a REFERENCE even with no bed placed anywhere. Miss this
  // and the manager offers to delete music the library still lists (the same
  // set sweepOrphanedAssets reads — see the invariant above).
  assert.deepEqual((listAssetUsage().get('m-dark') ?? []).map((u) => u.label).sort(), ['Music — sadness', 'Music — tension'])

  musicRepo.deleteMusicTrack('m-dark', 'sadness')
  assert.equal(musicRepo.countByAsset('m-dark'), 1, 'untagging drops one mood, not the file')

  // An analysis is a MEASUREMENT of a file, not a claim on it. If it counted as
  // a use, an untagged track would read as "in use" forever and could never be
  // deleted from the manager; if the FK were left dangling on delete, removing
  // a measured track would fail outright. So: invisible to usage, and cleared
  // by `deleteAsset` (storage/index.ts) before the asset row goes.
  musicAnalysisRepo.upsertMusicAnalysis({
    assetId: 'm-warm',
    durationSeconds: 180,
    loudnessLufs: -12.5,
    energy: 0.7,
    leadInSeconds: 1.5,
    tailSeconds: 2,
  })
  assert.equal(musicAnalysisRepo.getMusicAnalysis('m-warm')?.loudnessLufs, -12.5)
  assert.deepEqual(listAssetUsage().get('m-warm'), undefined, 'a measurement is not a reference')

  // Re-measuring replaces rather than accumulating.
  musicAnalysisRepo.upsertMusicAnalysis({ assetId: 'm-warm', loudnessLufs: -20, analyzerVersion: 2 })
  assert.equal(musicAnalysisRepo.getMusicAnalysis('m-warm')?.loudnessLufs, -20)
  assert.equal(musicAnalysisRepo.getMusicAnalysis('m-warm')?.analyzerVersion, 2)
  assert.equal(musicAnalysisRepo.listMusicAnalysis(['m-warm', 'm-dark']).size, 1, 'one statement, only the rows that exist')

  musicAnalysisRepo.deleteMusicAnalysis('m-warm')
  assert.equal(musicAnalysisRepo.getMusicAnalysis('m-warm'), undefined)
  sqlite.exec(`DELETE FROM assets WHERE id = 'm-warm'`)
}

// ── face groups ────────────────────────────────────────────────────────────
// Two FKs meet here: panel_faces.group_id into face_groups, and
// face_groups.cast_member_id into cast_members. Both need a clear-first order
// that compiles perfectly if you get it wrong and fails only at runtime.
{
  const faceIds = (groupId: number) =>
    faceGroupsRepo
      .listFaces(groupId)
      .map((f) => f.id)
      .sort()
  const meta = { simThreshold: 0.5, embeddingModel: 'clip-test' }

  faceGroupsRepo.replaceForChapter(1, [[1, 2], [3]], meta)
  let groups = faceGroupsRepo.listByChapter(1)
  assert.equal(groups.length, 2)
  assert.deepEqual(
    groups.map((g) => g.faces.map((f) => f.id).sort()),
    [[1, 2], [3]],
    'faces stamped with their group',
  )
  assert.equal(groups[0].group.simThreshold, 0.5, 'provenance stored')

  // Replacing is atomic: the old groups are gone AND their faces released, so a
  // face can never point at a deleted group.
  const oldIds = groups.map((g) => g.group.id)
  faceGroupsRepo.replaceForChapter(1, [[1, 3]], meta)
  groups = faceGroupsRepo.listByChapter(1)
  assert.equal(groups.length, 1, 'old groups replaced, not appended')
  assert.deepEqual(faceIds(groups[0].group.id), [1, 3])
  for (const id of oldIds) assert.equal(faceGroupsRepo.getGroup(id), undefined)
  assert.equal(facesRepo.getById(2)!.groupId, null, 'a face dropped from every group is released')

  // Chapter-scoped: another chapter's grouping is untouched.
  faceGroupsRepo.replaceForChapter(2, [[5]], meta)
  assert.equal(faceGroupsRepo.listByChapter(1).length, 1)
  assert.equal(faceGroupsRepo.listByChapter(2).length, 1)

  // The stale hint counts only UNNAMED strays: face 4 qualifies, the released
  // face 2 does not — it carries a name, so it needs no group.
  assert.equal(faceGroupsRepo.countUngroupedFaces(1), 1, 'unnamed faces with no group')
  assert.equal(faceGroupsRepo.countUngroupedFaces(999), 0, 'unknown chapter -> zero')

  // Deleting a member a group points at must SUCCEED — the FK is cleared first.
  const groupId = faceGroupsRepo.listByChapter(1)[0].group.id
  faceGroupsRepo.resolveAsNamed(groupId, 2, 'human')
  assert.equal(faceGroupsRepo.getGroup(groupId)!.castMemberId, 2)
  castRepo.deleteCastMember(2)
  assert.equal(castRepo.getCastMember(2), undefined)
  assert.equal(faceGroupsRepo.getGroup(groupId)!.castMemberId, null, 'group detached, not deleted')
  assert.equal(faceGroupsRepo.getGroup(groupId)!.status, 'unresolved', 'and back in the queue')

  faceGroupsRepo.markIgnored(groupId, 'human')
  assert.equal(faceGroupsRepo.getGroup(groupId)!.status, 'ignored')

  // Reopen is the undo for a model pass that ignored most of a chapter.
  faceGroupsRepo.reopen(groupId)
  assert.equal(faceGroupsRepo.getGroup(groupId)!.status, 'unresolved')
  assert.equal(faceGroupsRepo.getGroup(groupId)!.resolvedBy, null)
  // It must NOT undo a name: references and panel_faces.name are already
  // written, and a status flip alone would leave them orphaned.
  faceGroupsRepo.resolveAsNamed(groupId, 1, 'model')
  faceGroupsRepo.reopen(groupId)
  assert.equal(faceGroupsRepo.getGroup(groupId)!.status, 'named', 'a named group is not reopenable')
  faceGroupsRepo.markIgnored(groupId, 'human')

  // renameAcrossSeries is what `characters.remove` uses to release a deleted
  // member's faces. Without it they keep the name, and grouping — which only
  // considers `name IS NULL` — can never pick them up again.
  assert.equal(facesRepo.renameAcrossSeries('s', 'Kaito', null), 1, 'faces released by name')
  assert.equal(facesRepo.getById(3)!.name, null)
  assert.equal(facesRepo.renameAcrossSeries('s', 'nobody', null), 0, 'unknown name changes nothing')

  faceGroupsRepo.deleteForChapter(1)
  faceGroupsRepo.deleteForChapter(2)
  assert.deepEqual(faceGroupsRepo.listByChapter(1), [], 'chapter delete clears its groups')

  // The face index (features/cast/faceIndex.ts) is rebuilt only when this version moves, so a write that forgot
  // to bump it would leave castId and the tag picker matching against faces that are no longer named that way.
  const moves = (what: string, write: () => unknown) => {
    const before = faceDataVersion()
    write()
    assert.ok(faceDataVersion() > before, `${what} invalidates the face index`)
  }
  moves('naming a face', () => facesRepo.setName(1, 'Kaito'))
  moves('a castId verdict', () => facesRepo.updateVerdicts([{ id: 1, name: null, best: 'Kaito', gap: 0.1 }]))
  moves('regrouping a chapter', () => faceGroupsRepo.replaceForChapter(1, [[1]], meta))
  moves('marking a group as scenery', () => faceGroupsRepo.markIgnored(faceGroupsRepo.listByChapter(1)[0].group.id, 'human'))
  moves('editing a cast member', () => castRepo.updateCastMember(1, { description: 'changed' }))
  moves('a new alias', () => castRepo.addAlias(1, 'Kai'))
  faceGroupsRepo.deleteForChapter(1)
}

// ── re-identifying a chapter keeps what people decided ─────────────────────
// castId re-runs on a grown gallery. It used to delete and re-insert every face
// and every group, so each run gave faces new ids and re-clustered faces a
// person had marked as scenery — paid for again by castResolve — and put back
// names a person had removed. These pin the three halves of the fix.
{
  sqlite.exec(`
    INSERT INTO scenes (id,chapter_id,scene_index) VALUES (3,3,1);
    INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES (30,3,3,1),(31,3,3,2);
    INSERT INTO panel_faces (id,panel_id,x1,y1,x2,y2,name) VALUES
      (30,30,0,0,1,1,NULL),(31,30,0,0,1,1,NULL),(32,31,0,0,1,1,NULL),(33,31,0,0,1,1,NULL);
  `)
  const meta = { simThreshold: 0.45, embeddingModel: 'clip-test' }
  const groupOf = (faceId: number) => facesRepo.getById(faceId)!.groupId!

  faceGroupsRepo.replaceForChapter(3, [[30, 31], [32], [33]], meta)
  const scenery = groupOf(30)
  const decidedNamed = groupOf(32)
  const pending = groupOf(33)
  faceGroupsRepo.markIgnored(scenery, 'human')
  faceGroupsRepo.resolveAsNamed(decidedNamed, 1, 'human')

  // A re-run regroups only the faces nobody has decided about.
  faceGroupsRepo.replaceForChapter(3, [[33]], meta)
  assert.equal(faceGroupsRepo.getGroup(scenery)?.status, 'ignored', 'an ignored group survives a re-run')
  assert.deepEqual(
    faceGroupsRepo
      .listFaces(scenery)
      .map((f) => f.id)
      .sort(),
    [30, 31],
    'and keeps its faces, so they are not re-clustered as unresolved',
  )
  assert.equal(faceGroupsRepo.getGroup(decidedNamed)?.resolvedBy, 'human', 'a named group keeps its provenance')
  assert.equal(faceGroupsRepo.getGroup(pending), undefined, 'the undecided group IS replaced')
  assert.notEqual(groupOf(33), pending, 'its face now sits in the new group')

  // A decided group whose faces were re-detected away is not left behind empty.
  sqlite.exec(`DELETE FROM panel_faces WHERE id = 32`)
  faceGroupsRepo.replaceForChapter(3, [[33]], meta)
  assert.equal(faceGroupsRepo.getGroup(decidedNamed), undefined, 'an emptied decided group is dropped')
  assert.equal(faceGroupsRepo.getGroup(scenery)?.status, 'ignored', 'an occupied one still is not')

  // Re-identification writes onto the SAME row: the id, and the group keyed on
  // it, survive a new verdict.
  const group33 = groupOf(33)
  facesRepo.updateVerdicts([{ id: 33, name: 'Rose', best: 'Rose', gap: 0.4 }])
  const after = facesRepo.getById(33)!
  assert.equal(after.name, 'Rose')
  assert.equal(after.gap, 0.4)
  assert.equal(after.groupId, group33, 'group membership is untouched by a verdict')

  // A rejection clears the name and remembers it, case-insensitively.
  facesRepo.rejectName(33, 'Rose')
  const rejected = facesRepo.getById(33)!
  assert.equal(rejected.name, null)
  assert.ok(facesRepo.isRejected(rejected, 'rose'), 'the removed name is remembered')
  assert.ok(!facesRepo.isRejected(rejected, 'Kaito'), 'other names are still open')
  assert.ok(!facesRepo.isRejected(facesRepo.getById(30)!, 'Rose'), 'a face nobody corrected rejects nothing')

  // A hand-drawn face keeps its current encoder tag even with no vector, so Cast ID reuses the panel instead of
  // re-detecting and deleting the manual row.
  const manual = facesRepo.insertManualFace(10, { x1: 2, y1: 2, x2: 20, y2: 20 }, 'current-model')
  assert.equal(manual.embeddingModel, 'current-model')
  assert.equal(facesRepo.getById(manual.id)?.embeddingModel, 'current-model')
  facesRepo.deleteFace(manual.id)
  assert.equal(facesRepo.getById(manual.id), undefined)

  // An encoder swap: a chapter holding other encoders' vectors is listed as on the old model. A face from the
  // current encoder (a re-detection) takes it off the list.
  const slug = (sqlite.prepare('SELECT series_slug AS s FROM chapters WHERE id = 3').get() as { s: string }).s
  const vec = Buffer.from(new Float32Array([1, 0]).buffer)
  sqlite.prepare(`UPDATE panel_faces SET embedding = ?, embedding_model = 'old', name = 'Kaito' WHERE id IN (30, 31)`).run(vec)
  sqlite.prepare(`UPDATE panel_faces SET embedding = ?, embedding_model = NULL WHERE id = 33`).run(vec)
  const oldChapters = () => facesRepo.listOldModelChapters(slug, 'new').map((c) => [c.chapterId, c.faces, c.model])
  assert.deepEqual(oldChapters(), [[3, 3, 'old']], 'another tag and no tag both count, one row per chapter')
  sqlite.prepare(`UPDATE panel_faces SET embedding_model = 'new' WHERE id = 30`).run()
  assert.deepEqual(oldChapters(), [[3, 2, 'old']], 'and no longer counts as old')

  faceGroupsRepo.deleteForChapter(3)
  assert.deepEqual(faceGroupsRepo.listByChapter(3), [], 'chapter delete still clears DECIDED groups too')
}

// Latest job per (entity, type) across entities: newest row wins, entities stay apart.
{
  const a = jobsRepo.createJob({ type: 'vision', entityType: 'chapter', entityId: '7001' })
  jobsRepo.markFailed(a.id, 'first try')
  const b = jobsRepo.createJob({ type: 'vision', entityType: 'chapter', entityId: '7001' })
  jobsRepo.markDone(b.id)
  jobsRepo.createJob({ type: 'castId', entityType: 'chapter', entityId: '7002' })
  jobsRepo.createJob({ type: 'vision', entityType: 'series', entityId: '7001' })
  const latest = jobsRepo.listLatestJobsForEntities('chapter', ['7001', '7002'], ['vision', 'castId'])
  const key = (j: { entityId: string; type: string; status: string }) => `${j.entityId}:${j.type}=${j.status}`
  assert.deepEqual(latest.map(key).sort(), ['7001:vision=done', '7002:castId=pending'])
  assert.deepEqual(jobsRepo.listLatestJobsForEntities('chapter', [], ['vision']), [])
  jobsRepo.deleteByEntity('chapter', '7001')
  jobsRepo.deleteByEntity('chapter', '7002')
  jobsRepo.deleteByEntity('series', '7001')
}

// Series filter runs before the limit and covers all three entity kinds.
{
  const mine = [
    jobsRepo.createJob({ type: 'vision', entityType: 'chapter', entityId: '1' }).id,
    jobsRepo.createJob({ type: 'vision', entityType: 'panel', entityId: '10' }).id,
    jobsRepo.createJob({ type: 'thumbnail', entityType: 'series', entityId: 's' }).id,
  ]
  jobsRepo.createJob({ type: 'vision', entityType: 'chapter', entityId: '9' })
  jobsRepo.createJob({ type: 'vision', entityType: 'series', entityId: 'other' })
  assert.deepEqual(
    jobsRepo.listRecentJobsForSeries('s', 2).map((j) => j.id),
    [...mine].reverse().slice(0, 2),
    'newest matching jobs, capped after filtering',
  )
  assert.deepEqual(
    jobsRepo
      .listRecentJobsForSeries('other', 10)
      .map((j) => j.entityId)
      .sort(),
    ['9', 'other'],
  )
  jobsRepo.deleteByEntity('chapter', '1')
  jobsRepo.deleteByEntity('panel', '10')
  jobsRepo.deleteByEntity('series', 's')
  jobsRepo.deleteByEntity('chapter', '9')
  jobsRepo.deleteByEntity('series', 'other')
}

// app_settings: an upsert per key; delete touches only its own key.
{
  assert.equal(appSettingsRepo.getSetting('model.vision'), undefined)
  appSettingsRepo.setSetting('model.vision', '{"model":"a"}')
  appSettingsRepo.setSetting('model.vision', '{"model":"b"}')
  appSettingsRepo.setSetting('apiKey.gemini', '{"value":"x"}')
  assert.equal(appSettingsRepo.getSetting('model.vision'), '{"model":"b"}', 'a second set overwrites')
  appSettingsRepo.deleteSetting('model.vision')
  assert.equal(appSettingsRepo.getSetting('model.vision'), undefined)
  assert.equal(appSettingsRepo.getSetting('apiKey.gemini'), '{"value":"x"}', 'delete is per key')
}

// --- llm_calls: the Usage page's aggregates ---------------------------------
{
  const call = (over: Partial<schema.NewLlmCall>): schema.NewLlmCall => ({
    label: 'narrate',
    provider: 'openrouter',
    model: 'm/a',
    ok: true,
    inputTokens: 100,
    outputTokens: 10,
    totalTokens: 110,
    ...over,
  })
  llmCallsRepo.insertLlmCall(call({ seriesSlug: 's', chapterNumber: 1, costUsd: 0.5 }))
  llmCallsRepo.insertLlmCall(call({ seriesSlug: 's', chapterNumber: 1, model: 'm/b', provider: 'gemini' }))
  llmCallsRepo.insertLlmCall(call({ seriesSlug: 's', chapterNumber: 2, ok: false, totalTokens: 0 }))
  llmCallsRepo.insertLlmCall(call({ label: 'outro', seriesSlug: 's' })) // series-level
  llmCallsRepo.insertLlmCall(call({ label: 'stray' })) // outside any scope
  llmCallsRepo.insertLlmCall(call({ seriesSlug: 's', chapterNumber: 1, createdAt: '2000-01-01 00:00:00' }))

  const all = llmCallsRepo.usageSummary()
  assert.equal(all.totals.calls, 6)
  assert.equal(all.totals.failed, 1)
  assert.equal(all.totals.totalTokens, 550)
  assert.equal(all.totals.costUsd, 0.5)
  const ch1 = all.byChapter.find((r) => r.seriesSlug === 's' && r.chapterNumber === 1)!
  assert.equal(ch1.calls, 3)
  assert.equal(ch1.totalTokens, 330)
  assert.equal(all.byChapter.length, 4, 'ch1, ch2, series-level, unattributed')
  assert.equal(all.byChapter.find((r) => r.chapterNumber === 2)!.costUsd, null, 'unknown cost is null, not 0')
  assert.equal(all.byModel.find((r) => r.model === 'm/b')!.calls, 1)
  assert.equal(all.byTask[0].label, 'narrate', 'sorted by tokens')

  assert.equal(llmCallsRepo.usageSummary(7).totals.calls, 5, 'the year-2000 row is outside 7 days')

  const page = llmCallsRepo.listLlmCalls({ chapter: { seriesSlug: 's', chapterNumber: 1 }, limit: 2, offset: 0 })
  assert.equal(page.total, 3)
  assert.equal(page.rows.length, 2)
  assert.ok(page.rows[0].id > page.rows[1].id, 'newest first')
  const seriesLevel = llmCallsRepo.listLlmCalls({ chapter: { seriesSlug: 's', chapterNumber: null }, limit: 10, offset: 0 })
  assert.deepEqual(
    seriesLevel.rows.map((r) => r.label),
    ['outro'],
  )
  const stray = llmCallsRepo.listLlmCalls({ chapter: { seriesSlug: null, chapterNumber: null }, limit: 10, offset: 0 })
  assert.deepEqual(
    stray.rows.map((r) => r.label),
    ['stray'],
  )
}

// --- analytics_outbox: ordering, targeted delete, the 10,000-row cap -------
{
  // takeBatch is oldest-client_ts-first; seeded directly so ordering doesn't
  // depend on Date.now() ties within enqueue()'s own millisecond.
  sqlite.exec(`
    INSERT INTO analytics_outbox (id,name,props,client_ts) VALUES
      ('e-b','b','{"x":1}',200),('e-a','a',NULL,100),('e-c','c',NULL,300);
  `)
  const batch = outboxRepo.takeBatch(2)
  assert.deepEqual(
    batch.map((r) => r.name),
    ['a', 'b'],
    'oldest client_ts first, respects limit',
  )
  assert.deepEqual(JSON.parse(batch.find((r) => r.name === 'b')!.props!), { x: 1 })

  outboxRepo.deleteIds(['e-a'])
  assert.deepEqual(
    outboxRepo.takeBatch(10).map((r) => r.name),
    ['b', 'c'],
    'deleteIds removes exactly those rows',
  )
  outboxRepo.deleteIds([])
  assert.equal(outboxRepo.takeBatch(10).length, 2, 'deleteIds([]) is a no-op')
  sqlite.exec('DELETE FROM analytics_outbox')

  // enqueue() serializes props and stamps clientTs.
  outboxRepo.enqueue('app_started', { appVersion: '1.0.0' })
  const [row] = outboxRepo.takeBatch(10)
  assert.equal(row!.name, 'app_started')
  assert.deepEqual(JSON.parse(row!.props!), { appVersion: '1.0.0' })
  assert.ok(row!.clientTs > 0)
  sqlite.exec('DELETE FROM analytics_outbox')

  // Cap: bulk-seed 10,000 rows, then one more enqueue() must drop exactly the single oldest one.
  const seeded = Array.from({ length: 10_000 }, (_, i) => `('seed-${i}','seed',NULL,${1_000_000 + i})`).join(',')
  sqlite.exec(`INSERT INTO analytics_outbox (id,name,props,client_ts) VALUES ${seeded}`)
  outboxRepo.enqueue('newest', undefined) // clientTs = Date.now(), far newer than every seeded row
  assert.equal(
    (sqlite.prepare('SELECT count(*) n FROM analytics_outbox').get() as { n: number }).n,
    10_000,
    'capped at the newest 10,000 rows',
  )
  assert.equal(
    (sqlite.prepare(`SELECT count(*) n FROM analytics_outbox WHERE id='seed-0'`).get() as { n: number }).n,
    0,
    'the single oldest row was dropped',
  )
  assert.equal(
    (sqlite.prepare(`SELECT count(*) n FROM analytics_outbox WHERE id='seed-1'`).get() as { n: number }).n,
    1,
    'the next-oldest row survives',
  )
  sqlite.exec('DELETE FROM analytics_outbox')
}

// ── panel renumber after a delete ──────────────────────────────────────────
// Rowid order != index order (panel 403 was added by hand at index 2), which is
// what made the old in-place `index - 1` shift collide on the unique index.
// Chapter 4 also starts with a gap at index 1, as a failed delete left real chapters.
sqlite.exec(
  `INSERT INTO scenes (id,chapter_id,scene_index) VALUES (4,4,1); INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES (400,4,4,2),(401,4,4,4),(402,4,4,5),(403,4,4,3)`,
)
panelsRepo.deletePanel(401)
assert.equal(panelsRepo.renumberPanels(4), 3)
assert.deepEqual(
  sqlite.prepare('SELECT id, panel_index FROM panels WHERE chapter_id = 4 ORDER BY panel_index').all(),
  [
    { id: 400, panel_index: 1 },
    { id: 403, panel_index: 2 },
    { id: 402, panel_index: 3 },
  ],
  'renumber keeps reading order, closes every gap, never collides',
)
assert.deepEqual(
  sqlite
    .prepare('SELECT panel_index FROM panels WHERE chapter_id = 1 ORDER BY panel_index')
    .all()
    .map((r: any) => r.panel_index),
  [1, 2, 3, 4, 5],
  'other chapters untouched',
)

// ── panel bubbles: replace, group, clear, cascade ──────────────────────────
// `bubbles_model` is the only proof the detector ran on a panel with zero bubbles, so it has to
// be written in the same transaction as the rows; and a crop edit must clear all three markers.
{
  sqlite.exec(`INSERT INTO panels (id,chapter_id,scene_id,panel_index,auto_trim_bbox) VALUES (7030,2,2,3,'[0,0,5,5]'),(7031,2,2,4,NULL)`)
  const row = (kind: 'bubble' | 'text_free', x1: number) => ({ kind, x1, y1: 1, x2: x1 + 10, y2: 11, conf: 0.9 })
  bubblesRepo.replaceForPanel(7030, [row('bubble', 0), row('text_free', 20)], 'facebubble/dev')
  bubblesRepo.replaceForPanel(7031, [], 'facebubble/dev') // detected, found nothing
  const modelOf = (id: number) => (sqlite.prepare('SELECT bubbles_model m FROM panels WHERE id = ?').get(id) as { m: string | null }).m
  assert.equal(modelOf(7030), 'facebubble/dev')
  assert.equal(modelOf(7031), 'facebubble/dev', 'zero bubbles still marks the panel as detected')

  bubblesRepo.replaceForPanel(7030, [row('bubble', 50)], 'facebubble@2')
  const grouped = bubblesRepo.listByPanelIds([7030, 7031, 10])
  assert.deepEqual([...grouped.keys()], [7030], 'grouped by panel; panels without rows are absent')
  assert.deepEqual(
    grouped.get(7030)!.map((b) => [b.kind, b.x1, b.model]),
    [['bubble', 50, 'facebubble@2']],
    'a replace drops the old rows',
  )
  assert.equal(modelOf(7030), 'facebubble@2')
  assert.deepEqual([...bubblesRepo.listByPanelIds([])], [], 'no ids -> no query')

  // What updateBbox calls: rows, the detector marker and the auto frame all go.
  bubblesRepo.clearForPanel(7030)
  const after = sqlite.prepare('SELECT bubbles_model m, auto_trim_bbox a FROM panels WHERE id = 7030').get() as {
    m: string | null
    a: string | null
  }
  assert.deepEqual(after, { m: null, a: null })
  assert.equal(bubblesRepo.listByPanelIds([7030]).size, 0)

  panelsRepo.updatePanelAutoTrimBbox(7031, '[1,2,3,4]')
  assert.equal(panelsRepo.getPanel(7031)!.autoTrimBbox, '[1,2,3,4]')
  panelsRepo.updatePanelAutoTrimBbox(7031, null)
  assert.equal(panelsRepo.getPanel(7031)!.autoTrimBbox, null)

  // Deleting a panel cascades its bubbles (FKs are ON, as in production).
  bubblesRepo.replaceForPanel(7031, [row('bubble', 0)], 'facebubble/dev')
  panelsRepo.deletePanel(7031)
  assert.equal((sqlite.prepare('SELECT count(*) n FROM panel_bubbles WHERE panel_id = 7031').get() as { n: number }).n, 0)
  panelsRepo.deletePanel(7030)
}

// ── hand-checked text (plan 29): a review is the whole panel, "no text" included ──────────
{
  sqlite.exec(`INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES (7040,2,2,5),(7041,2,2,6)`)
  const box = (x1: number) => ({ x1, y1: 0, x2: x1 + 10, y2: 10 })
  textLabelsRepo.replaceForPanel(7040, false, [box(0), box(20)])
  textLabelsRepo.replaceForPanel(7041, true, []) // checked: no free text, only lettering
  textLabelsRepo.replaceForPanel(7040, true, [box(50)]) // a re-check replaces, never appends
  const got = textLabelsRepo.listByPanelIds([7040, 7041, 10])
  assert.deepEqual([...got.keys()].sort(), [7040, 7041], 'an unchecked panel is absent, a checked empty one is not')
  assert.deepEqual(got.get(7040), { textOnly: true, boxes: [box(50)] })
  assert.deepEqual(got.get(7041), { textOnly: true, boxes: [] })
  assert.equal(textLabelsRepo.countReviewedPanels(), 2)

  textLabelsRepo.clearForPanel(7040) // what updateBbox calls
  assert.equal(textLabelsRepo.listByPanelIds([7040]).size, 0)
  textLabelsRepo.replaceForPanel(7040, false, [box(0)])
  panelsRepo.deletePanel(7040) // cascades
  panelsRepo.deletePanel(7041)
  assert.equal((sqlite.prepare('SELECT count(*) n FROM text_labels').get() as { n: number }).n, 0)
  assert.equal(textLabelsRepo.countReviewedPanels(), 0)
}

// ── panel rotation labels (dev only): one row per checked panel, 0 is upright ───────────────
{
  sqlite.exec(`INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES (7050,2,2,7),(7051,2,2,8)`)
  panelRotationsRepo.setForPanel(7050, 1)
  panelRotationsRepo.setForPanel(7051, 0) // checked, upright
  panelRotationsRepo.setForPanel(7050, 3) // re-check replaces, never appends
  assert.equal(panelRotationsRepo.getForPanel(7050), 3)
  assert.equal(panelRotationsRepo.getForPanel(10), 0, 'an unchecked panel has no rotation')
  const got = panelRotationsRepo.listForPanels([7050, 7051, 10])
  assert.deepEqual(
    [...got.entries()].sort((a, b) => a[0] - b[0]),
    [
      [7050, 3],
      [7051, 0],
    ],
    'checked upright is a label; an unchecked panel is absent',
  )
  assert.equal(panelRotationsRepo.countCheckedPanels(), 2)
  panelsRepo.deletePanel(7050) // cascades
  panelsRepo.deletePanel(7051)
  assert.equal(panelRotationsRepo.countCheckedPanels(), 0)
}

// --- a range render cut off by a quit is reclaimed at startup --------------------------------
{
  sqlite.exec(`
    INSERT INTO chapter_ranges (id,series_slug,label,chapter_ids_json,status) VALUES
      (7100,'s','cut off','[]','rendering'), (7101,'s','done','[]','complete');
  `)
  assert.equal(rangesRepo.reclaimInterruptedRenders(), 1)
  assert.equal(rangesRepo.getChapterRange(7100)!.status, 'failed', 'a stuck render must stop reading as live')
  assert.equal(rangesRepo.getChapterRange(7101)!.status, 'complete', 'finished renders are untouched')
  rangesRepo.deleteChapterRange(7100)
  rangesRepo.deleteChapterRange(7101)
}

// --- the 2026-10-24 squash: a pre-squash database is adopted or refused, never re-created ----
{
  const folder = findMigrationsFolder()
  const stamped = (at: number | null) => {
    const s = new Database(':memory:')
    if (at !== null) {
      s.exec('CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric)')
      s.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run('old', at)
    }
    return s
  }
  assert.equal(adoptSquashedBaseline(stamped(null), folder), 'fresh', 'a new install just migrates')

  const atHead = stamped(PRE_SQUASH_HEAD)
  assert.equal(adoptSquashedBaseline(atHead, folder), 'adopted')
  assert.equal(adoptSquashedBaseline(atHead, folder), 'current', 'adopting twice is a no-op')
  // The point of adopting: drizzle skips every migration not newer than the last created_at, so the
  // baseline (whose CREATE TABLEs would fail on a real pre-squash DB) must be what is recorded last.
  const [baseline] = readMigrationFiles({ migrationsFolder: folder })
  const last = atHead.prepare('SELECT hash, created_at AS at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1').get() as {
    hash: string
    at: number
  }
  assert.deepEqual([last.hash, Number(last.at)], [baseline.hash, baseline.folderMillis])

  assert.throws(() => adoptSquashedBaseline(stamped(PRE_SQUASH_HEAD - 1), folder), /older beta build/, 'an older schema is refused')
}

// --- migration 0001 drops artifacts; each series' latest full recap is carried over ----------
{
  const s = new Database(':memory:')
  migrate(drizzle(s), { migrationsFolder: findMigrationsFolder() })
  assert.equal(carryFullRecaps(s)(), 0, 'no artifacts table (a fresh install): nothing to carry')

  s.exec(`
    INSERT INTO assets (id,kind,mime,size,rel_path,origin) VALUES
      ('old','video','video/mp4',1,'o','generated'), ('new','video','video/mp4',1,'n','generated'),
      ('mine','video','video/mp4',1,'m','generated');
    INSERT INTO series (slug,title) VALUES ('a','A'), ('b','B'), ('c','C');
    UPDATE series SET full_recap_asset_id = 'mine' WHERE slug = 'c';
    -- The pre-0001 table, as the old schema had it (minus timestamps).
    CREATE TABLE artifacts (id INTEGER PRIMARY KEY, entity_type TEXT, entity_id TEXT, role TEXT, asset_id TEXT);
    INSERT INTO artifacts (entity_type,entity_id,role,asset_id) VALUES
      ('series','a','full_recap','old'), ('series','a','full_recap','new'),
      ('series','b','full_recap','gone'), ('series','c','full_recap','old'),
      ('series','a','thumbnail','old');
  `)
  const fit = carryFullRecaps(s)
  s.exec('DROP TABLE artifacts') // what migration 0001 does between capture and fit
  assert.equal(fit(), 1)
  const recap = (slug: string) => (s.prepare('SELECT full_recap_asset_id r FROM series WHERE slug = ?').get(slug) as { r: string | null }).r
  assert.equal(recap('a'), 'new', 'the latest full_recap row wins, and a thumbnail row is not a recap')
  assert.equal(recap('b'), null, 'a link to a deleted asset is not carried (it would break the FK)')
  assert.equal(recap('c'), 'mine', 'a recap already set is never overwritten')
}

// Narration publication, memory replacement and downstream invalidation are atomic.
{
  sqlite.exec(`
    INSERT INTO series (slug,title) VALUES ('narration-audit','Audit');
    INSERT INTO chapters (id,series_slug,chapter_number) VALUES (80001,'narration-audit',1),(80002,'narration-audit',2);
    INSERT INTO scenes (id,chapter_id,scene_index) VALUES (80001,80002,1);
    INSERT INTO panels (id,chapter_id,scene_id,panel_index) VALUES (80001,80002,80001,1);
    INSERT INTO cast_members (id,series_slug,name) VALUES (80001,'narration-audit','Alan');
  `)
  narrationRepo.replaceChapterNarration(80002, 'en', [{ panelId: 80001, text: 'Old name.' }])
  const old = narrationRepo.getLatestNarrationResult(80001, 'en')!
  audioRepo.insertAudioResult({ panelId: 80001, narrationResultId: old.id, durationSeconds: 1 })
  assert.throws(() => narrationRepo.replaceChapterNarration(80002, 'en', [{ panelId: -1, text: 'Invalid.' }]))
  assert.equal(narrationRepo.getLatestNarrationResult(80001, 'en')?.text, 'Old name.')
  assert.ok(audioRepo.getLatestAudioResult(80001), 'failed publication preserves prior audio')

  const edit = narrationRepo.saveNarrationEdit(80002, { panelId: 80001, text: 'Edited.' })
  assert.equal(edit.narration.text, 'Edited.')
  assert.equal(edit.ttsJob.status, 'pending')
  assert.throws(() => narrationRepo.saveNarrationEdit(80001, { panelId: 80001, text: 'Wrong chapter.' }))
  assert.equal(narrationRepo.getLatestNarrationResult(80001, 'en')?.text, 'Edited.')

  notesRepo.setNote(80001, 1, 'Earlier note')
  const memory = { summary: 'Summary', line: 'Line', threads: ['Question?'], notes: [{ castMemberId: 80001, note: 'Changed note' }] }
  summaryRepo.replaceChapterMemory(80002, memory)
  assert.equal(notesRepo.notesAsOf([80001], 3).get(80001)?.note, 'Changed note')
  summaryRepo.replaceChapterMemory(80002, { ...memory, notes: [] })
  assert.equal(notesRepo.notesAsOf([80001], 3).get(80001)?.note, 'Earlier note', 'omitted regenerated notes remove obsolete chapter notes')
  sqlite.exec(
    `CREATE TRIGGER fail_audit_note BEFORE INSERT ON character_notes WHEN NEW.cast_member_id = 80001 BEGIN SELECT RAISE(ABORT, 'injected failure'); END`,
  )
  assert.throws(() => summaryRepo.replaceChapterMemory(80002, { ...memory, summary: 'Must roll back' }), /injected failure/)
  assert.equal(summaryRepo.getLatestChapterSummary(80002, 'story')?.text, 'Summary')
  assert.equal(notesRepo.notesAsOf([80001], 3).get(80001)?.note, 'Earlier note')
  sqlite.exec('DROP TRIGGER fail_audit_note')
}

console.log('db.check.ts: all assertions passed')
