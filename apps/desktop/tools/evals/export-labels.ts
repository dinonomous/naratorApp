/**
 * Dumps a chapter's HAND-resolved face labels to tools/evals/<slug>-ch<n>-faces.json.
 *
 *   pnpm eval:labels <chapterId>
 *
 * Run this after resolving a chapter in the UI. `groups.regroup` deletes and
 * rebuilds face_groups, which takes `resolved_by` with it — so the labels live
 * in the DB only until the next regroup. On disk they are permanent, and they
 * survive a castId re-run too: rows are keyed by panel index + box, not by
 * `panel_faces.id`, which `replaceForPanel` reassigns on every run.
 */
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { defaultDbPath } from './dbPath'

export interface FaceLabel {
  panelIndex: number
  box: [number, number, number, number]
  /** Cast member name, or null for a group the human marked as scenery. */
  label: string | null
}

export function labelFileFor(seriesSlug: string, chapterNumber: number): string {
  return path.join('tools', 'evals', `${seriesSlug}-ch${chapterNumber}-faces.json`)
}


if (require.main === module) {
  const chapterId = Number(process.argv[2])
  if (!Number.isFinite(chapterId)) {
    console.error('usage: pnpm eval:labels <chapterId> [dbPath]')
    process.exit(1)
  }
  const db = new Database(process.argv[3] ?? defaultDbPath(), { readonly: true })
  const chapter = db
    .prepare('SELECT series_slug AS slug, chapter_number AS n FROM chapters WHERE id = ?')
    .get(chapterId) as { slug: string; n: number } | undefined
  if (!chapter) {
    console.error(`No such chapter: ${chapterId}`)
    process.exit(1)
  }

  const rows = db
    .prepare(
      `SELECT p.panel_index AS panelIndex, f.x1, f.y1, f.x2, f.y2, g.status, m.name
         FROM face_groups g
         JOIN panel_faces f ON f.group_id = g.id
         JOIN panels p ON p.id = f.panel_id
         LEFT JOIN cast_members m ON m.id = g.cast_member_id
        WHERE g.chapter_id = ? AND g.resolved_by = 'human'
        ORDER BY p.panel_index`,
    )
    .all(chapterId) as { panelIndex: number; x1: number; y1: number; x2: number; y2: number; status: string; name: string | null }[]
  db.close()

  if (rows.length === 0) {
    console.error(`Chapter ${chapterId} has no human-resolved groups — resolve them in the UI first.`)
    process.exit(1)
  }

  const labels: FaceLabel[] = rows.map((r) => ({
    panelIndex: r.panelIndex,
    box: [r.x1, r.y1, r.x2, r.y2],
    label: r.status === 'named' ? r.name : null,
  }))
  const out = labelFileFor(chapter.slug, chapter.n)
  fs.writeFileSync(out, JSON.stringify({ series: chapter.slug, chapter: chapter.n, chapterId, labels }, null, 1))

  const named = labels.filter((l) => l.label).length
  console.log(`${out}: ${labels.length} faces (${named} named, ${labels.length - named} scenery)`)
}
