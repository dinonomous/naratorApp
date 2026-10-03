/**
 * Threshold sweep for CAST_GROUP_SIM, scored against tools/evals/morgana-ch1.json.
 *
 * Read-only against the live app DB. No electron, no ONNX — the vectors are
 * already on `panel_faces`, so this is pure math over stored bytes.
 *
 *   pnpm eval:grouping [chapterId] [dbPath]
 *
 * GROUND TRUTH, best source first:
 *   1. `<slug>-ch<n>-faces.json` — hand labels from the UI (`pnpm eval:labels`).
 *   2. A hand-resolved group still live in the DB.
 *   3. The solo-panel bootstrap: morgana-ch1.json labels PANELS, so a face is
 *      only labelled when its panel holds one face and one labelled character.
 * Anything left over is unlabelled and excluded from scoring.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { defaultDbPath } from './dbPath'
import { groupFaces } from '../../main/features/cast/faceGroups'
import { labelFileFor, type FaceLabel } from './export-labels'
import { fromBlob, meanVector } from '../../main/features/cast/faceVector'

const THRESHOLDS = [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.6]

export interface Truth {
  series: string
  chapter: number
  chapterId: number
  characters: { id: string; name: string | null; shouldEnrol: boolean; appearsInPanels: number[] }[]
  scenery: { what: string; panels: number[] }[]
}

export interface Face {
  id: number
  panelIndex: number
  vector: Float32Array
  /** Labelled character id, or null when the panel could not be resolved. */
  truth: string | null
}

export function loadFaces(db: Database.Database, chapterId: number, truth: Truth): Face[] {
  const rows = db
    .prepare(
      `SELECT f.id, f.name, f.embedding, f.x1, f.y1, f.x2, f.y2, p.panel_index AS panelIndex,
              g.resolved_by AS resolvedBy,
              (SELECT COUNT(*) FROM panel_faces f2 WHERE f2.panel_id = p.id) AS facesInPanel
         FROM panel_faces f
         JOIN panels p ON p.id = f.panel_id
         LEFT JOIN face_groups g ON g.id = f.group_id
        WHERE p.chapter_id = ? AND f.embedding IS NOT NULL
        ORDER BY p.panel_index`,
    )
    .all(chapterId) as {
    id: number
    name: string | null
    embedding: Buffer
    panelIndex: number
    facesInPanel: number
    resolvedBy: string | null
    x1: number
    y1: number
    x2: number
    y2: number
  }[]

  // Hand labels win over everything. Keyed by panel + box, so a castId re-run
  // (which reassigns panel_faces.id) does not invalidate them.
  const file = labelFileFor(truth.series, truth.chapter)
  const byBox = new Map<string, string | null>()
  if (fs.existsSync(file)) {
    const saved: { labels: FaceLabel[] } = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const l of saved.labels) byBox.set(`${l.panelIndex}:${l.box.join(',')}`, l.label)
    console.log(`hand labels: ${saved.labels.length} from ${file}`)
  }
  /** `undefined` = not hand-labelled; `null` = hand-marked scenery. */
  const handLabel = (panelIndex: number, box: number[]): string | null | undefined => {
    const name = byBox.get(`${panelIndex}:${box.join(',')}`)
    if (name === undefined) return undefined
    if (name === null) return null
    return truth.characters.find((c) => c.name?.toLowerCase() === name.toLowerCase())?.id ?? null
  }

  const claims = (panelIndex: number) => [
    ...truth.characters.filter((c) => c.appearsInPanels.includes(panelIndex)).map((c) => c.id),
    ...truth.scenery.filter((s) => s.panels.includes(panelIndex)).map(() => 'scenery'),
  ]

  return rows.map((row) => {
    const claimants = claims(row.panelIndex)
    // Priority: the human's own label, then a hand-resolved group still live in
    // the DB, then the solo-panel heuristic.
    //
    // castId's `name` is deliberately NOT trusted on its own: it is written by
    // matching against the gallery, so a poisoned reference labels every
    // look-alike identically and the eval then punishes grouping for correctly
    // telling them apart. Measured: that put 21 faces under "Martha" and
    // dropped her completeness to 0.238.
    const hand = handLabel(row.panelIndex, [row.x1, row.y1, row.x2, row.y2])
    const named =
      hand !== undefined
        ? hand
        : row.name && row.resolvedBy === 'human'
          ? (truth.characters.find((c) => c.name?.toLowerCase() === row.name!.toLowerCase())?.id ?? null)
          : undefined
    const solo = row.facesInPanel === 1 && claimants.length === 1 ? claimants[0] : null
    return {
      id: row.id,
      panelIndex: row.panelIndex,
      vector: fromBlob(row.embedding),
      truth: named !== undefined ? named : solo,
    }
  })
}

