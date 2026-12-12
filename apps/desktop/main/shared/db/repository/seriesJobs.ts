import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { seriesJobs, type NewSeriesJob, type SeriesJob } from '../schema'

const OPEN = ['planned', 'running', 'paused'] as const

/** The series' one non-finished job, if any. */
export function getOpenSeriesJob(seriesSlug: string): SeriesJob | undefined {
  return getDb()
    .select()
    .from(seriesJobs)
    .where(and(eq(seriesJobs.seriesSlug, seriesSlug), inArray(seriesJobs.state, [...OPEN])))
    .get()
}

/** The open job, else the newest finished one: what a status view shows. */
export function getLatestSeriesJob(seriesSlug: string): SeriesJob | undefined {
  return (
    getOpenSeriesJob(seriesSlug) ??
    getDb().select().from(seriesJobs).where(eq(seriesJobs.seriesSlug, seriesSlug)).orderBy(desc(seriesJobs.id)).limit(1).get()
  )
}

/** Throws when the series already has an open job: one per series. */
export function insertSeriesJob(values: NewSeriesJob): SeriesJob {
  if (getOpenSeriesJob(values.seriesSlug)) throw new Error(`${values.seriesSlug} already has a series job that is not finished`)
  return getDb().insert(seriesJobs).values(values).returning().get()
}

export function updateSeriesJob(
  id: number,
  values: Partial<Pick<NewSeriesJob, 'state' | 'pausedReason' | 'policy'>>,
): SeriesJob | undefined {
  return getDb()
    .update(seriesJobs)
    .set({ ...values, updatedAt: sql`(current_timestamp)` })
    .where(eq(seriesJobs.id, id))
    .returning()
    .get()
}

/** Startup: the jobs to resume. */
export function listRunningSeriesJobs(): SeriesJob[] {
  return getDb().select().from(seriesJobs).where(eq(seriesJobs.state, 'running')).all()
}
