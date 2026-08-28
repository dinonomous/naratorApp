import { eq, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { series, type NewSeries, type Series } from '../schema'

export function insertSeries(values: NewSeries): Series {
  return getDb().insert(series).values(values).returning().get()
}

export function getSeries(slug: string): Series | undefined {
  return getDb().select().from(series).where(eq(series.slug, slug)).get()
}

export function listSeries(): Series[] {
  return getDb().select().from(series).all()
}

export function updateSeries(
  slug: string,
  values: Partial<Omit<NewSeries, 'slug'>>,
): Series | undefined {
  return getDb()
    .update(series)
    .set({ ...values, updatedAt: sql`(current_timestamp)` })
    .where(eq(series.slug, slug))
    .returning()
    .get()
}
