import { desc, eq, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { shorts, type NewShort, type Short } from '../schema'

export function listShortsBySeries(seriesSlug: string): Short[] {
  return getDb().select().from(shorts).where(eq(shorts.seriesSlug, seriesSlug)).orderBy(desc(shorts.id)).all()
}

export function getShort(id: number): Short | undefined {
  return getDb().select().from(shorts).where(eq(shorts.id, id)).get()
}

export function createShort(values: NewShort): Short {
  return getDb().insert(shorts).values(values).returning().get()
}

export function updateShort(id: number, patch: Partial<NewShort>): Short | undefined {
  return getDb()
    .update(shorts)
    .set({ ...patch, updatedAt: sql`(current_timestamp)` })
    .where(eq(shorts.id, id))
    .returning()
    .get()
}

/** Row delete only: whoever deletes a short owns deleting its referenced assets. */
export function deleteShort(id: number): void {
  getDb().delete(shorts).where(eq(shorts.id, id)).run()
}

/** Startup, like chapterRanges' reclaimInterruptedRenders: a render runs in this process, so a quit cut it off. */
export function reclaimInterruptedShortRenders(): number {
  return getDb()
    .update(shorts)
    .set({ status: 'failed', error: 'The app was closed during the render.', updatedAt: sql`(current_timestamp)` })
    .where(eq(shorts.status, 'rendering'))
    .run().changes
}
