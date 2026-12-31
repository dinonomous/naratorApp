import { and, asc, desc, eq, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { connectorCache, connectorSyncs, publishDefaults, seriesPlaylists, uploadJobs, type NewUploadJob, type UploadJob } from '../schema'

// --- Connector cache ------------------------------------------------------------------------------------

export interface CacheRow {
  remoteId: string
  data: string
  fetchedAt: string
}

export function listCache(connectionId: number, resource: string): CacheRow[] {
  return getDb()
    .select({ remoteId: connectorCache.remoteId, data: connectorCache.data, fetchedAt: connectorCache.fetchedAt })
    .from(connectorCache)
    .where(and(eq(connectorCache.connectionId, connectionId), eq(connectorCache.resource, resource)))
    .orderBy(asc(connectorCache.id))
    .all()
}

/** Replace one resource's cached rows atomically, then stamp the sync time. */
export function replaceCache(
  connectionId: number,
  connectorId: string,
  resource: string,
  rows: Array<{ id: string; data: string }>,
  syncedAt: string,
): void {
  const db = getDb()
  db.transaction((tx) => {
    tx.delete(connectorCache)
      .where(and(eq(connectorCache.connectionId, connectionId), eq(connectorCache.resource, resource)))
      .run()
    for (const row of rows) {
      tx.insert(connectorCache)
        .values({
          connectionId,
          connectorId,
          resource,
          remoteId: row.id,
          data: row.data,
        })
        .run()
    }
    tx.insert(connectorSyncs)
      .values({ connectionId, resource, syncedAt, error: null })
      .onConflictDoUpdate({
        target: [connectorSyncs.connectionId, connectorSyncs.resource],
        set: { syncedAt, error: null },
      })
      .run()
  })
}

export function getSync(connectionId: number, resource: string): { syncedAt: string | null; error: string | null } | undefined {
  return getDb()
    .select({ syncedAt: connectorSyncs.syncedAt, error: connectorSyncs.error })
    .from(connectorSyncs)
    .where(and(eq(connectorSyncs.connectionId, connectionId), eq(connectorSyncs.resource, resource)))
    .get()
}

export function setSyncError(connectionId: number, resource: string, error: string): void {
  getDb()
    .insert(connectorSyncs)
    .values({ connectionId, resource, syncedAt: null, error })
    .onConflictDoUpdate({
      target: [connectorSyncs.connectionId, connectorSyncs.resource],
      set: { error },
    })
    .run()
}

/** Drop sync stamps so the next read refreshes from the platform. */
export function invalidateSyncs(connectionId: number, resource?: string): void {
  if (resource) {
    getDb()
      .delete(connectorSyncs)
      .where(and(eq(connectorSyncs.connectionId, connectionId), eq(connectorSyncs.resource, resource)))
      .run()
  } else {
    getDb().delete(connectorSyncs).where(eq(connectorSyncs.connectionId, connectionId)).run()
  }
}

// --- Series <-> playlist links ---------------------------------------------------------------------------

export function listPlaylistLinks(connectionId?: number) {
  const q = getDb().select().from(seriesPlaylists).orderBy(desc(seriesPlaylists.id))
  return connectionId === undefined ? q.all() : q.where(eq(seriesPlaylists.connectionId, connectionId)).all()
}

export function linkPlaylist(values: { seriesSlug: string; connectionId: number; playlistId: string; role?: string | null }): void {
  getDb().insert(seriesPlaylists).values(values).onConflictDoNothing().run()
}

export function unlinkPlaylist(seriesSlug: string, connectionId: number, playlistId: string): void {
  getDb()
    .delete(seriesPlaylists)
    .where(
      and(
        eq(seriesPlaylists.seriesSlug, seriesSlug),
        eq(seriesPlaylists.connectionId, connectionId),
        eq(seriesPlaylists.playlistId, playlistId),
      ),
    )
    .run()
}

// --- Publish defaults ------------------------------------------------------------------------------------

export type PublishDefaultsRow = typeof publishDefaults.$inferSelect

export function getPublishDefaults(seriesSlug: string, kind: string): PublishDefaultsRow | undefined {
  return getDb()
    .select()
    .from(publishDefaults)
    .where(and(eq(publishDefaults.seriesSlug, seriesSlug), eq(publishDefaults.kind, kind)))
    .get()
}

export function setPublishDefaults(seriesSlug: string, kind: string, values: Partial<typeof publishDefaults.$inferInsert>): void {
  getDb()
    .insert(publishDefaults)
    .values({ seriesSlug, kind, ...values })
    .onConflictDoUpdate({
      target: [publishDefaults.seriesSlug, publishDefaults.kind],
      set: { ...values, updatedAt: sql`(current_timestamp)` },
    })
    .run()
}

// --- Upload jobs -----------------------------------------------------------------------------------------

export function insertUploadJob(values: NewUploadJob): UploadJob {
  return getDb().insert(uploadJobs).values(values).returning().get()
}

export function getUploadJob(id: number): UploadJob | undefined {
  return getDb().select().from(uploadJobs).where(eq(uploadJobs.id, id)).get()
}

export function listUploadJobs(connectionId?: number): UploadJob[] {
  const q = getDb().select().from(uploadJobs).orderBy(desc(uploadJobs.id))
  return connectionId === undefined ? q.all() : q.where(eq(uploadJobs.connectionId, connectionId)).all()
}

export function updateUploadJob(id: number, patch: Partial<NewUploadJob>): UploadJob | undefined {
  return getDb()
    .update(uploadJobs)
    .set({ ...patch, updatedAt: sql`(current_timestamp)` })
    .where(eq(uploadJobs.id, id))
    .returning()
    .get()
}

export function deleteUploadJob(id: number): void {
  getDb().delete(uploadJobs).where(eq(uploadJobs.id, id)).run()
}

export function nextQueuedUploadJob(): UploadJob | undefined {
  return getDb().select().from(uploadJobs).where(eq(uploadJobs.status, 'queued')).orderBy(asc(uploadJobs.id)).limit(1).get()
}

/** Startup: an upload mid-flight when the app quit cannot finish; mark it retryable. */
export function reclaimInterruptedUploads(): number {
  return getDb()
    .update(uploadJobs)
    .set({
      status: 'failed',
      error: 'Interrupted when the app closed. Retry the upload.',
      errorKind: 'network',
      updatedAt: sql`(current_timestamp)`,
    })
    .where(eq(uploadJobs.status, 'uploading'))
    .run().changes
}
