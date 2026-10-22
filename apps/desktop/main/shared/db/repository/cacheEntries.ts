import { eq } from 'drizzle-orm'
import { getDb } from '../connection'
import { cacheEntries, type CacheEntry } from '../schema'

export function upsert(values: CacheEntry): void {
  getDb()
    .insert(cacheEntries)
    .values(values)
    .onConflictDoUpdate({
      target: cacheEntries.relPath,
      set: { kind: values.kind, size: values.size, lastAccessedAtMs: values.lastAccessedAtMs },
    })
    .run()
}

export function remove(relPath: string): void {
  getDb().delete(cacheEntries).where(eq(cacheEntries.relPath, relPath)).run()
}

export function listAll(): CacheEntry[] {
  return getDb().select().from(cacheEntries).all()
}

export function clear(): void {
  getDb().delete(cacheEntries).run()
}
