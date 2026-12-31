import { SELF, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import * as schema from "../src/db/schema";
import { createAuth } from "../src/services/auth";
import type { Env } from "../src/config/env";
import { API_ORIGIN, db, installTestJwks, resetTestJwks, rotateTestJwks, seedDevice, seedUser, signAccessToken } from "./helpers";

beforeEach(async () => {
  await installTestJwks();
});
afterEach(() => {
  resetTestJwks();
});

function rid() {
  return crypto.randomUUID();
}

const DAY_MS = 24 * 60 * 60 * 1000;

async function seedOAuthTokens(userId: string) {
  const clientId = `client-${rid()}`;
  await db.insert(schema.oauthClient).values({
    id: rid(),
    clientId,
    redirectUris: ["http://127.0.0.1:1/callback"],
  });
  const refreshId = rid();
  await db.insert(schema.oauthRefreshToken).values({
    id: refreshId,
    token: rid(),
    clientId,
    userId,
    scopes: ["openid"],
  });
  await db.insert(schema.oauthAccessToken).values({
    id: rid(),
    token: rid(),
    clientId,
    userId,
    refreshId,
    scopes: ["openid"],
  });
}

describe("GET /v1/me auth", () => {
  it("401s with no auth", async () => {
    const res = await SELF.fetch(`${API_ORIGIN}/v1/me`);
    expect(res.status).toBe(401);
  });

  it("401s with a tampered signature", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const tampered = token.slice(0, -4) + (token.slice(-4) === "aaaa" ? "bbbb" : "aaaa");
    const res = await SELF.fetch(`${API_ORIGIN}/v1/me`, {
      headers: { authorization: `Bearer ${tampered}` },
    });
    expect(res.status).toBe(401);
  });

  it("401s with an expired token", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId, expiresInSeconds: -60, issuedAtSecondsAgo: 120 });
    const res = await SELF.fetch(`${API_ORIGIN}/v1/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(401);
  });

  it("200s with a valid token via a cookie-free bearer request", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const res = await SELF.fetch(`${API_ORIGIN}/v1/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; image: string | null };
    expect(body.id).toBe(userId);
    expect(body.image).toBeNull();
  });
});

describe("requireDevice", () => {
  it("403s a valid token with an unregistered device id", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const res = await SELF.fetch(`${API_ORIGIN}/v1/events`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-device-id": "no-such-device",
        "content-type": "application/json",
      },
      body: JSON.stringify([]),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "device_unknown" });
  });

  it("403s a revoked device", async () => {
    const userId = rid();
    const deviceId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedDevice({ id: deviceId, userId, revoked: true });
    const token = await signAccessToken({ sub: userId });
    const res = await SELF.fetch(`${API_ORIGIN}/v1/events`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "x-device-id": deviceId,
        "content-type": "application/json",
      },
      body: JSON.stringify([]),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "device_revoked" });
  });
});

