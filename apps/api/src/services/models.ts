import { and, count, eq, gte, sql } from "drizzle-orm";
import * as schema from "../db/schema";
import type { Db } from "../db";
import type { Env } from "../config/env";
import { compareVersions } from "../utils/version";
import { unwrapModelKey } from "../utils/crypto";

// ponytail: entitlement is "any signed-in, unbanned user" until billing adds a
// plan filter (docs/LICENSING.md §6.5) — requireUser already excludes banned users.
const MODELS_RATE_LIMIT_PER_HOUR = 30;
export const MODELS_RATE_WINDOW_MS = 60 * 60 * 1000;
const DOWNLOAD_FLAG_THRESHOLD = 10;
const DOWNLOAD_FLAG_WINDOW_MS = 24 * 60 * 60 * 1000;

type Caller = { userId: string; deviceId: string };

// The newest active version of each model this app version may run, with its unwrapped key.
// Every served call is audited, and that audit row is also the per-device rate counter.
export async function getManifest(db: Db, env: Env, { userId, deviceId, appVersion }: Caller & { appVersion: string }) {
  const now = new Date();
  const since = new Date(now.getTime() - MODELS_RATE_WINDOW_MS);
  // userId first: (user_id, kind, at) is the index; device_id alone would scan the whole audit log.
  const [{ n: recentFetches }] = await db
    .select({ n: count() })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.userId, userId),
        eq(schema.auditLog.deviceId, deviceId),
        eq(schema.auditLog.kind, "models_fetched"),
        gte(schema.auditLog.at, since),
      ),
    );
  if (recentFetches >= MODELS_RATE_LIMIT_PER_HOUR) {
    await db.insert(schema.auditLog).values({ id: crypto.randomUUID(), userId, deviceId, kind: "models_rate_limited", at: now });
    return { error: "rate_limited" } as const;
  }
  await db.insert(schema.auditLog).values({ id: crypto.randomUUID(), userId, deviceId, kind: "models_fetched", at: now });

  if (compareVersions(appVersion, env.MIN_APP_VERSION) < 0) return { updateRequired: true } as const;

  const rows = await db.select().from(schema.modelVersions).where(eq(schema.modelVersions.active, true));
  const newest = new Map<string, (typeof rows)[number]>();
  for (const row of rows) {
    if (compareVersions(appVersion, row.minAppVersion) < 0) continue; // this app is too old for this row
    const current = newest.get(row.name);
    if (!current || compareVersions(row.version, current.version) > 0) newest.set(row.name, row);
  }

  const models = await Promise.all(
    [...newest.values()].map(async (row) => ({
      name: row.name,
      version: row.version,
      file: row.file,
      url: row.r2Key ? `${env.API_ORIGIN}/v1/models/${row.name}/${row.version}/blob` : row.url!,
      sha256: row.sha256,
      size: row.size,
      encrypted: row.encrypted,
      ...(row.encrypted && row.wrappedKey ? { key: await unwrapModelKey(row.wrappedKey, env.MODEL_KEY_MASTER) } : {}),
    })),
  );
  return { models } as const;
}

// A deactivated version is withdrawn: no key is issued for it, and no bytes either.
export async function findDownloadableVersion(db: Db, name: string, version: string) {
  const [row] = await db
    .select()
    .from(schema.modelVersions)
    .where(and(eq(schema.modelVersions.name, name), eq(schema.modelVersions.version, version)))
    .limit(1);
  return row && row.r2Key && row.active ? { ...row, r2Key: row.r2Key } : undefined;
}

// Heavy use is flagged, never blocked (docs/LICENSING.md "Download security").
export async function recordDownload(
  db: Db,
  { userId, deviceId, name, version, rangeStart }: Caller & { name: string; version: string; rangeStart: number },
) {
  const now = new Date();
  await db.insert(schema.auditLog).values({
    id: crypto.randomUUID(),
    userId,
    deviceId,
    kind: "model_download",
    at: now,
    meta: { name, version, rangeStart },
  });

  const since = new Date(now.getTime() - DOWNLOAD_FLAG_WINDOW_MS);
  const [{ n: recentDownloads }] = await db
    .select({ n: count() })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.userId, userId),
        eq(schema.auditLog.deviceId, deviceId),
        eq(schema.auditLog.kind, "model_download"),
        gte(schema.auditLog.at, since),
        sql`json_extract(${schema.auditLog.meta}, '$.name') = ${name}`,
      ),
    );
  if (recentDownloads > DOWNLOAD_FLAG_THRESHOLD) {
    await db.insert(schema.auditLog).values({
      id: crypto.randomUUID(),
      userId,
      deviceId,
      kind: "model_download_flag",
      at: now,
      meta: { name, count: recentDownloads },
    });
  }
}
