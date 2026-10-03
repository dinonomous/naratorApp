import { SELF, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { webcrypto } from "node:crypto";
import * as schema from "../src/db/schema";
import { createAuth } from "../src/services/auth";
import type { Env } from "../src/config/env";
import { API_ORIGIN, db, installTestJwks, resetTestJwks, seedDevice, seedUser, signAccessToken } from "./helpers";

function rid() {
  return crypto.randomUUID();
}

beforeEach(async () => {
  await installTestJwks();
});
afterEach(() => {
  resetTestJwks();
  // MIN_APP_VERSION is a [vars] literal ("0.0.0" in both wrangler.toml blocks), so TS narrows
  // its type to that one literal; the override below needs the same escape hatch as `as unknown
  // as Env` elsewhere in this test suite.
  (env as unknown as Record<string, string>).MIN_APP_VERSION = "0.0.0";
});

async function seedModelVersion(row: Partial<typeof schema.modelVersions.$inferInsert> & { name: string; version: string }) {
  await db.insert(schema.modelVersions).values({
    id: rid(),
    file: `${row.name}.bin`,
    sha256: "deadbeef",
    size: 100,
    encrypted: false,
    minAppVersion: "0.0.0",
    active: true,
    createdAt: new Date(),
    ...row,
  });
}

async function seedUserAndDevice() {
  const userId = rid();
  const deviceId = rid();
  await seedUser(userId, `${userId}@example.com`);
  await seedDevice({ id: deviceId, userId });
  const token = await signAccessToken({ sub: userId });
  return { userId, deviceId, token };
}

function modelsFetch(token: string, deviceId: string, appVersion = "1.0.0", extraHeaders: Record<string, string> = {}) {
  return SELF.fetch(`${API_ORIGIN}/v1/models`, {
    headers: { authorization: `Bearer ${token}`, "x-device-id": deviceId, "x-app-version": appVersion, ...extraHeaders },
  });
}

// Mirrors beta.test.ts/oauth-flow.test.ts's real-session seam.
async function signSessionCookie(secret: string, token: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  const sig = btoa(String.fromCharCode(...new Uint8Array(sigBuf)));
  return encodeURIComponent(`${token}.${sig}`);
}

async function seedSignedInUser() {
  const auth = createAuth(env as unknown as Env);
  const ctx = await auth.$context;
  const email = `${rid()}@example.com`;
  const user = await ctx.internalAdapter.createUser({ email, name: email, emailVerified: true }, { method: "email-otp" });
  const session = await ctx.internalAdapter.createSession(user.id, false);
  const cookie = `better-auth.session_token=${await signSessionCookie(env.BETTER_AUTH_SECRET, session.token)}`;
  return { userId: user.id as string, cookie };
}

describe("GET /v1/models auth", () => {
  it("401s with no token", async () => {
    const res = await SELF.fetch(`${API_ORIGIN}/v1/models`, { headers: { "x-app-version": "1.0.0" } });
    expect(res.status).toBe(401);
  });

  it("403s a cookie session with bearer_required (keys must never reach the web app)", async () => {
    const { cookie } = await seedSignedInUser();
    const res = await SELF.fetch(`${API_ORIGIN}/v1/models`, { headers: { cookie } });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "bearer_required" });
  });

  it("403s an unknown device", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const res = await modelsFetch(token, "no-such-device");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "device_unknown" });
  });

  it("400s a missing X-App-Version", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const res = await SELF.fetch(`${API_ORIGIN}/v1/models`, {
      headers: { authorization: `Bearer ${token}`, "x-device-id": deviceId },
    });
    expect(res.status).toBe(400);
  });

  it("400s an unparseable X-App-Version", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const res = await modelsFetch(token, deviceId, "not-a-version");
    expect(res.status).toBe(400);
  });
});

