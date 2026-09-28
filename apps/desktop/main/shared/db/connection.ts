import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3'
import type * as schema from './schema'

/**
 * Holds the Drizzle handle every repository queries through.
 *
 * Deliberately separate from `index.ts`: that file imports `electron` and calls
 * `app.getPath()` at module load, so anything reaching it — every repository,
 * and therefore anything importing one — could only ever run inside Electron.
 * This module imports nothing but types, which is what lets `tools/checks/db.check.ts`
 * point the repositories at a throwaway in-memory database and test the real
 * SQL under plain node.
 *
 * `initDatabase()` (index.ts) is what sets this in the app.
 */
export type AppDatabase = BetterSQLite3Database<typeof schema>

let db: AppDatabase | null = null

export function setDb(next: AppDatabase): void {
  db = next
}

export function getDb(): AppDatabase {
  if (!db) throw new Error('Database not initialized — call initDatabase() first')
  return db
}
