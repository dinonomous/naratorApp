import { z } from "zod";
import * as schema from "../db/schema";
import type { Db } from "../db";

const MAX_EVENTS_PER_BATCH = 200;
const MAX_EVENT_PROPS_BYTES = 8 * 1024;
// D1 caps a statement at 100 bound parameters (local workerd doesn't enforce it): 7 columns x 14 rows = 98.
const ROWS_PER_INSERT = 14;

const propsByteSize = (props: unknown) => new TextEncoder().encode(JSON.stringify(props ?? {})).length;

const eventSchema = z.object({
  id: z.uuid().max(64),
  name: z.string().min(1).max(64),
  props: z
    .record(z.string(), z.unknown())
    .optional()
    .refine((props) => propsByteSize(props) <= MAX_EVENT_PROPS_BYTES, {
      message: `props must be at most ${MAX_EVENT_PROPS_BYTES} bytes of JSON`,
    }),
  clientTs: z.coerce.date(),
});
export const eventBatchSchema = z.array(eventSchema).max(MAX_EVENTS_PER_BATCH);

// Client-generated ids + onConflictDoNothing make a retried batch a no-op. One db.batch runs every
// chunk in a single transaction.
export async function storeEvents(db: Db, userId: string, deviceId: string, events: z.infer<typeof eventBatchSchema>) {
  if (events.length === 0) return;
  const receivedAt = new Date();
  const rows = events.map((event) => ({
    id: event.id,
    userId,
    deviceId,
    name: event.name,
    props: event.props ?? null,
    clientTs: event.clientTs,
    receivedAt,
  }));
  const inserts = [];
  for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
    inserts.push(
      db
        .insert(schema.events)
        .values(rows.slice(i, i + ROWS_PER_INSERT))
        .onConflictDoNothing(),
    );
  }
  await db.batch(inserts as [(typeof inserts)[number], ...typeof inserts]);
}