describe("GET /v1/models version selection", () => {
  it("picks the newest active version whose minAppVersion the app clears, and hides a newer row it doesn't clear", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    await seedModelVersion({ name, version: "1.0.0", minAppVersion: "0.0.0" });
    await seedModelVersion({ name, version: "2.0.0", minAppVersion: "9.0.0" }); // app below this floor

    const res = await modelsFetch(token, deviceId, "1.0.0");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { models: { name: string; version: string }[] };
    const entry = body.models.find((m) => m.name === name);
    expect(entry?.version).toBe("1.0.0");
  });

  it("an app at or above a newer row's floor gets the newer version", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    await seedModelVersion({ name, version: "1.0.0", minAppVersion: "0.0.0" });
    await seedModelVersion({ name, version: "2.0.0", minAppVersion: "1.5.0" });

    const res = await modelsFetch(token, deviceId, "2.0.0");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { models: { name: string; version: string }[] };
    const entry = body.models.find((m) => m.name === name);
    expect(entry?.version).toBe("2.0.0");
  });

  it("compares versions numerically, not as strings (2026.9.1 < 2026.10.1)", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    await seedModelVersion({ name, version: "2026.9.1", minAppVersion: "0.0.0" });
    await seedModelVersion({ name, version: "2026.10.1", minAppVersion: "0.0.0" });

    const res = await modelsFetch(token, deviceId, "1.0.0");
    const body = (await res.json()) as { models: { name: string; version: string }[] };
    const entry = body.models.find((m) => m.name === name);
    expect(entry?.version).toBe("2026.10.1");
  });

  it("an app below MIN_APP_VERSION gets updateRequired and no models", async () => {
    (env as unknown as Record<string, string>).MIN_APP_VERSION = "5.0.0";
    const { token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    await seedModelVersion({ name, version: "1.0.0", minAppVersion: "0.0.0" });

    const res = await modelsFetch(token, deviceId, "1.0.0");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ minAppVersion: "5.0.0", updateRequired: true });
  });

  it("hides an inactive row", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    await seedModelVersion({ name, version: "1.0.0", minAppVersion: "0.0.0", active: false });

    const res = await modelsFetch(token, deviceId, "1.0.0");
    const body = (await res.json()) as { models: { name: string }[] };
    expect(body.models.find((m) => m.name === name)).toBeUndefined();
  });

  it("an external row (no r2Key) returns its own url with no key", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    await seedModelVersion({
      name,
      version: "1.0",
      minAppVersion: "0.0.0",
      r2Key: null,
      url: "https://github.com/example/release/model.onnx",
      encrypted: false,
    });

    const res = await modelsFetch(token, deviceId, "1.0.0");
    const body = (await res.json()) as { models: { name: string; url: string; key?: string }[] };
    const entry = body.models.find((m) => m.name === name);
    expect(entry?.url).toBe("https://github.com/example/release/model.onnx");
    expect(entry?.key).toBeUndefined();
  });
});

describe("GET /v1/models key unwrapping", () => {
  it("a returned key round-trips against a fixture wrapped the same way (WebCrypto AES-GCM, base64 iv‖ct‖tag)", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    const rawKey = webcrypto.getRandomValues(new Uint8Array(32));

    const masterB64 = env.MODEL_KEY_MASTER;
    const master = Uint8Array.from(atob(masterB64), (c) => c.charCodeAt(0));
    const masterKey = await webcrypto.subtle.importKey("raw", master, "AES-GCM", false, ["encrypt"]);
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const ciphertext = new Uint8Array(await webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, masterKey, rawKey));
    const wrapped = btoa(String.fromCharCode(...iv, ...ciphertext));

    await seedModelVersion({ name, version: "1.0.0", minAppVersion: "0.0.0", encrypted: true, wrappedKey: wrapped });

    const res = await modelsFetch(token, deviceId, "1.0.0");
    const body = (await res.json()) as { models: { name: string; key?: string }[] };
    const entry = body.models.find((m) => m.name === name);
    expect(entry?.key).toBe(btoa(String.fromCharCode(...rawKey)));
  });
});

