import path from 'path'
import { app } from 'electron'
import Database from 'better-sqlite3'
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import { adoptSquashedBaseline, carryFullRecaps } from './baseline'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import * as schema from './schema'
import { getDb, setDb } from './connection'

/** Re-exported so `~/shared/db` stays the app-facing entry point. Repositories
 * import it from `./connection` directly, which is electron-free. */
export { getDb }

let db: BetterSQLite3Database<typeof schema> | null = null

/** Migrations are generated into `drizzle/` and shipped via electron-builder's
 * `extraResources`, so the folder resolves differently in dev vs a packaged app. */
export function getMigrationsFolder(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'drizzle') : path.join(app.getAppPath(), 'drizzle')
}

/**
 * Opens the SQLite database (in the per-user `userData` directory so it is
 * writable and persists across updates), wires up Drizzle, and applies any
 * pending migrations. Call once, after `app.whenReady()`.
 */
export function initDatabase(): BetterSQLite3Database<typeof schema> {
  if (db) return db

  const file = path.join(app.getPath('userData'), 'app.db')
  const sqlite = new Database(file)
  sqlite.pragma('journal_mode = WAL')

  db = drizzle(sqlite, { schema })
  setDb(db)

  const migrationsFolder = getMigrationsFolder()

  // FKs stay OFF across `migrate()` and only go ON after. Drizzle emits a
  // create-copy-drop-rename rebuild for any SQLite column drop/alter, prefixed
  // with its own `PRAGMA foreign_keys=OFF` — but it runs every migration inside
  // BEGIN/COMMIT, and that pragma is a documented no-op inside a transaction.
  // With FKs enforced, the rebuild's `DROP TABLE panels` fails on the child
  // rows in vision_results/narration_results/audio_results and
  // rolls back the whole startup. Toggling here is outside the transaction, so
  // it actually takes effect.
  sqlite.pragma('foreign_keys = OFF')
  if (adoptSquashedBaseline(sqlite, migrationsFolder) === 'adopted') console.info('[db] pre-squash database adopted onto the baseline')
  const fitFullRecaps = carryFullRecaps(sqlite)
  migrate(db, { migrationsFolder })
  const carried = fitFullRecaps()
  if (carried) console.info(`[db] carried ${carried} full recap(s) over from the dropped artifacts table`)
  sqlite.pragma('foreign_keys = ON')
  console.info('[db] migrations applied')
  // A rebuild ran with FKs off, so nothing stopped it leaving orphans; this is the one place to see them.
  const orphans = sqlite.pragma('foreign_key_check') as Array<{ table: string; parent: string }>
  if (orphans.length) {
    const byTable = Object.entries(Object.groupBy(orphans, (o) => `${o.table}->${o.parent}`)).map(([k, v]) => `${k}: ${v!.length}`)
    console.warn(`[db] ${orphans.length} row(s) violate a foreign key after migrating (${byTable.join(', ')})`)
  }

  return db
}
