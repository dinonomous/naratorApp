import { createMiddleware } from "hono/factory";
import type { Context, Next } from "hono";
import {
  createLocalJWKSet,
  errors,
  jwtVerify,
  type JSONWebKeySet,
  type JWTVerifyGetKey,
  type JWTVerifyOptions,
} from "jose";
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "./db/schema";
import { createAuth, type Auth } from "./auth";
import type { Env } from "./env.d.ts";

export type Variables = {
  db: DrizzleD1Database<typeof schema>;
  userId: string;
  role: string | undefined;
  via: "bearer" | "cookie";
};

type AppEnv = { Bindings: Env; Variables: Variables };

const JWKS_CACHE_MS = 10 * 60 * 1000;
let cachedJwks: { keySet: JWTVerifyGetKey; cachedAt: number } | undefined;

// Fetches the raw JWKS; overridden in tests (test/helpers.ts) to skip the real Google/PKCE/consent flow.
let fetchJwks: (auth: Auth) => Promise<JSONWebKeySet> = (auth) => auth.api.getJwks();
export function __setJwksFetcherForTests(fn: typeof fetchJwks | undefined) {
  fetchJwks = fn ?? ((auth) => auth.api.getJwks());
  cachedJwks = undefined;
  lastForcedAt = 0;
}

// Throttled by time since the last FORCED refetch (not cache age) so a forged kid can't buy an unauthenticated D1 read per request.
const FORCED_REFETCH_MIN_MS = 60 * 1000;
let lastForcedAt = 0;

async function getJwks(auth: Auth, forceRefresh = false): Promise<JWTVerifyGetKey> {
  if (forceRefresh) {
    if (cachedJwks && Date.now() - lastForcedAt < FORCED_REFETCH_MIN_MS) return cachedJwks.keySet;
    lastForcedAt = Date.now();
  } else if (cachedJwks && Date.now() - cachedJwks.cachedAt < JWKS_CACHE_MS) {
    return cachedJwks.keySet;
  }
  const { keys } = await fetchJwks(auth);
  const keySet = createLocalJWKSet({ keys });
  cachedJwks = { keySet, cachedAt: Date.now() };
  return keySet;
}

// Must match better-auth's basePath in src/auth.ts — it's the issuer's `iss` prefix.
const AUTH_BASE_PATH = "/api/auth";

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const db = drizzle(c.env.DB, { schema });
  c.set("db", db);
  const auth = createAuth(c.env);

  const authHeader = c.req.header("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice("Bearer ".length);
    const verifyOptions: JWTVerifyOptions = {
      algorithms: ["EdDSA"],
      issuer: `${c.env.API_ORIGIN}${AUTH_BASE_PATH}`,
      audience: c.env.API_ORIGIN,
      clockTolerance: 30,
    };
    let payload;
    try {
      payload = (await jwtVerify(token, await getJwks(auth), verifyOptions)).payload;
    } catch (err) {
      // A missing kid may just mean the cache is stale from a key rotation — retry once with a forced refetch.
      if (!(err instanceof errors.JWKSNoMatchingKey)) return c.json({ error: "unauthorized" }, 401);
      try {
        payload = (await jwtVerify(token, await getJwks(auth, true), verifyOptions)).payload;
      } catch {
        return c.json({ error: "unauthorized" }, 401);
      }
    }
    if (!payload.sub) return c.json({ error: "unauthorized" }, 401);
    const roleClaim = payload[`${c.env.API_ORIGIN}/role`];
    c.set("userId", payload.sub);
    c.set("role", typeof roleClaim === "string" ? roleClaim : undefined);
    c.set("via", "bearer");
    return rateLimitThenNext(c, next);
  }

  const session = await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) return c.json({ error: "unauthorized" }, 401);
  c.set("userId", session.user.id);
  c.set("role", (session.user as { role?: string | null }).role ?? undefined);
  c.set("via", "cookie");
  return rateLimitThenNext(c, next);
});

// Workers Rate Limiting binding (wrangler.toml `[[ratelimits]]`), 120 req/60s per user.
async function rateLimitThenNext(c: Context<AppEnv>, next: Next) {
  const { success } = await c.env.API_LIMIT.limit({ key: c.get("userId") });
  if (!success) return c.json({ error: "rate_limited" }, 429);
  return next();
}

const COUNTRY_JUMP_WINDOW_MS = 60 * 60 * 1000;

export const requireDevice = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("via") !== "bearer") return next();

  const deviceId = c.req.header("x-device-id");
  const userId = c.get("userId");
  const db = c.get("db");
  if (!deviceId) return c.json({ error: "device_unknown" }, 403);

  const [device] = await db.select().from(schema.devices).where(eq(schema.devices.id, deviceId)).limit(1);
  if (!device || device.userId !== userId) return c.json({ error: "device_unknown" }, 403);
  if (device.revokedAt) return c.json({ error: "device_revoked" }, 403);

  const ip = c.req.header("cf-connecting-ip") ?? null;
  const country = c.req.header("cf-ipcountry") ?? null;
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

  await db
    .update(schema.devices)
    .set({ lastSeen: now, lastIp: ip, lastCountry: country })
    .where(eq(schema.devices.id, deviceId));

  return next();
});
