import { eq, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { seriesSyncs, type SeriesSync } from '../schema'

/** Update-check state per series (features/library/syncSeries.ts). */

export function getSeriesSync(seriesSlug: string): SeriesSync | undefined {
  return getDb().select().from(seriesSyncs).where(eq(seriesSyncs.seriesSlug, seriesSlug)).get()
}

export function listSeriesSyncs(): SeriesSync[] {
  return getDb().select().from(seriesSyncs).all()
}

export function setSeriesWatched(seriesSlug: string, watched: boolean): SeriesSync {
  return getDb()
    .insert(seriesSyncs)
    .values({ seriesSlug, watched })
    .onConflictDoUpdate({
      target: seriesSyncs.seriesSlug,
      set: { watched, updatedAt: sql`(current_timestamp)` },
    })
    .returning()
    .get()
}

export function recordSyncSuccess(seriesSlug: string, values: { atMs: number; lastSeenChapter: number | null }): SeriesSync {
  const row = {
    lastCheckedAtMs: values.atMs,
    lastSuccessAtMs: values.atMs,
    lastError: null,
    failCount: 0,
    lastSeenChapter: values.lastSeenChapter,
  }
  return getDb()
    .insert(seriesSyncs)
    .values({ seriesSlug, ...row })
    .onConflictDoUpdate({ target: seriesSyncs.seriesSlug, set: { ...row, updatedAt: sql`(current_timestamp)` } })
    .returning()
    .get()
}

export function recordSyncFailure(seriesSlug: string, values: { atMs: number; error: string }): SeriesSync {
  return getDb()
    .insert(seriesSyncs)
    .values({ seriesSlug, lastCheckedAtMs: values.atMs, lastError: values.error, failCount: 1 })
    .onConflictDoUpdate({
      target: seriesSyncs.seriesSlug,
      set: {
        lastCheckedAtMs: values.atMs,
        lastError: values.error,
        failCount: sql`${seriesSyncs.failCount} + 1`,
        updatedAt: sql`(current_timestamp)`,
      },
    })
    .returning()
    .get()
}