export function score(groups: { members: Face[] }[], truth: Truth) {
  const labelled = (g: { members: Face[] }) => g.members.filter((f) => f.truth)

  // Purity: of the groups that CAN be judged, how many are one character.
  const judgeable = groups.filter((g) => labelled(g).length > 0)
  const pure = judgeable.filter((g) => new Set(labelled(g).map((f) => f.truth)).size === 1)

  // Completeness: per character, the fraction of their faces in one group.
  const perCharacter = truth.characters
    .filter((c) => c.shouldEnrol)
    .map((c) => {
      const total = groups.reduce((n, g) => n + g.members.filter((f) => f.truth === c.id).length, 0)
      const largest = Math.max(0, ...groups.map((g) => g.members.filter((f) => f.truth === c.id).length))
      return { name: c.name ?? c.id, total, completeness: total > 0 ? largest / total : null }
    })
  const measured = perCharacter.filter((c) => c.completeness !== null)
  const completeness = measured.length ? measured.reduce((sum, c) => sum + c.completeness!, 0) / measured.length : 0

  const purity = judgeable.length ? pure.length / judgeable.length : 0
  return {
    purity,
    completeness,
    product: purity * completeness,
    groups: groups.length,
    substantive: groups.filter((g) => g.members.length > 1).length,
    perCharacter,
  }
}

// The CLI half runs only when invoked directly: facebubble-eval imports `score` and `loadFaces`.
if (require.main === module) {
  const chapterArg = Number(process.argv[2])
  // cwd, not __dirname: the compiled file lives under node_modules/.cache, and
  // pnpm always runs a script from the repo root.
  const truth: Truth = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'tools/evals/morgana-ch1.json'), 'utf8'))
  const chapterId = Number.isFinite(chapterArg) ? chapterArg : truth.chapterId
  const dbPath = process.argv[3] ?? defaultDbPath()

  if (!fs.existsSync(dbPath)) {
    console.error(`No database at ${dbPath}. Pass one: pnpm eval:grouping ${chapterId} /path/to/app.db`)
    process.exit(1)
  }

  const db = new Database(dbPath, { readonly: true })
  const faces = loadFaces(db, chapterId, truth)
  db.close()

  if (faces.length === 0) {
    console.error(`Chapter ${chapterId} has no embedded faces — run castId on it first.`)
    process.exit(1)
  }

  const withTruth = faces.filter((f) => f.truth).length
  console.log(`${faces.length} embedded faces in chapter ${chapterId}, ${withTruth} with a label`)
  console.log(`db: ${dbPath}\n`)

  const mean = meanVector(faces.map((f) => f.vector))
  const rows = THRESHOLDS.map((threshold) => {
    const groups = groupFaces(faces, (f) => f.vector, mean, threshold)
    return { threshold, ...score(groups, truth) }
  })

  console.log('thresh  groups  >1face  purity  complete  product')
  for (const r of rows) {
    console.log(
      `${r.threshold.toFixed(2)}    ${String(r.groups).padStart(4)}    ${String(r.substantive).padStart(4)}` +
        `    ${r.purity.toFixed(3)}     ${r.completeness.toFixed(3)}    ${r.product.toFixed(3)}`,
    )
  }

  const best = rows.reduce((a, b) => (b.product > a.product ? b : a))
  console.log(`\nbest: CAST_GROUP_SIM=${best.threshold} (purity x completeness = ${best.product.toFixed(3)})`)
  for (const c of best.perCharacter) {
    console.log(`  ${c.name}: ${c.total} labelled faces, completeness ${c.completeness?.toFixed(3) ?? 'n/a'}`)
  }

  // The look-alike trap: panel 17's foreground figure is a second hatted witch,
  // and Martha was wrongly merged onto her before.
  const martha = truth.characters.find((c) => c.id === 'martha')
  if (martha) {
    const groups = groupFaces(faces, (f) => f.vector, mean, best.threshold)
    const marthaGroup = groups.find((g) => g.members.some((f) => f.truth === 'martha'))
    const trapped = marthaGroup?.members.some((f) => f.panelIndex === 17)
    console.log(`\npanel-17 look-alike in Martha's group: ${trapped ? 'YES — the old failure' : 'no'}`)
  }
}