describe("re-registering a revoked device", () => {
  it("un-revokes the user's own device, so a removed install can sign in again", async () => {
    const userId = rid();
    const deviceId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedDevice({ id: deviceId, userId, revoked: true });
    const token = await signAccessToken({ sub: userId });
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    const res = await SELF.fetch(`${API_ORIGIN}/v1/devices`, {
      method: "POST",
      headers,
      body: JSON.stringify({ id: deviceId, name: "back", platform: "linux", arch: "x64", appVersion: "1.0.0" }),
    });
    expect(res.status).toBe(201);
    const [row] = await db.select().from(schema.devices).where(eq(schema.devices.id, deviceId));
    expect(row.revokedAt).toBeNull();

    // And the next device-checked call is accepted, where before it was device_revoked forever.
    const events = await SELF.fetch(`${API_ORIGIN}/v1/events`, {
      method: "POST",
      headers: { ...headers, "x-device-id": deviceId },
      body: JSON.stringify([]),
    });
    expect(events.status).not.toBe(403);
  });

  it("still counts against the device limit", async () => {
    const userId = rid();
    const revokedId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedDevice({ id: rid(), userId });
    await seedDevice({ id: rid(), userId });
    await seedDevice({ id: revokedId, userId, revoked: true });
    const token = await signAccessToken({ sub: userId });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/devices`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ id: revokedId, name: "back", platform: "linux", arch: "x64", appVersion: "1.0.0" }),
    });
    expect(res.status).toBe(409);
    const [row] = await db.select().from(schema.devices).where(eq(schema.devices.id, revokedId));
    expect(row.revokedAt).not.toBeNull();
  });
});

describe("device limit and swap limit", () => {
  it("409s registering a third unrevoked device", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedDevice({ id: rid(), userId });
    await seedDevice({ id: rid(), userId });
    const token = await signAccessToken({ sub: userId });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/devices`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ id: rid(), name: "third", platform: "linux", arch: "x64", appVersion: "1.0.0" }),
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("device_limit");

    const [auditRow] = await db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.kind, "device_limit_hit")));
    expect(auditRow).toBeDefined();
  });

  it("429s a fourth device removal inside 30 days", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const removableDevice = rid();
    await seedDevice({ id: removableDevice, userId });
    const now = new Date();
    for (let i = 0; i < 3; i++) {
      await db.insert(schema.auditLog).values({
        id: rid(),
        userId,
        deviceId: rid(),
        kind: "device_removed",
        at: now,
      });
    }
    const token = await signAccessToken({ sub: userId });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/devices/${removableDevice}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(429);
    const body = (await res.json()) as { error: string; retryAfter: string };
    expect(body.error).toBe("swap_limit");
    expect(new Date(body.retryAfter).getTime()).toBeGreaterThan(Date.now());
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("removing an already-removed device spends no second swap", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const deviceId = rid();
    await seedDevice({ id: deviceId, userId });
    const token = await signAccessToken({ sub: userId });
    const remove = () =>
      SELF.fetch(`${API_ORIGIN}/v1/devices/${deviceId}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });

    expect((await remove()).status).toBe(200);
    expect((await remove()).status).toBe(200);
    const removals = await db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.kind, "device_removed")));
    expect(removals).toHaveLength(1);
  });
});

describe("POST /v1/events dedupe", () => {
  it("replaying the same batch inserts no duplicate rows", async () => {
    const userId = rid();
    const deviceId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedDevice({ id: deviceId, userId });
    const token = await signAccessToken({ sub: userId });
    const batch = [{ id: rid(), name: "app_started", props: { os: "linux" }, clientTs: new Date().toISOString() }];

    const headers = {
      authorization: `Bearer ${token}`,
      "x-device-id": deviceId,
      "content-type": "application/json",
    };
    const first = await SELF.fetch(`${API_ORIGIN}/v1/events`, { method: "POST", headers, body: JSON.stringify(batch) });
    expect(first.status).toBe(200);
    const second = await SELF.fetch(`${API_ORIGIN}/v1/events`, { method: "POST", headers, body: JSON.stringify(batch) });
    expect(second.status).toBe(200);

    const rows = await db.select().from(schema.events).where(eq(schema.events.id, batch[0].id));
    expect(rows).toHaveLength(1);
  });

  // Local workerd doesn't enforce D1's 100-parameter cap, so this pins that every chunk lands.
  it("stores a full 200-event batch", async () => {
    const userId = rid();
    const deviceId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedDevice({ id: deviceId, userId });
    const token = await signAccessToken({ sub: userId });
    const batch = Array.from({ length: 200 }, () => ({ id: rid(), name: "llm_call", clientTs: new Date().toISOString() }));

    const res = await SELF.fetch(`${API_ORIGIN}/v1/events`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-device-id": deviceId, "content-type": "application/json" },
      body: JSON.stringify(batch),
    });
    expect(res.status).toBe(200);
    const rows = await db.select({ id: schema.events.id }).from(schema.events).where(eq(schema.events.deviceId, deviceId));
    expect(rows).toHaveLength(200);
  });
});

describe("unknown routes", () => {
  it("answer JSON 404", async () => {
    const res = await SELF.fetch(`${API_ORIGIN}/v1/nope`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });
});

describe("csrf on cookie-authenticated /v1 writes", () => {
  it("rejects a foreign-Origin mutating request with no bearer token", async () => {
    const res = await SELF.fetch(`${API_ORIGIN}/v1/devices`, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ id: rid(), name: "x", platform: "linux", arch: "x64", appVersion: "1.0.0" }),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden_origin" });
  });
});

describe("GET /api/auth/jwks", () => {
  it("returns a key set", async () => {
    const res = await SELF.fetch(`${API_ORIGIN}/api/auth/jwks`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { keys: unknown[] };
    expect(Array.isArray(body.keys)).toBe(true);
    expect(body.keys.length).toBeGreaterThan(0);
  });
});

// Bug: oauth_refresh_token/oauth_access_token/oauth_consent.user_id had no
// onDelete, so D1's FK enforcement made DELETE /v1/me throw for any user
// with OAuth tokens (the normal case for anyone who ever logged in from the
// desktop app).
describe("DELETE /v1/me", () => {
  it("cascades to the user's oauth refresh and access tokens", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedOAuthTokens(userId);
    const token = await signAccessToken({ sub: userId });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/me`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);

    const remainingRefresh = await db.select().from(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.userId, userId));
    const remainingAccess = await db.select().from(schema.oauthAccessToken).where(eq(schema.oauthAccessToken.userId, userId));
    expect(remainingRefresh).toHaveLength(0);
    expect(remainingAccess).toHaveLength(0);
  });
});

