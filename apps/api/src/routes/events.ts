import { Hono } from "hono";
import { z } from "zod";
import * as schema from "../db/schema";
import { requireDevice, requireUser } from "../middleware";
import type { Env } from "../env.d.ts";
import type { Variables } from "../middleware";

export const eventsRoute = new Hono<{ Bindings: Env; Variables: Variables }>();

const MAX_EVENTS_PER_BATCH = 200;
const MAX_EVENT_PROPS_BYTES = 8 * 1024;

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
const batchSchema = z.array(eventSchema).max(MAX_EVENTS_PER_BATCH);

eventsRoute.post("/events", requireUser, requireDevice, async (c) => {
  const parsed = batchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_body" }, 400);
  if (parsed.data.length === 0) return c.json({ ok: true, inserted: 0 });

  const db = c.get("db");
  const userId = c.get("userId");
  const deviceId = c.req.header("x-device-id")!;
  const receivedAt = new Date();

  await db
    .insert(schema.events)
    .values(
      parsed.data.map((event) => ({
        id: event.id,
        userId,
        deviceId,
        name: event.name,
        props: event.props ?? null,
        clientTs: event.clientTs,
        receivedAt,
      })),
    )
    .onConflictDoNothing();

  return c.json({ ok: true, inserted: parsed.data.length });
});
