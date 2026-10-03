import { Hono } from "hono";
import { requireUser } from "../middlewares/auth";
import { requireDevice } from "../middlewares/device";
import { eventBatchSchema, storeEvents } from "../services/events";
import type { AppEnv } from "../config/env";

export const eventsRoute = new Hono<AppEnv>();

eventsRoute.post("/events", requireUser, requireDevice, async (c) => {
  const parsed = eventBatchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_body" }, 400);

  await storeEvents(c.get("db"), c.get("userId"), c.req.header("x-device-id")!, parsed.data);
  return c.json({ ok: true, inserted: parsed.data.length });
});
