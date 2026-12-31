import { SELF, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import * as schema from "../src/db/schema";
import { createAuth } from "../src/services/auth";
import { BETA_UPDATE_NOTIFY_COOLDOWN_MS } from "../src/services/beta";
import type { Env } from "../src/config/env";
import { API_ORIGIN, db, installTestJwks, resetTestJwks, seedUser, signAccessToken } from "./helpers";

function rid() {
  return crypto.randomUUID();
}

const VALID_ANSWERS = {
  name: "Mira",
  platforms: ["youtube"],
  link: "https://youtube.com/@mira",
  size: "1k_10k",
  method: "editor",
  genres: ["action", "isekai"],
  volume: "5_20",
  lang: "en",
  os: "windows",
  notes: "Excited to try this.",
};

beforeEach(async () => {
  await installTestJwks();
});
afterEach(() => {
  resetTestJwks();
  vi.restoreAllMocks();
  env.RESEND_API_KEY = "";
});

async function authedFetch(path: string, token: string, init: RequestInit = {}) {
  return SELF.fetch(`${API_ORIGIN}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
}

// Mirrors oauth-flow.test.ts's real-session seam: signs a Better Auth session
// cookie value the way better-call's setSignedCookie does, without a real
// OTP/captcha sign-in.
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
  return { userId: user.id as string, email, cookie };
}

describe("POST /v1/beta/applications auth + validation", () => {
  it("401s signed out", async () => {
    // origin header included so the CSRF check (tested separately in me.test.ts) doesn't
    // preempt this with a 403 before requireUser ever runs.
    const res = await SELF.fetch(`${API_ORIGIN}/v1/beta/applications`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: env.WEB_ORIGIN },
      body: JSON.stringify(VALID_ANSWERS),
    });
    expect(res.status).toBe(401);
  });

  it("400s an unknown key (a spoofed email attempt)", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const res = await authedFetch("/v1/beta/applications", token, {
      method: "POST",
      body: JSON.stringify({ ...VALID_ANSWERS, email: "spoofed@evil.example" }),
    });
    expect(res.status).toBe(400);
  });

  it("400s a bad enum value", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const res = await authedFetch("/v1/beta/applications", token, {
      method: "POST",
      body: JSON.stringify({ ...VALID_ANSWERS, size: "huge" }),
    });
    expect(res.status).toBe(400);
  });

  it("400s empty genres", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const res = await authedFetch("/v1/beta/applications", token, {
      method: "POST",
      body: JSON.stringify({ ...VALID_ANSWERS, genres: [] }),
    });
    expect(res.status).toBe(400);
  });

  it("400s a name over 80 chars", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const res = await authedFetch("/v1/beta/applications", token, {
      method: "POST",
      body: JSON.stringify({ ...VALID_ANSWERS, name: "a".repeat(81) }),
    });
    expect(res.status).toBe(400);
  });
});

describe("POST /v1/beta/applications via a real session", () => {
  it("creates on first submit, upserts (keeping status) on a repeat submit", async () => {
    const { userId, cookie } = await seedSignedInUser();
    const first = await SELF.fetch(`${API_ORIGIN}/v1/beta/applications`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", origin: env.WEB_ORIGIN },
      body: JSON.stringify(VALID_ANSWERS),
    });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, status: "pending" });

    const rows1 = await db.select().from(schema.betaApplications).where(eq(schema.betaApplications.userId, userId));
    expect(rows1).toHaveLength(1);

    // Prove a repeat submit keeps status rather than resetting it.
    await db.update(schema.betaApplications).set({ status: "invited" }).where(eq(schema.betaApplications.userId, userId));

    const second = await SELF.fetch(`${API_ORIGIN}/v1/beta/applications`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json", origin: env.WEB_ORIGIN },
      body: JSON.stringify({ ...VALID_ANSWERS, notes: "updated notes" }),
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, status: "invited" });

    const rows2 = await db.select().from(schema.betaApplications).where(eq(schema.betaApplications.userId, userId));
    expect(rows2).toHaveLength(1);
    expect(rows2[0].status).toBe("invited");
    expect((rows2[0].answers as typeof VALID_ANSWERS).notes).toBe("updated notes");
  });
});

describe("beta application emails", () => {
  it("still 200s and keeps the row when Resend 500s", async () => {
    env.RESEND_API_KEY = "test-key";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ name: "internal_server_error", message: "boom" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      }),
    );
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const res = await authedFetch("/v1/beta/applications", token, { method: "POST", body: JSON.stringify(VALID_ANSWERS) });
    expect(res.status).toBe(200);

    const rows = await db.select().from(schema.betaApplications).where(eq(schema.betaApplications.userId, userId));
    expect(rows).toHaveLength(1);
  });

  it("sends the notify email to BETA_NOTIFY_TO with the real user email, HTML escaped", async () => {
    env.RESEND_API_KEY = "test-key";
    const sent: { to: string; text: string; html?: string }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sent.push(JSON.parse((init?.body as string) ?? "{}"));
      return new Response(JSON.stringify({ id: rid() }), { status: 200, headers: { "content-type": "application/json" } });
    });

    const userId = rid();
    const email = `${userId}@example.com`;
    await seedUser(userId, email);
    const token = await signAccessToken({ sub: userId });
    const res = await authedFetch("/v1/beta/applications", token, {
      method: "POST",
      body: JSON.stringify({ ...VALID_ANSWERS, notes: "<script>alert(1)</script>" }),
    });
    expect(res.status).toBe(200);

    const notifyCall = sent.find((s) => s.to === env.BETA_NOTIFY_TO);
    expect(notifyCall).toBeDefined();
    expect(notifyCall!.text).toContain(email);
    expect(notifyCall!.html).toContain(email);
    expect(notifyCall!.html).not.toContain("<script>");

    const confirmCall = sent.find((s) => s.to === email);
    expect(confirmCall).toBeDefined();
  });

  it("notifies once for identical repeats and throttles rapid changed updates", async () => {
    env.RESEND_API_KEY = "test-key";
    const sent: { to: string }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sent.push(JSON.parse((init?.body as string) ?? "{}"));
      return new Response(JSON.stringify({ id: rid() }), { status: 200, headers: { "content-type": "application/json" } });
    });

    const userId = rid();
    const email = `${userId}@example.com`;
    await seedUser(userId, email);
    const token = await signAccessToken({ sub: userId });
    const submit = (answers: Record<string, unknown>) =>
      authedFetch("/v1/beta/applications", token, { method: "POST", body: JSON.stringify(answers) });
    const toAdmin = () => sent.filter((s) => s.to === env.BETA_NOTIFY_TO).length;
    const toApplicant = () => sent.filter((s) => s.to === email).length;

    expect((await submit(VALID_ANSWERS)).status).toBe(200);
    expect(toAdmin()).toBe(1);
    expect(toApplicant()).toBe(1);

    // Identical repeat: no extra mail.
    expect((await submit(VALID_ANSWERS)).status).toBe(200);
    expect(toAdmin()).toBe(1);
    expect(toApplicant()).toBe(1);

    // A changed update after the cooldown notifies the admin, but never re-mails the applicant.
    await db
      .update(schema.betaApplications)
      .set({ notifiedAt: new Date(Date.now() - BETA_UPDATE_NOTIFY_COOLDOWN_MS - 1000) })
      .where(eq(schema.betaApplications.userId, userId));
    expect((await submit({ ...VALID_ANSWERS, notes: "first change" })).status).toBe(200);
    expect(toAdmin()).toBe(2);
    expect(toApplicant()).toBe(1);
    const [notifiedRow] = await db.select().from(schema.betaApplications).where(eq(schema.betaApplications.userId, userId));
    const notifiedAt = notifiedRow.notifiedAt?.getTime();

    // Rapid changed updates inside the cooldown are saved but do not send more admin mail or slide the cooldown.
    for (let i = 0; i < 3; i++) {
      expect((await submit({ ...VALID_ANSWERS, notes: `rapid ${i}` })).status).toBe(200);
    }
    expect(toAdmin()).toBe(2);
    expect(toApplicant()).toBe(1);

    const [row] = await db.select().from(schema.betaApplications).where(eq(schema.betaApplications.userId, userId));
    expect((row.answers as typeof VALID_ANSWERS).notes).toBe("rapid 2");
    expect(row.notifiedAt?.getTime()).toBe(notifiedAt);
  });

  it("sends at most one admin mail when submissions race", async () => {
    env.RESEND_API_KEY = "test-key";
    const sent: { to: string }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sent.push(JSON.parse((init?.body as string) ?? "{}"));
      return new Response(JSON.stringify({ id: rid() }), { status: 200, headers: { "content-type": "application/json" } });
    });

    const userId = rid();
    const email = `${userId}@example.com`;
    await seedUser(userId, email);
    const token = await signAccessToken({ sub: userId });
    const submit = (answers: Record<string, unknown>) =>
      authedFetch("/v1/beta/applications", token, { method: "POST", body: JSON.stringify(answers) });
    const toAdmin = () => sent.filter((s) => s.to === env.BETA_NOTIFY_TO).length;
    const toApplicant = () => sent.filter((s) => s.to === email).length;

    const first = await Promise.all([submit(VALID_ANSWERS), submit(VALID_ANSWERS)]);
    expect(first.map((r) => r.status)).toEqual([200, 200]);
    expect(toAdmin()).toBe(1);
    expect(toApplicant()).toBe(1);

    // After the cooldown, concurrent changed updates share one notification slot too.
    await db
      .update(schema.betaApplications)
      .set({ notifiedAt: new Date(Date.now() - BETA_UPDATE_NOTIFY_COOLDOWN_MS - 1000) })
      .where(eq(schema.betaApplications.userId, userId));
    const changed = await Promise.all([submit({ ...VALID_ANSWERS, notes: "race a" }), submit({ ...VALID_ANSWERS, notes: "race b" })]);
    expect(changed.map((r) => r.status)).toEqual([200, 200]);
    expect(toAdmin()).toBe(2);
    expect(toApplicant()).toBe(1);
  });
});

describe("admin beta routes", () => {
  it("403s a non-admin on GET and POST", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    const getRes = await SELF.fetch(`${API_ORIGIN}/v1/admin/beta`, { headers: { authorization: `Bearer ${token}` } });
    expect(getRes.status).toBe(403);
    const postRes = await authedFetch(`/v1/admin/beta/${rid()}/invite`, token, { method: "POST" });
    expect(postRes.status).toBe(403);
  });

  it("404s inviting an unknown application", async () => {
    const { userId: adminId, cookie } = await seedSignedInUser();
    await db.update(schema.user).set({ role: "admin" }).where(eq(schema.user.id, adminId));

    const res = await SELF.fetch(`${API_ORIGIN}/v1/admin/beta/${rid()}/invite`, {
      method: "POST",
      headers: { cookie, origin: env.WEB_ORIGIN },
    });
    expect(res.status).toBe(404);
  });

  it("lists applications and invites an applicant: status invited, role beta, idempotent", async () => {
    const { userId: adminId, cookie: adminCookie } = await seedSignedInUser();
    await db.update(schema.user).set({ role: "admin" }).where(eq(schema.user.id, adminId));

    const applicantId = rid();
    const applicantEmail = `${applicantId}@example.com`;
    await seedUser(applicantId, applicantEmail);
    const applicantToken = await signAccessToken({ sub: applicantId });
    await authedFetch("/v1/beta/applications", applicantToken, { method: "POST", body: JSON.stringify(VALID_ANSWERS) });

    const listRes = await SELF.fetch(`${API_ORIGIN}/v1/admin/beta`, { headers: { cookie: adminCookie } });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { applications: { userId: string; email: string }[] };
    expect(listBody.applications.some((a) => a.userId === applicantId && a.email === applicantEmail)).toBe(true);

    const invite1 = await SELF.fetch(`${API_ORIGIN}/v1/admin/beta/${applicantId}/invite`, {
      method: "POST",
      headers: { cookie: adminCookie, origin: env.WEB_ORIGIN },
    });
    expect(invite1.status).toBe(200);

    const [applicantRow] = await db.select().from(schema.user).where(eq(schema.user.id, applicantId));
    expect(applicantRow.role).toBe("beta");
    const [appRow] = await db.select().from(schema.betaApplications).where(eq(schema.betaApplications.userId, applicantId));
    expect(appRow.status).toBe("invited");

    // Idempotent: inviting again is still a 200, not an error.
    const invite2 = await SELF.fetch(`${API_ORIGIN}/v1/admin/beta/${applicantId}/invite`, {
      method: "POST",
      headers: { cookie: adminCookie, origin: env.WEB_ORIGIN },
    });
    expect(invite2.status).toBe(200);
  });

  it("never downgrades an admin's role when invited", async () => {
    const { userId: adminId, cookie: adminCookie } = await seedSignedInUser();
    await db.update(schema.user).set({ role: "admin" }).where(eq(schema.user.id, adminId));

    const targetId = rid();
    await seedUser(targetId, `${targetId}@example.com`);
    await db.update(schema.user).set({ role: "admin" }).where(eq(schema.user.id, targetId));
    const targetToken = await signAccessToken({ sub: targetId });
    await authedFetch("/v1/beta/applications", targetToken, { method: "POST", body: JSON.stringify(VALID_ANSWERS) });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/admin/beta/${targetId}/invite`, {
      method: "POST",
      headers: { cookie: adminCookie, origin: env.WEB_ORIGIN },
    });
    expect(res.status).toBe(200);

    const [row] = await db.select().from(schema.user).where(eq(schema.user.id, targetId));
    expect(row.role).toBe("admin");
  });
});

