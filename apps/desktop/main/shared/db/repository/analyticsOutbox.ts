import { randomUUID } from 'node:crypto'
import { asc, inArray, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { analyticsOutbox, type AnalyticsOutboxRow } from '../schema'

const CAP = 10_000

/** Queues one event. Also trims the table to the newest CAP rows, so an offline stretch loses the oldest events instead of growing app.db without bound. */
export function enqueue(name: string, props?: Record<string, unknown>): void {
  const db = getDb()
  db.insert(analyticsOutbox)
    .values({ id: randomUUID(), name, props: props ? JSON.stringify(props) : null, clientTs: Date.now() })
    .run()

  const { n } = db
    .select({ n: sql<number>`count(*)` })
    .from(analyticsOutbox)
    .get()!
  if (n > CAP) {
    const stale = db
      .select({ id: analyticsOutbox.id })
      .from(analyticsOutbox)
      .orderBy(asc(analyticsOutbox.clientTs))
      .limit(n - CAP)
      .all()
    db.delete(analyticsOutbox)
      .where(
        inArray(
          analyticsOutbox.id,
          stale.map((r) => r.id),
        ),
      )
      .run()
  }
}

/** Oldest first, so a flush drains in the order events were queued. */
export function takeBatch(limit: number): AnalyticsOutboxRow[] {
  return getDb().select().from(analyticsOutbox).orderBy(asc(analyticsOutbox.clientTs)).limit(limit).all()
}

export function deleteIds(ids: string[]): void {
  if (ids.length === 0) return
  getDb().delete(analyticsOutbox).where(inArray(analyticsOutbox.id, ids)).run()
}
