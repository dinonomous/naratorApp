import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { refreshTokens, revokeToken, startLoopbackLogin } from "../../desktop/main/features/account/oauth";
import { toLlmCallEvent, type LlmCallEventInput } from "../../desktop/main/features/account/telemetryEvents";

// The three golden paths this app's auth has to get right (ponytail: one
// spec file, not a suite per page):
//   1. email-code sign-in (+ the cookie it sets, + a wrong code)
//   2. the account page (devices, remove, delete)
//   3. the exact browser leg the desktop app's PKCE loopback flow drives
const API_DIR = path.resolve(__dirname, "../../api");
const LOG_PATH = path.join(API_DIR, ".wrangler-e2e.log");
const API_ORIGIN = "http://localhost:8787";

function dbExec(sql: string): Record<string, unknown>[] {
  const out = execFileSync(
    "pnpm",
    ["exec", "wrangler", "d1", "execute", "narator", "--local", "--json", "--command", sql],
    { cwd: API_DIR, encoding: "utf8" },
  );
  const [{ results }] = JSON.parse(out) as { results: Record<string, unknown>[] }[];
  return results;
}

// sendVerificationOTP console.logs the code because RESEND_API_KEY is unset
// in .dev.vars (see apps/api/src/auth.ts) — read it back from the tee'd
// wrangler dev log rather than adding a test-only endpoint to the API.
async function readOtp(email: string): Promise<string> {
  const re = new RegExp(`email OTP for ${email}: (\\d{6})`, "g");
  for (let i = 0; i < 40; i++) {
    const log = readFileSync(LOG_PATH, "utf8");
    const matches = [...log.matchAll(re)];
    if (matches.length) return matches.at(-1)![1];
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`OTP for ${email} never appeared in ${LOG_PATH}`);
}

// Cloudflare's always-pass Turnstile test key still round-trips through
// challenges.cloudflare.com before it calls onSuccess, so wait for the
// button it gates rather than assuming it's instant.
async function waitForCaptchaReady(page: Page, buttonName: string) {
  await expect(page.getByRole("button", { name: buttonName })).toBeEnabled({ timeout: 20_000 });
}

async function signInWithEmailCode(page: Page, email: string) {
  await page.goto("/sign-in");
  await waitForCaptchaReady(page, "Send code");
  await page.getByPlaceholder("you@example.com").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();

  const otp = await readOtp(email);
  await waitForCaptchaReady(page, "Verify");
  await page.getByPlaceholder("123456").fill(otp);
  await page.getByRole("button", { name: "Verify" }).click();
}

// The emailOTP plugin registers its own rate limit for /sign-in/email-otp —
// window 60s, max 3 per IP (node_modules/better-auth/dist/plugins/email-otp/
// index.mjs), which overrides the generic 10s/3 "/sign-in/*" rule the core
// rate limiter would otherwise apply (plugin rules are checked after, and
// win). Three tests hitting this path from the same 127.0.0.1 otherwise
// collide into one bucket: test 1 alone uses 2 of the 3 (a deliberate wrong
// code, then the real one). Rather than guess a sleep long enough to
// outlast the window (the bucket's window slides forward on every call
// inside it, so a fixed sleep measured from the wrong point is still
// flaky), poll the rate_limit row itself until it's aged out.
async function waitOutSignInRateLimit() {
  const key = "127.0.0.1|/sign-in/email-otp";
  for (let i = 0; i < 130; i++) {
    const rows = dbExec(`select count, last_request from rate_limit where key = '${key}'`);
    const row = rows[0] as { count: number; last_request: number } | undefined;
    if (!row || row.count < 3 || Date.now() - row.last_request > 60_000) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

test("email-code sign-in, its cookie, and a wrong code", async ({ page, context }) => {
  const email = `e2e-${randomUUID()}@example.com`;

  await page.goto("/sign-in");
  await waitForCaptchaReady(page, "Send code");
  await page.getByPlaceholder("you@example.com").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();
  const otp = await readOtp(email);

  // A wrong code shows the inline error, and doesn't advance the page.
  await waitForCaptchaReady(page, "Verify");
  await page.getByPlaceholder("123456").fill(otp === "000000" ? "111111" : "000000");
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/sign-in$/);

  // The real code completes sign-in.
  await waitForCaptchaReady(page, "Verify");
  await page.getByPlaceholder("123456").fill(otp);
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText(email)).toBeVisible();

  const cookies = await context.cookies();
  const sessionCookie = cookies.find((c) => c.name === "better-auth.session_token");
  expect(sessionCookie, "session cookie was set").toBeTruthy();
  expect(sessionCookie?.httpOnly).toBe(true);
  expect(sessionCookie?.sameSite).toBe("Lax");
});

