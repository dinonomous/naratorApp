import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { API_ORIGIN, LOG_PATH, dbExec, readOtp, signInWithEmailCode, waitForCaptchaReady, waitOutSignInRateLimit } from "./otp";

// The /beta form's three golden paths (docs/HOMEPAGE.md §7 stage 3), plus
// the admin list. OTP-reading and the rate-limit backoff are shared with
// auth.spec.ts via ./otp.ts, since both specs drive the same sign-in widget.

// Next's own router announcer is also role="alert" (empty, for a11y route
// changes) — scope to the one with actual text so a strict-mode locator
// doesn't see two matches.
function errorAlert(page: Page) {
  return page.getByRole("alert").filter({ hasText: /\S/ });
}

test("full flow, keyboard only after the first click", async ({ page }) => {
  await waitOutSignInRateLimit();
  const email = `e2e-beta-${randomUUID()}@example.com`;

  await page.goto("/beta");
  await page.getByRole("button", { name: "Let’s go" }).click();

  await page.getByPlaceholder("Your name or your channel's").fill("Beta Tester");
  await page.keyboard.press("Enter");

  await page.getByPlaceholder("you@example.com").fill(email);
  await waitForCaptchaReady(page, "Send me a code");
  await page.keyboard.press("Enter");

  const otp = await readOtp(email);
  await waitForCaptchaReady(page, "Verify");
  await page.getByLabel("6-digit code").fill(otp);
  await page.keyboard.press("Enter");

  // Q3 platforms (multi, optional): letter to pick, Enter to continue.
  await expect(page.getByRole("heading", { name: "Where will your recaps live?" })).toBeVisible();
  await page.keyboard.press("a");
  await page.keyboard.press("Enter");

  // Q4 size (single): a letter alone auto-advances.
  await expect(page.getByRole("heading", { name: "How big is the channel right now?" })).toBeVisible();
  await page.keyboard.press("b");
  await expect(page.getByRole("heading", { name: "How do you make recaps today?" })).toBeVisible();

  // Q5 method (single)
  await page.keyboard.press("a");
  await expect(page.getByRole("heading", { name: "What do you mostly recap?" })).toBeVisible();

  // Q6 genres (multi, required): letter then Enter.
  await page.keyboard.press("a");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "How many chapters a week do you want to push out?" })).toBeVisible();

  // Q7 volume (single)
  await page.keyboard.press("a");
  await expect(page.getByRole("heading", { name: "What language will the narration be in?" })).toBeVisible();

  // Q8 language (single, "English" isn't "other" so it auto-advances too)
  await page.keyboard.press("a");
  await expect(page.getByRole("heading", { name: "What will you run it on?" })).toBeVisible();

  // Q9 os (single)
  await page.keyboard.press("a");
  await expect(page.getByRole("heading", { name: "Anything else we should know?" })).toBeVisible();

  // Q10 notes (optional textarea): Ctrl+Enter submits.
  await page.getByPlaceholder("Honestly, the voices always sound bored…").fill("Great tool, love the vibe.");
  await page.keyboard.press("Control+Enter");

  await expect(page.getByRole("heading", { name: /on the list/i })).toBeVisible();
  await expect(page.getByText(/makes recaps for/)).toBeVisible();

  const log = readFileSync(LOG_PATH, "utf8");
  expect(log).toContain(`[dev] email to ${email}`);
});

test("validation: bad email, wrong code, required choice with nothing picked", async ({ page }) => {
  await waitOutSignInRateLimit(2); // this test makes two verify attempts: a deliberate wrong code, then the real one
  const email = `e2e-beta-${randomUUID()}@example.com`;

  await page.goto("/beta");
  await page.getByRole("button", { name: "Let’s go" }).click();
  await page.getByPlaceholder("Your name or your channel's").fill("Val Idator");
  await page.keyboard.press("Enter");

  // Bad email format.
  await page.getByPlaceholder("you@example.com").fill("not-an-email");
  await page.keyboard.press("Enter");
  await expect(errorAlert(page)).toHaveText(/looks off/);
  await expect(page.getByRole("heading", { name: "Where should the invite land?" })).toBeVisible();

  // Fix it and send the real code.
  await page.getByPlaceholder("you@example.com").fill(email);
  await waitForCaptchaReady(page, "Send me a code");
  await page.keyboard.press("Enter");
  const otp = await readOtp(email);

  // A wrong code shows the error and does not advance.
  await waitForCaptchaReady(page, "Verify");
  await page.getByLabel("6-digit code").fill(otp === "000000" ? "111111" : "000000");
  await page.keyboard.press("Enter");
  await expect(errorAlert(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Check your inbox." })).toBeVisible();

  // The real code advances.
  await waitForCaptchaReady(page, "Verify");
  await page.getByLabel("6-digit code").fill(otp);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Where will your recaps live?" })).toBeVisible();

  // Skip the optional platforms question.
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "How big is the channel right now?" })).toBeVisible();

  // Enter on a required single choice with nothing picked shows the error and doesn't advance.
  await page.keyboard.press("Enter");
  await expect(errorAlert(page)).toHaveText(/Pick one/);
  await expect(page.getByRole("heading", { name: "How big is the channel right now?" })).toBeVisible();
});

test("already signed in skips the email and code steps", async ({ page }) => {
  await waitOutSignInRateLimit();
  const email = `e2e-beta-${randomUUID()}@example.com`;
  await signInWithEmailCode(page, email);
  await expect(page).toHaveURL(/\/account$/);

  await page.goto("/beta");
  await page.getByRole("button", { name: "Let’s go" }).click();
  await page.getByPlaceholder("Your name or your channel's").fill("Already Signed In");
  await page.keyboard.press("Enter");

  await expect(page.getByText(email)).toBeVisible();
  await expect(page.getByText("Signed in and verified")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Check your inbox." })).toHaveCount(0);

  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("heading", { name: "Where will your recaps live?" })).toBeVisible();
});

test("admin: non-admin sees Admins only, then promoted admin can invite", async ({ page }) => {
  await waitOutSignInRateLimit();
  const applicantEmail = `e2e-applicant-${randomUUID()}@example.com`;
  await signInWithEmailCode(page, applicantEmail);
  await expect(page).toHaveURL(/\/account$/);

  // Submit an application directly (this test is about the admin page, not re-driving the form).
  const applicantBody = {
    name: "E2E Applicant",
    platforms: ["youtube"],
    size: "1k_10k",
    method: "by_hand",
    genres: ["action"],
    volume: "1_5",
    lang: "en",
    os: "windows",
  };
  const status = await page.evaluate(
    async ({ url, body }) => {
      const res = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return res.status;
    },
    { url: `${API_ORIGIN}/v1/beta/applications`, body: applicantBody },
  );
  expect(status).toBe(200);

  await waitOutSignInRateLimit();
  const adminEmail = `e2e-admin-${randomUUID()}@example.com`;
  await signInWithEmailCode(page, adminEmail);
  await expect(page).toHaveURL(/\/account$/);

  await page.goto("/admin/beta");
  await expect(page.getByText("Admins only.")).toBeVisible();

  dbExec(`UPDATE user SET role='admin' WHERE email='${adminEmail}'`);
  await page.reload();

  const row = page.locator("tr", { hasText: applicantEmail });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Invite" }).click();
  await expect(row.getByText("Invited")).toBeVisible();
});
