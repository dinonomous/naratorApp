import { Hono } from "hono";
import { and, eq, gte, isNull } from "drizzle-orm";
import { z } from "zod";
import * as schema from "../db/schema";
import { requireUser } from "../middleware";
import type { Env } from "../env.d.ts";
import type { Variables } from "../middleware";

export const devicesRoute = new Hono<{ Bindings: Env; Variables: Variables }>();

const MAX_UNREVOKED_DEVICES = 2;
const MAX_DEVICE_REMOVALS_PER_WINDOW = 3;
const DEVICE_REMOVAL_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const registerDeviceSchema = z.object({
  id: z.uuid().max(64),
  name: z.string().min(1).max(100),
  platform: z.string().min(1).max(32),
  arch: z.string().min(1).max(32),
  appVersion: z.string().min(1).max(32),
});

async function unrevokedDevices(db: Variables["db"], userId: string) {
  return db
    .select()
    .from(schema.devices)
    .where(and(eq(schema.devices.userId, userId), isNull(schema.devices.revokedAt)));
}

devicesRoute.get("/devices", requireUser, async (c) => {
  const devices = await unrevokedDevices(c.get("db"), c.get("userId"));
  return c.json({ devices });
});

devicesRoute.post("/devices", requireUser, async (c) => {
  const parsed = registerDeviceSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_body" }, 400);
  // Closed beta: only invited accounts may register a device, and /v1/models needs one.
  if (c.env.BETA_CLOSED === "true" && !["beta", "admin"].includes(c.get("role") ?? "")) {
    return c.json({ error: "beta_invite_required" }, 403);
  }
  const { id, name, platform, arch, appVersion } = parsed.data;
  const db = c.get("db");
  const userId = c.get("userId");
  const now = new Date();

  const [existing] = await db.select().from(schema.devices).where(eq(schema.devices.id, id)).limit(1);
  if (existing && existing.userId !== userId) return c.json({ error: "device_id_taken" }, 409);
  if (existing && !existing.revokedAt) {
    await db
      .update(schema.devices)
      .set({ name, platform, arch, appVersion, lastSeen: now })
      .where(eq(schema.devices.id, id));
    return c.json({ ok: true });
  }
  // From here: a new device, or this user's own REVOKED one signing in again. The desktop keeps its
  // device id forever, so returning ok while leaving it revoked would lock that install out for good.

  const devices = await unrevokedDevices(db, userId);
  if (devices.length >= MAX_UNREVOKED_DEVICES) {
    await db.insert(schema.auditLog).values({
      id: crypto.randomUUID(),
      userId,
      deviceId: null,
      kind: "device_limit_hit",
      at: now,
    });
    return c.json({ error: "device_limit", devices }, 409);
  }

  if (existing) {
    await db
      .update(schema.devices)
      .set({ name, platform, arch, appVersion, lastSeen: now, revokedAt: null })
      .where(eq(schema.devices.id, id));
  } else {
    await db.insert(schema.devices).values({
      id,
      userId,
      name,
      platform,
      arch,
      appVersion,
      firstSeen: now,
      lastSeen: now,
    });
  }
  await db.insert(schema.auditLog).values({
    id: crypto.randomUUID(),
    userId,
    deviceId: id,
    kind: "device_added",
    at: now,
  });
  return c.json({ ok: true }, 201);
});

devicesRoute.delete("/devices/:id", requireUser, async (c) => {
  const db = c.get("db");
  const userId = c.get("userId");
  const deviceId = c.req.param("id");

  const [device] = await db.select().from(schema.devices).where(eq(schema.devices.id, deviceId)).limit(1);
  if (!device || device.userId !== userId) return c.json({ error: "not_found" }, 404);

  const since = new Date(Date.now() - DEVICE_REMOVAL_WINDOW_MS);
  const removals = await db
    .select({ at: schema.auditLog.at })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.kind, "device_removed"), gte(schema.auditLog.at, since)))
    .orderBy(schema.auditLog.at);

  if (removals.length >= MAX_DEVICE_REMOVALS_PER_WINDOW) {
    const retryAfter = new Date(removals[0].at.getTime() + DEVICE_REMOVAL_WINDOW_MS);
    return c.json({ error: "swap_limit", retryAfter: retryAfter.toISOString() }, 429);
  }

  const now = new Date();
  await db.update(schema.devices).set({ revokedAt: now }).where(eq(schema.devices.id, deviceId));
  await db.insert(schema.auditLog).values({
    id: crypto.randomUUID(),
    userId,
    deviceId,
    kind: "device_removed",
    at: now,
  });
  return c.json({ ok: true });
});
