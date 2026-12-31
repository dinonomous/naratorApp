// Full native-app (RFC 8252) OAuth flow, end to end against the real Worker
// (SELF.fetch) and a local D1 — proves the desktop login works before the
// desktop app (stage 3) exists to test it against. See apps/api/README.md
// "The 6 mandatory checks" for the library behavior this pins down.
import { SELF, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { decodeProtectedHeader } from "jose";
import * as schema from "../src/db/schema";
import { createAuth } from "../src/services/auth";
import type { Env } from "../src/config/env";
import { API_ORIGIN, db, resetTestJwks } from "./helpers";

beforeEach(() => resetTestJwks()); // real JWKS path, not the test seam — see README check #4/#5.
afterEach(() => {
  resetTestJwks();
  vi.useRealTimers();
});

const CLIENT_ID = "narator-desktop";
const REGISTERED_REDIRECT = "http://127.0.0.1:53682/callback"; // seed-client.ts's fixed URI
const LOOPBACK_REDIRECT = "http://127.0.0.1:54321/callback"; // a DIFFERENT port — proves any-port loopback

function rid() {
  return crypto.randomUUID();
}

// Mirrors scripts/seed-client.ts's SQL, via drizzle against the test D1
// instead of `wrangler d1 execute` (which needs a real subprocess).
// onConflictDoNothing because vitest-pool-workers' D1 storage isn't reliably
// reset between test files within one `vitest run` (unlike per-`it()` state,
// which never collides here since every other row uses a random id) — these
// three rows use the fixed client/resource identifiers a real deployment
// would also seed exactly once, so idempotent insert is correct either way.
async function seedDesktopClient() {
  const now = new Date();
  await db
    .insert(schema.oauthResource)
    .values({
      id: rid(),
      identifier: API_ORIGIN,
      name: "narator-api",
      disabled: false,
      createdAt: now,
      updatedAt: now,
      policyVersion: 1,
    })
    .onConflictDoNothing();
  await db
    .insert(schema.oauthClient)
    .values({
      id: rid(),
      clientId: CLIENT_ID,
      tokenEndpointAuthMethod: "none",
      requirePKCE: true,
      skipConsent: true,
      applicationType: "native",
      scopes: ["openid", "offline_access"],
      grantTypes: ["authorization_code", "refresh_token"],
      responseTypes: ["code"],
      redirectUris: [REGISTERED_REDIRECT],
      name: "Narator Desktop",
      disabled: false,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
  await db
    .insert(schema.oauthClientResource)
    .values({
      id: rid(),
      clientId: CLIENT_ID,
      resourceId: API_ORIGIN,
      createdAt: now,
    })
    .onConflictDoNothing();
}

// Signs a Better Auth session cookie value the way better-call's
// `setSignedCookie` does (HMAC-SHA256 over the raw token, base64, then
// `${token}.${signature}` URI-encoded) — see node_modules/better-call/dist/
// crypto.mjs. Lets the test set a valid session cookie without a real
// sign-in (OTP/captcha), per the task's instruction to create the user and
// session directly through internalAdapter.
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

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function makePkce() {
  const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64url(verifierBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64url(new Uint8Array(digest));
  return { verifier, challenge };
}

function authorizeUrl(opts: { redirectUri: string; challenge: string; state: string }) {
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: opts.redirectUri,
    response_type: "code",
    code_challenge: opts.challenge,
    code_challenge_method: "S256",
    state: opts.state,
    scope: "openid offline_access",
    resource: API_ORIGIN,
  });
  return `${API_ORIGIN}/api/auth/oauth2/authorize?${q}`;
}

async function tokenRequest(body: Record<string, string>) {
  return SELF.fetch(`${API_ORIGIN}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
}

async function authorizeAndGetCode(cookie: string, verifierChallenge: { challenge: string }, state: string) {
  const res = await SELF.fetch(authorizeUrl({ redirectUri: LOOPBACK_REDIRECT, challenge: verifierChallenge.challenge, state }), {
    headers: { cookie },
    redirect: "manual",
  });
  expect([302, 303]).toContain(res.status);
  const location = new URL(res.headers.get("location")!);
  expect(location.origin + location.pathname).toBe(LOOPBACK_REDIRECT);
  expect(location.searchParams.get("state")).toBe(state);
  const code = location.searchParams.get("code");
  expect(code).toBeTruthy();
  return code!;
}

describe("native-app OAuth flow (RFC 8252, authorization code + PKCE, loopback)", () => {
  it("redirects to WEB_ORIGIN/sign-in when there is no session", async () => {
    await seedDesktopClient();
    const { challenge } = await makePkce();
    const res = await SELF.fetch(authorizeUrl({ redirectUri: LOOPBACK_REDIRECT, challenge, state: rid() }), {
      redirect: "manual",
    });
    expect([302, 303]).toContain(res.status);
    const location = res.headers.get("location")!;
    expect(location.startsWith(`${env.WEB_ORIGIN}/sign-in`)).toBe(true);
  });

  it("authorizes on a loopback redirect port that was never registered, and completes the full token/refresh/ban lifecycle", async () => {
    await seedDesktopClient();
    const { userId, cookie } = await seedSignedInUser();
    const { verifier, challenge } = await makePkce();
    const state = rid();

    // --- token exchange: wrong verifier fails (own code — a code is
    // single-use regardless of whether the exchange succeeds, so this can't
    // share the code the successful exchange below needs) ---
    const wrongVerifierPkce = await makePkce();
    const wrongVerifierCode = await authorizeAndGetCode(cookie, wrongVerifierPkce, rid());
    const wrongVerifierRes = await tokenRequest({
      grant_type: "authorization_code",
      code: wrongVerifierCode,
      redirect_uri: LOOPBACK_REDIRECT,
      client_id: CLIENT_ID,
      code_verifier: "not-the-real-verifier-00000000000000000000000",
      resource: API_ORIGIN,
    });
    expect(wrongVerifierRes.status).not.toBe(200);

    // --- reusing an authorization code fails (own code — reuse detection
    // revokes every token issued for that code, so this must not touch the
    // code/tokens the rest of this test relies on) ---
    const reuseTestPkce = await makePkce();
    const reuseTestCode = await authorizeAndGetCode(cookie, reuseTestPkce, rid());
    const firstUseRes = await tokenRequest({
      grant_type: "authorization_code",
      code: reuseTestCode,
      redirect_uri: LOOPBACK_REDIRECT,
      client_id: CLIENT_ID,
      code_verifier: reuseTestPkce.verifier,
      resource: API_ORIGIN,
    });
    expect(firstUseRes.status).toBe(200);
    const reuseCodeRes = await tokenRequest({
      grant_type: "authorization_code",
      code: reuseTestCode,
      redirect_uri: LOOPBACK_REDIRECT,
      client_id: CLIENT_ID,
      code_verifier: reuseTestPkce.verifier,
      resource: API_ORIGIN,
    });
    expect(reuseCodeRes.status).toBe(400);

    // --- authorize: any-port loopback match (registered port 53682, used port 54321) ---
    const code = await authorizeAndGetCode(cookie, { challenge }, state);

    // --- token exchange: correct verifier succeeds ---
    const tokenRes = await tokenRequest({
      grant_type: "authorization_code",
      code,
      redirect_uri: LOOPBACK_REDIRECT,
      client_id: CLIENT_ID,
      code_verifier: verifier,
      resource: API_ORIGIN,
    });
    expect(tokenRes.status).toBe(200);
    const tokens = (await tokenRes.json()) as { access_token: string; refresh_token: string; expires_in: number };
    expect(tokens.refresh_token).toBeTruthy();
    expect(tokens.expires_in).toBeGreaterThan(890);
    expect(tokens.expires_in).toBeLessThanOrEqual(900);

    const [, payloadB64] = tokens.access_token.split(".");
    expect(payloadB64).toBeTruthy(); // three segments -> a JWT, not an opaque token
    const header = decodeProtectedHeader(tokens.access_token);
    expect(header.alg).toBe("EdDSA");

    // --- the access token works on GET /v1/me through the REAL JWKS path ---
    const meRes = await SELF.fetch(`${API_ORIGIN}/v1/me`, {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(meRes.status).toBe(200);
    expect(((await meRes.json()) as { id: string }).id).toBe(userId);

    // --- refresh: rotates; old token still works ONCE inside the grace window ---
    const refresh1 = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: CLIENT_ID,
      resource: API_ORIGIN,
    });
    expect(refresh1.status).toBe(200);
    const pair2 = (await refresh1.json()) as { access_token: string; refresh_token: string };
    expect(pair2.refresh_token).not.toBe(tokens.refresh_token);

    // --- 4 min later (inside the 300s reuse window): the OLD token replays the SAME pair ---
    const rotatedAtReal = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(rotatedAtReal + 4 * 60_000);
    const replayInWindow = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: CLIENT_ID,
      resource: API_ORIGIN,
    });
    expect(replayInWindow.status).toBe(200);
    expect(await replayInWindow.json()).toMatchObject({
      access_token: pair2.access_token,
      refresh_token: pair2.refresh_token,
    });

    // --- 6 min later (past the window): fails, and revokes the whole family ---
    vi.setSystemTime(rotatedAtReal + 6 * 60_000);

    const replayOld = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: CLIENT_ID,
      resource: API_ORIGIN,
    });
    expect(replayOld.status).toBe(400);

    // the newest refresh token (from the rotation the old one triggered) is also dead now
    const replayNewest = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: pair2.refresh_token,
      client_id: CLIENT_ID,
      resource: API_ORIGIN,
    });
    expect(replayNewest.status).toBe(400);

    vi.useRealTimers();

    const remainingRefresh = await db.select().from(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.userId, userId));
    expect(remainingRefresh).toHaveLength(0);

    // --- ban: a fresh token pair, then ban, then refresh must fail ---
    const { verifier: v2, challenge: c2 } = await makePkce();
    const state2 = rid();
    const code2 = await authorizeAndGetCode(cookie, { challenge: c2 }, state2);
    const tokenRes2 = await tokenRequest({
      grant_type: "authorization_code",
      code: code2,
      redirect_uri: LOOPBACK_REDIRECT,
      client_id: CLIENT_ID,
      code_verifier: v2,
      resource: API_ORIGIN,
    });
    expect(tokenRes2.status).toBe(200);
    const tokens2 = (await tokenRes2.json()) as { refresh_token: string; access_token: string };

    const auth = createAuth(env as unknown as Env);
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateUser(userId, { banned: true, banReason: "test" });

    const accessAfterBan = await SELF.fetch(`${API_ORIGIN}/v1/me`, {
      headers: { authorization: `Bearer ${tokens2.access_token}` },
    });
    expect(accessAfterBan.status).toBe(403);

    const refreshAfterBan = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: tokens2.refresh_token,
      client_id: CLIENT_ID,
      resource: API_ORIGIN,
    });
    expect(refreshAfterBan.status).toBe(400);
  });
});
