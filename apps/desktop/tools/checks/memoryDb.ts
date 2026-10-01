// Shared by the checks that need the REAL repositories on a real in-memory SQLite: the actual migrations, FKs on
// as in production. Not a check itself (no `.check.` in the name), so `pnpm check` compiles but never runs it.
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import * as schema from '../../main/shared/db/schema'
import { setDb } from '../../main/shared/db/connection'

/** Walks up from the compiled location to the repo's `drizzle/` (the compiled output nests under node_modules/.cache). */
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

export function openMemoryDb() {
  const sqlite = new Database(':memory:')
  const db = drizzle(sqlite, { schema })
  setDb(db)
  migrate(db, { migrationsFolder: findMigrationsFolder() })
  sqlite.pragma('foreign_keys = ON')
  return { sqlite, db }
}
