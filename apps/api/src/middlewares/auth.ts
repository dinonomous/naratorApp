import { createMiddleware } from "hono/factory";
import type { Context, Next } from "hono";
import { createLocalJWKSet, errors, jwtVerify, type JSONWebKeySet, type JWTVerifyGetKey, type JWTVerifyOptions } from "jose";
import { createDb } from "../db";
import { createAuth, type Auth } from "../services/auth";
import { getUserAuthState } from "../services/users";
import type { AppEnv } from "../config/env";

const JWKS_CACHE_MS = 10 * 60 * 1000;
let cachedJwks: { keySet: JWTVerifyGetKey; cachedAt: number } | undefined;

// Fetches the raw JWKS; overridden in tests (tests/helpers.ts) to skip the real Google/PKCE/consent flow.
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

// Must match better-auth's basePath in src/services/auth.ts — it's the issuer's `iss` prefix.
const AUTH_BASE_PATH = "/api/auth";

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  c.set("db", createDb(c.env.DB));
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
    const state = await getUserAuthState(c.get("db"), payload.sub);
    if (!state) return c.json({ error: "unauthorized" }, 401);
    const banned = state.banned === true && (!state.banExpires || state.banExpires.getTime() > Date.now());
    if (banned) return c.json({ error: "banned" }, 403);
    if (state.tokensRevokedAt && (typeof payload.iat !== "number" || payload.iat * 1000 <= state.tokensRevokedAt.getTime())) {
      // JWT iat is second-granularity; a token minted in the same second as revocation is also rejected (≤1s window).
      return c.json({ error: "unauthorized" }, 401);
    }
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
  if (!success) {
    c.header("Retry-After", "60");
    return c.json({ error: "rate_limited" }, 429);
  }
  return next();
}

export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("role") !== "admin") return c.json({ error: "forbidden" }, 403);
  return next();
});
