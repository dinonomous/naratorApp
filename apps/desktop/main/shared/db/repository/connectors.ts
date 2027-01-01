import { desc, eq, sql } from 'drizzle-orm'
import { getDb } from '../connection'
import { connections, publications, type Connection, type NewConnection, type Publication } from '../schema'

// --- Connections ---------------------------------------------------------------------------------------

export function listConnections(): Connection[] {
  return getDb().select().from(connections).orderBy(desc(connections.id)).all()
}

export function getConnection(id: number): Connection | undefined {
  return getDb().select().from(connections).where(eq(connections.id, id)).get()
}

export function insertConnection(values: NewConnection): Connection {
  return getDb().insert(connections).values(values).returning().get()
}

export function updateConnection(id: number, values: Partial<NewConnection>): Connection | undefined {
  return getDb()
    .update(connections)
    .set({ ...values, updatedAt: sql`(current_timestamp)` })
    .where(eq(connections.id, id))
    .returning()
    .get()
}

export function deleteConnection(id: number): void {
  getDb().delete(connections).where(eq(connections.id, id)).run()
}

/** Credentials are sealed in app_settings under `connectorCredential.<id>` — see features/connectors/vault.ts. */

/** Startup: a capability mid-flight when the app quit can never finish; free its idempotency key for retries. */
export function reclaimInterruptedPublications(): number {
  return getDb()
    .update(publications)
    .set({
      status: 'failed',
      error: 'Interrupted when the app closed. Retry the upload.',
      errorKind: 'network',
      updatedAt: sql`(current_timestamp)`,
    })
    .where(eq(publications.status, 'running'))
    .run().changes
}

// --- Publications --------------------------------------------------------------------------------------

export function findPublicationByKey(idempotencyKey: string): Publication | undefined {
  return getDb().select().from(publications).where(eq(publications.idempotencyKey, idempotencyKey)).get()
}

export function insertPublication(values: { connectionId: number; capability: string; idempotencyKey: string; input: string }): number {
  return getDb().insert(publications).values(values).returning({ id: publications.id }).get().id
}

export function updatePublication(
  id: number,
  values: Partial<Pick<Publication, 'status' | 'result' | 'remoteId' | 'remoteUrl' | 'progress' | 'error' | 'errorKind'>>,
): void {
  getDb()
    .update(publications)
    .set({ ...values, updatedAt: sql`(current_timestamp)` })
    .where(eq(publications.id, id))
    .run()
}

export function listPublications(connectionId?: number): Publication[] {
  const q = getDb().select().from(publications).orderBy(desc(publications.id))
  return connectionId === undefined ? q.all() : q.where(eq(publications.connectionId, connectionId)).all()
}
