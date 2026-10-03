import { Hono } from "hono";
import { requireUser } from "../middlewares/auth";
import { listDevices, registerDevice, registerDeviceSchema, removeDevice } from "../services/devices";
import type { AppEnv } from "../config/env";

export const devicesRoute = new Hono<AppEnv>();

devicesRoute.get("/devices", requireUser, async (c) => {
  const devices = await listDevices(c.get("db"), c.get("userId"));
  return c.json({ devices });
});

devicesRoute.post("/devices", requireUser, async (c) => {
  const parsed = registerDeviceSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_body" }, 400);
  // Closed beta: only invited accounts may register a device, and /v1/models needs one.
  if (c.env.BETA_CLOSED === "true" && !["beta", "admin"].includes(c.get("role") ?? "")) {
    return c.json({ error: "beta_invite_required" }, 403);
  }

  const result = await registerDevice(c.get("db"), c.get("userId"), parsed.data);
  if ("error" in result) return c.json(result, 409);
  return c.json({ ok: true }, result.created ? 201 : 200);
});

devicesRoute.delete("/devices/:id", requireUser, async (c) => {
  const result = await removeDevice(c.get("db"), c.get("userId"), c.req.param("id"));
  if (!("error" in result)) return c.json({ ok: true });
  if (!result.retryAfter) return c.json({ error: result.error }, 404);
  c.header("Retry-After", String(Math.ceil((result.retryAfter.getTime() - Date.now()) / 1000)));
  return c.json({ error: result.error, retryAfter: result.retryAfter.toISOString() }, 429);
});