describe("GET /v1/models rate limit", () => {
  it("the 31st manifest fetch in an hour returns 429 and audits models_rate_limited", async () => {
    const { userId, token, deviceId } = await seedUserAndDevice();
    for (let i = 0; i < 30; i++) {
      const res = await modelsFetch(token, deviceId, "1.0.0");
      expect(res.status).toBe(200);
    }
    const res31 = await modelsFetch(token, deviceId, "1.0.0");
    expect(res31.status).toBe(429);
    expect(await res31.json()).toEqual({ error: "rate_limited" });

    const flagRows = await db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.kind, "models_rate_limited")));
    expect(flagRows).toHaveLength(1);
  });
});

describe("GET /v1/models/:name/:version/blob", () => {
  it("403s a cookie session with bearer_required", async () => {
    const { cookie } = await seedSignedInUser();
    const res = await SELF.fetch(`${API_ORIGIN}/v1/models/foo/1.0.0/blob`, { headers: { cookie } });
    expect(res.status).toBe(403);
  });

  it("a Range request returns 206 with exactly the requested bytes, and writes a model_download audit row", async () => {
    const { userId, token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    const version = "1.0.0";
    const bytes = new Uint8Array(1000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
    const r2Key = `models/${name}/${version}/deadbeef.enc`;
    await env.MODELS.put(r2Key, bytes);
    await seedModelVersion({ name, version, minAppVersion: "0.0.0", r2Key, sha256: "deadbeef", size: bytes.length });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/models/${name}/${version}/blob`, {
      headers: { authorization: `Bearer ${token}`, "x-device-id": deviceId, range: "bytes=100-199" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 100-199/${bytes.length}`);
    expect(res.headers.get("content-length")).toBe("100");
    expect(res.headers.get("etag")).toBe('"deadbeef"');
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body).toEqual(bytes.slice(100, 200));

    const rows = await db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.kind, "model_download")));
    expect(rows).toHaveLength(1);
    expect(rows[0].meta).toEqual({ name, version, rangeStart: 100 });
  });

  it("a suffix Range (bytes=-N) reports the true byte offsets", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    const bytes = new Uint8Array(1000).map((_, i) => i % 256);
    const r2Key = `models/${name}/1.0.0/deadbeef.enc`;
    await env.MODELS.put(r2Key, bytes);
    await seedModelVersion({ name, version: "1.0.0", r2Key, size: bytes.length });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/models/${name}/1.0.0/blob`, {
      headers: { authorization: `Bearer ${token}`, "x-device-id": deviceId, range: "bytes=-100" },
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 900-999/${bytes.length}`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes.slice(900));
  });

  it("404s a deactivated version even though its bytes are still in R2", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    const r2Key = `models/${name}/1.0.0/deadbeef.enc`;
    await env.MODELS.put(r2Key, new Uint8Array(10));
    await seedModelVersion({ name, version: "1.0.0", r2Key, size: 10, active: false });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/models/${name}/1.0.0/blob`, {
      headers: { authorization: `Bearer ${token}`, "x-device-id": deviceId },
    });
    expect(res.status).toBe(404);
  });

  it("404s a name/version with no matching row", async () => {
    const { token, deviceId } = await seedUserAndDevice();
    const res = await SELF.fetch(`${API_ORIGIN}/v1/models/no-such-model/1.0.0/blob`, {
      headers: { authorization: `Bearer ${token}`, "x-device-id": deviceId },
    });
    expect(res.status).toBe(404);
  });

  it("flags heavy use past 10 downloads/24h without blocking it", async () => {
    const { userId, token, deviceId } = await seedUserAndDevice();
    const name = `model-${rid()}`;
    const version = "1.0.0";
    const r2Key = `models/${name}/${version}/deadbeef.enc`;
    await env.MODELS.put(r2Key, new Uint8Array(10));
    await seedModelVersion({ name, version, minAppVersion: "0.0.0", r2Key, sha256: "deadbeef", size: 10 });

    for (let i = 0; i < 11; i++) {
      const res = await SELF.fetch(`${API_ORIGIN}/v1/models/${name}/${version}/blob`, {
        headers: { authorization: `Bearer ${token}`, "x-device-id": deviceId },
      });
      expect(res.status).toBe(200); // never blocked
    }

    const flagRows = await db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.userId, userId), eq(schema.auditLog.kind, "model_download_flag")));
    expect(flagRows.length).toBeGreaterThan(0);
  });
});
