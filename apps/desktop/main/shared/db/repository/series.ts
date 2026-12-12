import { eq, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { series, seriesJobs, type NewSeries, type Series } from '../schema'

export function insertSeries(values: NewSeries): Series {
  return getDb().insert(series).values(values).returning().get()
}

export function getSeries(slug: string): Series | undefined {
  return getDb().select().from(series).where(eq(series.slug, slug)).get()
}

/** Startup: a recap still 'rendering' was cut off by a quit or crash (it runs in this process), so it can never finish. */
export function reclaimInterruptedRecaps(): number {
  return getDb().update(series).set({ fullRecapStatus: 'failed' }).where(eq(series.fullRecapStatus, 'rendering')).run().changes
}

export function listSeries(): Series[] {
  return getDb().select().from(series).all()
}

export function updateSeries(slug: string, values: Partial<Omit<NewSeries, 'slug'>>): Series | undefined {
  return getDb()
    .update(series)
    .set({ ...values, updatedAt: sql`(current_timestamp)` })
    .where(eq(series.slug, slug))
    .returning()
    .get()
}

/**
 * Row delete only. Every child row and asset must already be gone — see
 * `series.remove`, which is the only intended caller.
 */
export function deleteSeries(slug: string): void {
  getDb().delete(seriesJobs).where(eq(seriesJobs.seriesSlug, slug)).run()
  getDb().delete(series).where(eq(series.slug, slug)).run()
}