describe("DELETE /v1/me", () => {
  it("cascades to the beta application row", async () => {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId });
    await authedFetch("/v1/beta/applications", token, { method: "POST", body: JSON.stringify(VALID_ANSWERS) });

    const res = await SELF.fetch(`${API_ORIGIN}/v1/me`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);

    const rows = await db.select().from(schema.betaApplications).where(eq(schema.betaApplications.userId, userId));
    expect(rows).toHaveLength(0);
  });
});

describe("closed-beta device gate", () => {
  afterEach(() => {
    env.BETA_CLOSED = "false";
  });

  async function registerDevice(role?: string) {
    const userId = rid();
    await seedUser(userId, `${userId}@example.com`);
    const token = await signAccessToken({ sub: userId, role });
    return authedFetch("/v1/devices", token, {
      method: "POST",
      body: JSON.stringify({ id: rid(), name: "laptop", platform: "linux", arch: "x64", appVersion: "1.0.0" }),
    });
  }

  it("lets anyone register while the beta is open", async () => {
    expect((await registerDevice()).status).toBe(201);
  });

  it("refuses accounts without an invite while the beta is closed", async () => {
    env.BETA_CLOSED = "true";
    const res = await registerDevice();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "beta_invite_required" });
    expect((await registerDevice("user")).status).toBe(403);
  });

  it("lets beta testers and admins register while the beta is closed", async () => {
    env.BETA_CLOSED = "true";
    expect((await registerDevice("beta")).status).toBe(201);
    expect((await registerDevice("admin")).status).toBe(201);
  });
});
