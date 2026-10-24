/**
 * How well castId NAMES faces, judged the way a new chapter meets them: each chapter's faces are named
 * only from OTHER chapters' named faces, as on its first run. No paid call, no model: the stored vectors.
 *
 *   pnpm eval:cast-naming [copy-of-app.db] [series-slug ...]
 *
 * Reads a COPY of app.db (made in the temp dir when no path is given). Ground truth is what people
 * left: a named face is "kept" (counted right when the decision gives that name), and a face a person
 * unassigned (`rejected_name`) is a known wrong answer (counted when the decision gives it back).
 *
 * Rows: today's vote, + hub correction (`withHubScores`), + the chapter check (`passesChapterCheck`),
 * all through the production functions, so a change there shows up here. Baseline 2026-10-18:
 *   raising-villains   today 68.3% named right, 9 wrong, 26/102 rejected repeated -> hub+check 61.7%, 7, 10/102
 *   the-mafia-nanny    today 84.9%, 18 wrong, 3/7                                -> 80.5%, 7, 0/7
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  centreVector,
  fromBlob,
  KNN_K,
  KNN_MIN_SHARE,
  knnVote,
  meanVector,
  passesChapterCheck,
  withHubScores,
  type PoolFace,
} from '../../main/features/cast/faceVector'
import { defaultDbPath } from './dbPath'

const { DatabaseSync } = require('node:sqlite')

const args = process.argv.slice(2)
let dbPath = args[0]?.endsWith('.db') ? args.shift()! : ''
if (!dbPath) {
  dbPath = path.join(os.tmpdir(), `cast-naming-${Date.now()}.db`)
  fs.copyFileSync(defaultDbPath(), dbPath)
}
const db = new DatabaseSync(dbPath, { readOnly: true })
const slugs: string[] = args.length
  ? args
  : db
      .prepare('select distinct series_slug s from chapters')
      .all()
      .map((r: { s: string }) => r.s)

interface Face {
  id: number
  chapter: number
  name: string | null
  rejected: string | null
  v: Float32Array
}

for (const slug of slugs) {
  const model = db
    .prepare(
      `select f.embedding_model m, count(*) n from panel_faces f join panels p on p.id = f.panel_id join chapters c on c.id = p.chapter_id
       where c.series_slug = ? and f.embedding is not null group by m order by n desc`,
    )
    .get(slug)?.m
  if (!model) continue
  const raw = db
    .prepare(
      `select f.id, c.chapter_number ch, f.name, f.rejected_name rej, f.embedding e from panel_faces f
       join panels p on p.id = f.panel_id join chapters c on c.id = p.chapter_id
       where c.series_slug = ? and f.embedding_model = ? and f.embedding is not null`,
    )
    .all(slug, model) as { id: number; ch: number; name: string | null; rej: string | null; e: Uint8Array }[]
  const vectors = raw.map((r) => fromBlob(Buffer.from(r.e)))
  // The gallery mean stands in for production's: the mean of the series' own faces.
  const mean = meanVector(vectors)
  const faces: Face[] = raw.map((r, i) => ({ id: r.id, chapter: r.ch, name: r.name, rejected: r.rej, v: centreVector(vectors[i], mean) }))
  const named = faces.filter((f) => f.name)
  const rejected = faces.filter((f) => f.rejected && !f.name)
  if (named.length < 20) continue

  const pool: PoolFace[] = named.map((f) => ({ label: f.name, v: f.v, chapter: f.chapter }))
  const hubbed = withHubScores(pool)
  const others = (p: PoolFace[], ch: number) => p.filter((x) => x.chapter !== ch)
  const mates = (f: Face) => faces.filter((m) => m.chapter === f.chapter && m.id !== f.id).map((m) => m.v)

  const methods: [string, (f: Face) => string | null][] = [
    ['today (vote)', (f) => knnVote(f.v, others(pool, f.chapter), KNN_K, KNN_MIN_SHARE)?.name ?? null],
    ['+ hub correction', (f) => knnVote(f.v, others(hubbed, f.chapter), KNN_K, KNN_MIN_SHARE)?.name ?? null],
    [
      '+ hub + chapter check',
      (f) => {
        const name = knnVote(f.v, others(hubbed, f.chapter), KNN_K, KNN_MIN_SHARE)?.name ?? null
        return name && passesChapterCheck(f.v, name, pool, f.chapter, mates(f)) ? name : null
      },
    ],
  ]

  console.log(`\n== ${slug}: ${named.length} named faces, ${rejected.length} unassigned by a person`)
  for (const [label, decide] of methods) {
    let right = 0
    let wrong = 0
    for (const f of named) {
      const n = decide(f)
      if (n === f.name) right++
      else if (n) wrong++
    }
    const repeated = rejected.filter((f) => decide(f) === f.rejected).length
    console.log(
      `${label.padEnd(24)} named right ${((100 * right) / named.length).toFixed(1).padStart(5)}%   wrong ${String(wrong).padStart(3)}   rejected repeated ${repeated}/${rejected.length}`,
    )
  }
}
