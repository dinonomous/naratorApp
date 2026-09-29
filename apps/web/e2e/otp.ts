import { expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

// Shared by auth.spec.ts and beta.spec.ts: both drive the same email-OTP +
// Turnstile sign-in widget and read the dev OTP back from the same wrangler
// log (see auth.spec.ts's original comment on readOtp for why — no
// test-only endpoint on the API).
export const API_DIR = path.resolve(__dirname, "../../api");
export const LOG_PATH = path.join(API_DIR, ".wrangler-e2e.log");
export const API_ORIGIN = "http://localhost:8787";

export function dbExec(sql: string): Record<string, unknown>[] {
  const out = execFileSync(
    "pnpm",
    ["exec", "wrangler", "d1", "execute", "narator", "--local", "--json", "--command", sql],
    { cwd: API_DIR, encoding: "utf8" },
  );
  const [{ results }] = JSON.parse(out) as { results: Record<string, unknown>[] }[];
  return results;
}

export async function readOtp(email: string): Promise<string> {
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
export async function waitForCaptchaReady(page: Page, buttonName: string) {
  await expect(page.getByRole("button", { name: buttonName })).toBeEnabled({ timeout: 20_000 });
}

// The emailOTP plugin registers its own rate limit for /sign-in/email-otp —
// window 60s, max 3 per IP (node_modules/better-auth/dist/plugins/email-otp/
// index.mjs), which overrides the generic 10s/3 "/sign-in/*" rule the core
// rate limiter would otherwise apply (plugin rules are checked after, and
// win). Tests hitting this path from the same 127.0.0.1 otherwise collide
// into one bucket. Rather than guess a sleep long enough to outlast the
// window (the bucket's window slides forward on every call inside it, so a
// fixed sleep measured from the wrong point is still flaky), poll the
// rate_limit row itself until it's aged out. `slotsNeeded` lets a test that
// makes more than one verify attempt (a deliberate wrong code, then the
// real one) wait for enough headroom, not just "not already at the cap".
export async function waitOutSignInRateLimit(slotsNeeded = 1) {
  // Both buckets (sending a code AND verifying it) cap at 3 per 60s, and the key's IP part is
  // whatever the runner connected from (127.0.0.1 locally, ::1 on GitHub's runners), so match any.
  const where = `key like '%|/sign-in/email-otp' or key like '%|/email-otp/send-verification-otp'`;
  for (let i = 0; i < 130; i++) {
    const rows = dbExec(`select count, last_request from rate_limit where ${where}`) as {
      count: number;
      last_request: number;
    }[];
    if (rows.every((r) => r.count + slotsNeeded <= 3 || Date.now() - r.last_request > 60_000)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

export async function signInWithEmailCode(page: Page, email: string) {
  await page.goto("/sign-in");
  await waitForCaptchaReady(page, "Send code");
  await page.getByPlaceholder("you@example.com").fill(email);
  await page.getByRole("button", { name: "Send code" }).click();

  const otp = await readOtp(email);
  await waitForCaptchaReady(page, "Verify");
  await page.getByPlaceholder("123456").fill(otp);
  await page.getByRole("button", { name: "Verify" }).click();
}
