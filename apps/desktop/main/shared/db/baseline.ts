import type Database from 'better-sqlite3'
import { readMigrationFiles } from 'drizzle-orm/migrator'

/**
 * The 47 migrations up to 0046 were squashed into one baseline on 2026-10-24, before any tester had
 * installed the app (prod telemetry: only the developer's own devices). This is the `when` of the
 * last one, 0046_rare_wendell_vaughn: a database stamped with it has exactly the baseline's schema.
 */
export const PRE_SQUASH_HEAD = 1792834834500

/**
 * Runs before migrate(). drizzle applies every migration newer than the last one a database recorded,
 * and the baseline is newer than all of the old ones, so on a pre-squash database it would re-run
 * CREATE TABLE and fail. A database at the old head is marked as having the baseline instead; one
 * older than that has no path forward, and is refused with what to do.
 *
 * Delete this, and PRE_SQUASH_HEAD, once no pre-squash build can still be installed.
 */
export function adoptSquashedBaseline(sqlite: Database.Database, migrationsFolder: string): 'fresh' | 'current' | 'adopted' {
  const tracked = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'").get()
  const last = tracked ? (sqlite.prepare('SELECT MAX(created_at) AS at FROM __drizzle_migrations').get() as { at: number | null }).at : null
  if (last == null) return 'fresh'

  const [baseline] = readMigrationFiles({ migrationsFolder })
  if (Number(last) >= baseline.folderMillis) return 'current'
  if (Number(last) !== PRE_SQUASH_HEAD) {
    throw new Error(
      `This database (${sqlite.name}) was made by an older beta build and cannot be upgraded. ` +
        'Quit Narrator and delete app.db in that folder to start a new library.',
    )
  }
  sqlite.prepare('INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)').run(baseline.hash, baseline.folderMillis)
  return 'adopted'
}

/**
 * Migration 0001 drops `artifacts`, and a series' full recap lived only there (plan 24, F-6). Call
 * before migrate(): it reads the latest link per series, and the returned function writes them into
 * `series.full_recap_asset_id` after. That has to happen before the startup sweep, which would
 * otherwise reclaim those videos as unreferenced. Delete with adoptSquashedBaseline.
 */
export function carryFullRecaps(sqlite: Database.Database): () => number {
  const present = sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'artifacts'").get()
  if (!present) return () => 0
  const links = sqlite
    .prepare(
      `SELECT entity_id AS slug, asset_id AS assetId FROM artifacts a
       WHERE role = 'full_recap' AND id = (SELECT MAX(id) FROM artifacts b WHERE b.role = 'full_recap' AND b.entity_id = a.entity_id)`,
    )
    .all() as Array<{ slug: string; assetId: string }>
  return () => {
    const fit = sqlite.prepare(
      `UPDATE series SET full_recap_asset_id = ?
       WHERE slug = ? AND full_recap_asset_id IS NULL AND EXISTS (SELECT 1 FROM assets WHERE id = ?)`,
    )
    return links.reduce((n, link) => n + fit.run(link.assetId, link.slug, link.assetId).changes, 0)
  }
}
