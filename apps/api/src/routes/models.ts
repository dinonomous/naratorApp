import { Hono } from "hono";
import { and, eq, gte, sql } from "drizzle-orm";
import * as schema from "../db/schema";
import { requireDevice, requireUser } from "../middleware";
import type { Env } from "../env.d.ts";
import type { Variables } from "../middleware";

export const modelsRoute = new Hono<{ Bindings: Env; Variables: Variables }>();

// ponytail: entitlement is "any signed-in, unbanned user" until billing adds a
// plan filter (docs/LICENSING.md §6.5) — requireUser already excludes banned users.
const MODELS_RATE_LIMIT_PER_HOUR = 30;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const DOWNLOAD_FLAG_THRESHOLD = 10;
const DOWNLOAD_FLAG_WINDOW_MS = 24 * 60 * 60 * 1000;

function isValidVersion(v: string): boolean {
  return /^\d+(\.\d+)*$/.test(v);
}

// Numeric dot-by-dot compare ("2026.10.1" > "2026.9.1"), not string compare.
function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// AES-256-GCM unwrap under MODEL_KEY_MASTER, base64(iv‖ciphertext‖tag) — the
// same WebCrypto layout apps/desktop/main/ml/modelFormat.ts's wrapKey writes.
// Duplicated rather than imported: that file is Node (touches node:fs) and
// this runs in Workers; the two sides only need to agree on the wire format.
async function unwrapModelKey(wrapped: string, masterB64: string): Promise<string> {
  const master = base64ToBytes(masterB64);
  const raw = base64ToBytes(wrapped);
  const masterKey = await crypto.subtle.importKey("raw", master, "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.subarray(0, 12) }, masterKey, raw.subarray(12));
  return bytesToBase64(new Uint8Array(plaintext));
}

modelsRoute.get("/models", requireUser, requireDevice, async (c) => {
  // requireDevice skips the device check for a cookie session (via !== "bearer"),
  // so this route must refuse it itself — keys must never reach the web app.
  if (c.get("via") !== "bearer") return c.json({ error: "bearer_required" }, 403);

  const appVersion = c.req.header("x-app-version");
  if (!appVersion || !isValidVersion(appVersion)) return c.json({ error: "invalid_app_version" }, 400);

  const db = c.get("db");
  const userId = c.get("userId");
  const deviceId = c.req.header("x-device-id")!; // requireDevice already validated this
  const now = new Date();

  const since = new Date(now.getTime() - RATE_WINDOW_MS);
  const recentFetches = await db
    .select({ id: schema.auditLog.id })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.deviceId, deviceId),
        eq(schema.auditLog.kind, "models_fetched"),
        gte(schema.auditLog.at, since),
      ),
    );
  if (recentFetches.length >= MODELS_RATE_LIMIT_PER_HOUR) {
    await db.insert(schema.auditLog).values({ id: crypto.randomUUID(), userId, deviceId, kind: "models_rate_limited", at: now });
    return c.json({ error: "rate_limited" }, 429);
  }
  await db.insert(schema.auditLog).values({ id: crypto.randomUUID(), userId, deviceId, kind: "models_fetched", at: now });

  if (compareVersions(appVersion, c.env.MIN_APP_VERSION) < 0) {
    return c.json({ minAppVersion: c.env.MIN_APP_VERSION, updateRequired: true });
  }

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
      url: row.r2Key ? `${c.env.API_ORIGIN}/v1/models/${row.name}/${row.version}/blob` : row.url!,
      sha256: row.sha256,
      size: row.size,
      encrypted: row.encrypted,
      ...(row.encrypted && row.wrappedKey ? { key: await unwrapModelKey(row.wrappedKey, c.env.MODEL_KEY_MASTER) } : {}),
    })),
  );

  return c.json({ minAppVersion: c.env.MIN_APP_VERSION, models });
});

function resolveRange(obj: R2ObjectBody): { offset: number; length: number } | null {
  if (!obj.range) return null;
  if ("suffix" in obj.range && obj.range.suffix !== undefined) return { offset: obj.size - obj.range.suffix, length: obj.range.suffix };
  const offset = "offset" in obj.range && obj.range.offset !== undefined ? obj.range.offset : 0;
  const length = "length" in obj.range && obj.range.length !== undefined ? obj.range.length : obj.size - offset;
  return { offset, length };
}

modelsRoute.get("/models/:name/:version/blob", requireUser, requireDevice, async (c) => {
  if (c.get("via") !== "bearer") return c.json({ error: "bearer_required" }, 403);

  const { name, version } = c.req.param();
  const db = c.get("db");
  const userId = c.get("userId");
  const deviceId = c.req.header("x-device-id")!;

  const [row] = await db
    .select()
    .from(schema.modelVersions)
    .where(and(eq(schema.modelVersions.name, name), eq(schema.modelVersions.version, version)))
    .limit(1);
  // A deactivated version is withdrawn: no key is issued for it, and no bytes either.
  if (!row || !row.r2Key || !row.active) return c.json({ error: "not_found" }, 404);

  const rangeHeader = c.req.header("range");
  const obj = await c.env.MODELS.get(row.r2Key, { range: c.req.raw.headers });
  if (!obj) return c.json({ error: "not_found" }, 404);

  const now = new Date();
  const range = rangeHeader ? resolveRange(obj) : null;
  await db.insert(schema.auditLog).values({
    id: crypto.randomUUID(),
    userId,
    deviceId,
    kind: "model_download",
    at: now,
    meta: { name, version, rangeStart: range?.offset ?? 0 },
  });

  // Heavy use is flagged, never blocked (docs/LICENSING.md "Download security").
  const since = new Date(now.getTime() - DOWNLOAD_FLAG_WINDOW_MS);
  const recentDownloads = await db
    .select({ id: schema.auditLog.id })
    .from(schema.auditLog)
    .where(
      and(
        eq(schema.auditLog.deviceId, deviceId),
        eq(schema.auditLog.kind, "model_download"),
        gte(schema.auditLog.at, since),
        sql`json_extract(${schema.auditLog.meta}, '$.name') = ${name}`,
      ),
    );
  if (recentDownloads.length > DOWNLOAD_FLAG_THRESHOLD) {
    await db.insert(schema.auditLog).values({
      id: crypto.randomUUID(),
      userId,
      deviceId,
      kind: "model_download_flag",
      at: now,
      meta: { name, count: recentDownloads.length },
    });
  }

  const headers = new Headers({
    ETag: `"${row.sha256}"`,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store",
  });

  if (range) {
    headers.set("Content-Length", String(range.length));
    headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${row.size}`);
    return new Response(obj.body, { status: 206, headers });
  }

  headers.set("Content-Length", String(row.size));
  return new Response(obj.body, { status: 200, headers });
});