test("account page: remove a device, then delete the account", async ({ page }) => {
  await waitOutSignInRateLimit();
  const email = `e2e-${randomUUID()}@example.com`;
  await signInWithEmailCode(page, email);
  await expect(page).toHaveURL(/\/account$/);

  const [{ id: userId }] = dbExec(`select id from user where email = '${email}'`);
  const now = Date.now();
  const devices = [
    { id: randomUUID(), name: "Laptop" },
    { id: randomUUID(), name: "Desktop" },
  ];
  for (const d of devices) {
    dbExec(
      `insert into devices (id, user_id, name, platform, arch, app_version, first_seen, last_seen) ` +
        `values ('${d.id}', '${userId}', '${d.name}', 'linux', 'x64', '1.0.0', ${now}, ${now})`,
    );
  }

  await page.reload();
  await expect(page.getByText("Laptop")).toBeVisible();
  await expect(page.getByText("Desktop")).toBeVisible();

  await page
    .getByRole("listitem")
    .filter({ hasText: "Laptop" })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(page.getByText("Laptop")).toHaveCount(0);
  await expect(page.getByText("Desktop")).toBeVisible();

  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete account" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);

  await page.goto("/account");
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("desktop OAuth resume through the loopback", async ({ page }) => {
  await waitOutSignInRateLimit();
  const email = `e2e-${randomUUID()}@example.com`;
  const clientId = "narator-desktop";

  // The real desktop module drives this end to end: it opens its own
  // 127.0.0.1:0 server, builds the authorize URL (PKCE + state), and
  // `open` here is Playwright's page navigating to it instead of the
  // system browser. Once the web app's /sign-in redirects back to the
  // loopback, `startLoopbackLogin` resolves with the exchanged tokens —
  // no manual code/state plumbing on the test's side.
  const tokens = await startLoopbackLogin({
    apiUrl: API_ORIGIN,
    webUrl: "http://localhost:3000",
    clientId,
    open: async (url) => {
      await page.goto(url);
      await expect(page).toHaveURL(/\/sign-in\?/);

      await waitForCaptchaReady(page, "Send code");
      await page.getByPlaceholder("you@example.com").fill(email);
      await page.getByRole("button", { name: "Send code" }).click();
      const otp = await readOtp(email);
      await waitForCaptchaReady(page, "Verify");
      await page.getByPlaceholder("123456").fill(otp);
      await page.getByRole("button", { name: "Verify" }).click();
    },
  });
  expect(tokens.access_token.split(".")).toHaveLength(3); // a JWT

  // refreshTokens works and rotates the refresh token.
  const refreshed = await refreshTokens({ apiUrl: API_ORIGIN, clientId, refreshToken: tokens.refresh_token });
  expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);
  expect(refreshed.access_token.split(".")).toHaveLength(3);

  // GET /v1/me with the bearer returns the email (verified through the real JWKS path).
  const meRes = await fetch(`${API_ORIGIN}/v1/me`, {
    headers: { authorization: `Bearer ${refreshed.access_token}` },
  });
  expect(meRes.ok).toBeTruthy();
  const me = (await meRes.json()) as { email: string };
  expect(me.email).toBe(email);

  // POST /v1/devices with the bearer and the device id returns 201.
  const deviceId = randomUUID();
  const devicesRes = await fetch(`${API_ORIGIN}/v1/devices`, {
    method: "POST",
    headers: { authorization: `Bearer ${refreshed.access_token}`, "content-type": "application/json" },
    body: JSON.stringify({ id: deviceId, name: "e2e-desktop", platform: "linux", arch: "x64", appVersion: "1.0.0" }),
  });
  expect(devicesRes.status).toBe(201);

  // The device gate (requireDevice, which only /v1/events runs behind —
  // /v1/me is requireUser-only, see apps/api/src/middleware.ts) still
  // rejects an unregistered device id on the same token.
  const eventsRes = await fetch(`${API_ORIGIN}/v1/events`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${refreshed.access_token}`,
      "x-device-id": randomUUID(),
      "content-type": "application/json",
    },
    body: "[]",
  });
  expect(eventsRes.status).toBe(403);
  expect((await eventsRes.json()).error).toBe("device_unknown");

  // POST /v1/events with a batch built by the REAL toLlmCallEvent (the one
  // function that decides what an llm_calls row is allowed to send) —
  // registered device this time, so the gate above passes. Posting the same
  // batch twice must not duplicate rows: `INSERT OR IGNORE` in the route.
  const llmRow: LlmCallEventInput = {
    id: 1,
    label: "narrate",
    provider: "openrouter",
    model: "m/a",
    stage: "narration",
    inputTokens: 10,
    outputTokens: 5,
    cachedTokens: 0,
    costUsd: 0.001,
    latencyMs: 500,
    ok: true,
    error: null,
    createdAt: "2026-09-29 00:00:00",
  };
  const event = toLlmCallEvent(llmRow, deviceId);
  const postEventBatch = () =>
    fetch(`${API_ORIGIN}/v1/events`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${refreshed.access_token}`,
        "x-device-id": deviceId,
        "content-type": "application/json",
      },
      body: JSON.stringify([event]),
    });

  const firstEventsPost = await postEventBatch();
  expect(firstEventsPost.ok).toBeTruthy();

  const secondEventsPost = await postEventBatch();
  expect(secondEventsPost.ok).toBeTruthy();
  // The route's `inserted` count is just the accepted batch size (see
  // apps/api/src/routes/events.ts), not the actual DB delta — so dedup has
  // to be verified against the table itself.
  const stored = dbExec(`select count(*) as n from events where id = '${event.id}'`);
  expect(Number((stored[0] as { n: number }).n)).toBe(1);

  // revokeToken works, and a refresh afterwards fails with invalid_grant.
  await revokeToken({ apiUrl: API_ORIGIN, clientId, refreshToken: refreshed.refresh_token });
  await expect(
    refreshTokens({ apiUrl: API_ORIGIN, clientId, refreshToken: refreshed.refresh_token }),
  ).rejects.toMatchObject({ code: "invalid_grant" });
});
