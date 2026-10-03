import { and, eq, gt, gte, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import * as schema from "../db/schema";
import type { Db } from "../db";

const MAX_UNREVOKED_DEVICES = 2;
const MAX_DEVICE_REMOVALS_PER_WINDOW = 3;
const DEVICE_REMOVAL_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const COUNTRY_JUMP_WINDOW_MS = 60 * 60 * 1000;

export const registerDeviceSchema = z.object({
  id: z.uuid().max(64),
  name: z.string().min(1).max(100),
  platform: z.string().min(1).max(32),
  arch: z.string().min(1).max(32),
  appVersion: z.string().min(1).max(32),
});
type DeviceInput = z.infer<typeof registerDeviceSchema>;

export function listDevices(db: Db, userId: string) {
  return db
    .select()
    .from(schema.devices)
    .where(and(eq(schema.devices.userId, userId), isNull(schema.devices.revokedAt)));
}

export async function registerDevice(db: Db, userId: string, input: DeviceInput) {
  const { id, name, platform, arch, appVersion } = input;
  const now = new Date();

  const [existing] = await db.select().from(schema.devices).where(eq(schema.devices.id, id)).limit(1);
  if (existing && existing.userId !== userId) return { error: "device_id_taken" } as const;
  if (existing && !existing.revokedAt) {
    await db.update(schema.devices).set({ name, platform, arch, appVersion, lastSeen: now }).where(eq(schema.devices.id, id));
    return { created: false } as const;
  }
  // From here: a new device, or this user's own REVOKED one signing in again. The desktop keeps its
  // device id forever, so returning ok while leaving it revoked would lock that install out for good.

  const devices = await listDevices(db, userId);
  if (devices.length >= MAX_UNREVOKED_DEVICES) {
    await db.insert(schema.auditLog).values({
      id: crypto.randomUUID(),
      userId,
      deviceId: null,
      kind: "device_limit_hit",
      at: now,
    });
    return { error: "device_limit", devices } as const;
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
  return { created: true } as const;
}

export async function removeDevice(db: Db, userId: string, deviceId: string) {
  const [device] = await db.select().from(schema.devices).where(eq(schema.devices.id, deviceId)).limit(1);
  if (!device || device.userId !== userId) return { error: "not_found" } as const;
  // Idempotent: a double click or a retry must not spend a second of the user's swaps.
  if (device.revokedAt) return { ok: true } as const;

  const since = new Date(Date.now() - DEVICE_REMOVAL_WINDOW_MS);
  const removals = await db
    .select({ at: schema.auditLog.at })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.kind, "device_removed"), gte(schema.auditLog.at, since)))
    .orderBy(schema.auditLog.at);

  if (removals.length >= MAX_DEVICE_REMOVALS_PER_WINDOW) {
    return { error: "swap_limit", retryAfter: new Date(removals[0].at.getTime() + DEVICE_REMOVAL_WINDOW_MS) } as const;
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
  return { ok: true } as const;
}

// Run on every bearer request that names a device: is it this user's live device? Also records where it
// was seen, and flags a different country on another of the user's devices within the hour.
export async function checkDevice(
  db: Db,
  { userId, deviceId, ip, country }: { userId: string; deviceId: string; ip: string | null; country: string | null },
): Promise<"ok" | "device_unknown" | "device_revoked"> {
  const [device] = await db.select().from(schema.devices).where(eq(schema.devices.id, deviceId)).limit(1);
  if (!device || device.userId !== userId) return "device_unknown";
  if (device.revokedAt) return "device_revoked";

  const now = new Date();
  if (country) {
    const since = new Date(now.getTime() - COUNTRY_JUMP_WINDOW_MS);
    const [otherCountryDevice] = await db
      .select({ id: schema.devices.id })
      .from(schema.devices)
      .where(
        and(
          eq(schema.devices.userId, userId),
          ne(schema.devices.id, deviceId),
          ne(schema.devices.lastCountry, country),
          gt(schema.devices.lastSeen, since),
          isNull(schema.devices.revokedAt),
        ),
      )
      .limit(1);
    if (otherCountryDevice) {
      await db.insert(schema.auditLog).values({
        id: crypto.randomUUID(),
        userId,
        deviceId,
        kind: "country_jump",
        ip,
        country,
        at: now,
      });
    }
  }

  await db.update(schema.devices).set({ lastSeen: now, lastIp: ip, lastCountry: country }).where(eq(schema.devices.id, deviceId));
  return "ok";
}
