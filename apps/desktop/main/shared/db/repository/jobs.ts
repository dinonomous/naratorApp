import { and, desc, eq, inArray, or, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { jobs, type Job, type NewJob } from '../schema'

export function createJob(values: NewJob): Job {
  return getDb().insert(jobs).values(values).returning().get()
}

export function markRunning(id: number): Job | undefined {
  return getDb()
    .update(jobs)
    .set({ status: 'running', startedAt: sql`(current_timestamp)`, error: null })
    .where(eq(jobs.id, id))
    .returning()
    .get()
}

export function markDone(id: number): Job | undefined {
  return getDb()
    .update(jobs)
    .set({ status: 'done', finishedAt: sql`(current_timestamp)` })
    .where(eq(jobs.id, id))
    .returning()
    .get()
}

export function markFailed(id: number, error: string): Job | undefined {
  return getDb()
    .update(jobs)
    .set({ status: 'failed', error, finishedAt: sql`(current_timestamp)` })
    .where(eq(jobs.id, id))
    .returning()
    .get()
}

/**
 * Jobs are an append-only log, so "cancelled" stays as its own terminal status
 * rather than being reset to pending. `runChapterPipeline`'s resume-scan treats
 * any latest status other than "done" as "needs to (re)run".
 */
export function markCancelled(id: number): Job | undefined {
  return getDb()
    .update(jobs)
    .set({ status: 'cancelled', finishedAt: sql`(current_timestamp)` })
    .where(eq(jobs.id, id))
    .returning()
    .get()
}

/**
 * Fails every job still marked `running`, and returns how many were reclaimed.
 *
 * A run only ever lives in `jobRunner`'s in-memory map, so nothing can resume a
 * row once the process that owned it is gone — a row left `running` at startup
 * is orphaned by definition (nextron restarting the main process on save, a
 * crash, a hard kill). Left alone it is permanent: `listLatestJobsForEntity`
 * reads the newest row per stage, so a stale `running` makes the chapter page
 * show a frozen "Running / 0 of ?" bar forever, and the Activity page count
 * every dead run as live.
 *
 * Terminal-and-visible beats silently pending: the user sees the stage failed
 * and can re-run it, and the resume scan already treats any non-`done` latest
 * status as "needs to run", so this costs no extra work on the next run.
 */
export function reclaimOrphanedRunningJobs(): number {
  const reclaimed = getDb()
    .update(jobs)
    .set({
      status: 'failed',
      error: 'Interrupted — the app stopped while this stage was running.',
      finishedAt: sql`(current_timestamp)`,
    })
    .where(eq(jobs.status, 'running'))
    .returning()
    .all()
  return reclaimed.length
}

export function getLatestJob(entityType: Job['entityType'], entityId: string, type: Job['type']): Job | undefined {
  return getDb()
    .select()
    .from(jobs)
    .where(and(eq(jobs.entityType, entityType), eq(jobs.entityId, entityId), eq(jobs.type, type)))
    .orderBy(desc(jobs.id))
    .limit(1)
    .get()
}

/**
 * Newest-first slice of the whole append-only log, across every entity — the
 * Activity page's feed. `jobs.id` is autoincrement, so ordering by it is the
 * insertion order without depending on timestamp resolution.
 */
export function listRecentJobs(limit: number): Job[] {
  return getDb().select().from(jobs).orderBy(desc(jobs.id)).limit(limit).all()
}

/** Newest-first jobs of one series (series/chapter/panel entities), filtered before the limit. */
export function listRecentJobsForSeries(seriesSlug: string, limit: number): Job[] {
  const chapterIds = sql`select cast(id as text) from chapters where series_slug = ${seriesSlug}`
  const panelIds = sql`select cast(p.id as text) from panels p join chapters c on c.id = p.chapter_id where c.series_slug = ${seriesSlug}`
  return getDb()
    .select()
    .from(jobs)
    .where(
      or(
        and(eq(jobs.entityType, 'series'), eq(jobs.entityId, seriesSlug)),
        and(eq(jobs.entityType, 'chapter'), sql`${jobs.entityId} in (${chapterIds})`),
        and(eq(jobs.entityType, 'panel'), sql`${jobs.entityId} in (${panelIds})`),
      ),
    )
    .orderBy(desc(jobs.id))
    .limit(limit)
    .all()
}

/** Deletes the execution history for one entity — used when the entity itself is deleted. */
export function deleteByEntity(entityType: Job['entityType'], entityId: string): void {
  getDb()
    .delete(jobs)
    .where(and(eq(jobs.entityType, entityType), eq(jobs.entityId, entityId)))
    .run()
}

/**
 * Latest job per requested type for one entity, in the order given. A type
 * with no job yet is absent from the result, meaning "not started".
 */
/**
 * The newest row per (entity, type) across many entities, in one statement —
 * `listLatestJobsForEntity` per chapter was a query per stage per row.
 */
export function listLatestJobsForEntities(entityType: Job['entityType'], entityIds: string[], types: Job['type'][]): Job[] {
  if (entityIds.length === 0 || types.length === 0) return []
  const db = getDb()
  const latest = db
    .select({ id: sql<number>`max(${jobs.id})` })
    .from(jobs)
    .where(and(eq(jobs.entityType, entityType), inArray(jobs.entityId, entityIds), inArray(jobs.type, types)))
    .groupBy(jobs.entityId, jobs.type)
  return db.select().from(jobs).where(inArray(jobs.id, latest)).all()
}

export function listLatestJobsForEntity(entityType: Job['entityType'], entityId: string, types: Job['type'][]): Job[] {
  const out: Job[] = []
  for (const type of types) {
    const job = getLatestJob(entityType, entityId, type)
    if (job) out.push(job)
  }
  return out
}