// Bug: admin.banUser only calls deleteUserSessions — it never touches
// oauth_refresh_token (session_id is `set null`, not cascaded) or checks
// `banned` anywhere in the oauth-provider plugin (grepped, zero hits). A
// banned user's desktop app could keep refreshing forever. Fixed with a
// databaseHooks.user.update.after hook in src/services/auth.ts.
describe("banning a user", () => {
  it("revokes their oauth refresh and access tokens", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedOAuthTokens(userId);

    // Calls internalAdapter.updateUser directly — the exact call
    // admin/routes.mjs's banUser endpoint makes (ctx.context.internalAdapter
    // .updateUser(userId, {banned: true, ...})) after its own session/
    // permission checks, which are unrelated to what this test verifies.
    const auth = createAuth(env as unknown as Env);
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateUser(userId, { banned: true, banReason: "test" });

    const remainingRefresh = await db.select().from(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.userId, userId));
    const remainingAccess = await db.select().from(schema.oauthAccessToken).where(eq(schema.oauthAccessToken.userId, userId));
    expect(remainingRefresh).toHaveLength(0);
    expect(remainingAccess).toHaveLength(0);
  });

  it("rejects a bearer token issued before the ban immediately, without affecting other users", async () => {
    const userId = rid();
    const otherId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedUser(otherId, `${otherId}@example.com`);
    await seedOAuthTokens(userId);
    const token = await signAccessToken({ sub: userId });
    const otherToken = await signAccessToken({ sub: otherId });

    const auth = createAuth(env as unknown as Env);
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateUser(userId, { banned: true, banReason: "test" });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/me`, { headers: { authorization: `Bearer ${token}` } });
    expect([401, 403]).toContain(res.status);

    const otherRes = await SELF.fetch(`${API_ORIGIN}/v1/me`, { headers: { authorization: `Bearer ${otherToken}` } });
    expect(otherRes.status).toBe(200);
  });
});

describe("POST /v1/me/sign-out-everywhere", () => {
  it("deletes sessions and oauth tokens, and writes an audit_log row", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    await seedOAuthTokens(userId);
    const now = new Date();
    await db.insert(schema.session).values({
      id: rid(),
      token: rid(),
      userId,
      expiresAt: new Date(now.getTime() + DAY_MS),
      createdAt: now,
      updatedAt: now,
    });
    const token = await signAccessToken({ sub: userId });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/me/sign-out-everywhere`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(await res.json()).toEqual({ ok: true });

    const after = await SELF.fetch(`${API_ORIGIN}/v1/me`, { headers: { authorization: `Bearer ${token}` } });
    expect(after.status).toBe(401);

    const remainingSessions = await db.select().from(schema.session).where(eq(schema.session.userId, userId));
    const remainingRefresh = await db.select().from(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.userId, userId));
    const remainingAccess = await db.select().from(schema.oauthAccessToken).where(eq(schema.oauthAccessToken.userId, userId));
    expect(remainingSessions).toHaveLength(0);
    expect(remainingRefresh).toHaveLength(0);
    expect(remainingAccess).toHaveLength(0);

    const [auditRow] = await db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.kind, "logout")));
    expect(auditRow).toBeDefined();
    expect(auditRow.meta).toEqual({ everywhere: true });
  });
});

// Hardening: the jwt plugin can rotate to a new signing key at any time;
// requireUser's 10-minute JWKS cache wouldn't have it yet, and every user
// would get a spurious 401 (and the desktop app would sign them out) until
// the cache happened to expire. Fixed with a retry-once-on-
// JWKSNoMatchingKey in src/middlewares/auth.ts.
describe("JWKS rotation", () => {
  it("retries once against a fresh JWKS and accepts a token signed with the new key", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);

    // Prime the middleware's cache with only the first key (key 1).
    const primingToken = await signAccessToken({ sub: userId });
    const priming = await SELF.fetch(`${API_ORIGIN}/v1/me`, {
      headers: { authorization: `Bearer ${primingToken}` },
    });
    expect(priming.status).toBe(200);

    // Rotate: a second key now exists, but the cached set above doesn't
    // know it yet.
    await rotateTestJwks();
    const rotatedToken = await signAccessToken({ sub: userId });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/me`, {
      headers: { authorization: `Bearer ${rotatedToken}` },
    });
    expect(res.status).toBe(200);
  });
});
