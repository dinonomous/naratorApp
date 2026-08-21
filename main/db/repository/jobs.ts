import { and, desc, eq, sql } from 'drizzle-orm'
import { getDb } from '../index'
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
 * Python resets a cancelled stage straight back to "pending" (erasing that it
 * was ever cancelled), because `ChapterStage` is one mutable row per stage.
 * Jobs are an append-only log instead, so we keep "cancelled" as its own
 * terminal status — no information lost — and let the resume-scan (Phase 3's
 * `runChapterPipeline`) treat any latest status other than "done" as "needs
 * to (re)run," same effective behavior as Python's reset-to-pending.
 */
export function markCancelled(id: number): Job | undefined {
  return getDb()
    .update(jobs)
    .set({ status: 'cancelled', finishedAt: sql`(current_timestamp)` })
    .where(eq(jobs.id, id))
    .returning()
    .get()
}

export function getLatestJob(
  entityType: Job['entityType'],
  entityId: string,
  type: Job['type'],
): Job | undefined {
  return getDb()
    .select()
    .from(jobs)
    .where(
      and(eq(jobs.entityType, entityType), eq(jobs.entityId, entityId), eq(jobs.type, type)),
    )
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

/** Deletes the execution history for one entity — used when the entity itself is deleted. */
export function deleteByEntity(entityType: Job['entityType'], entityId: string): void {
  getDb()
    .delete(jobs)
    .where(and(eq(jobs.entityType, entityType), eq(jobs.entityId, entityId)))
    .run()
}

/**
 * Latest job per requested type for one entity, in the order given — the
 * equivalent of Python's `chapter_progress()`. Types with no job yet are
 * simply absent from the result, matching how Python treats a missing
 * `ChapterStage` row as "not started."
 */
export function listLatestJobsForEntity(
  entityType: Job['entityType'],
  entityId: string,
  types: Job['type'][],
): Job[] {
  const out: Job[] = []
  for (const type of types) {
    const job = getLatestJob(entityType, entityId, type)
    if (job) out.push(job)
  }
  return out
}
