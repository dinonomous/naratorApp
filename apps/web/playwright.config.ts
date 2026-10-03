import { defineConfig, devices } from "@playwright/test";

// One config, one spec file, three golden-path tests (ponytail: no
// per-page suite). webServer starts both halves of the stack the tests
// drive: the API (local D1 migrate + seed the narator-desktop client, then
// `wrangler dev` on :8787) and the web app (`next dev` on :3000).
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  // The desktop-resume test can wait out email-otp's 60s/3 rate-limit
  // bucket (see e2e/auth.spec.ts, waitOutSignInRateLimit) before it even
  // starts signing in.
  timeout: 90_000,
  use: {
    baseURL: "http://localhost:3000",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      // stdout/stderr tee'd to a log file (gitignored) so the OTP — printed
      // by sendVerificationOTP because RESEND_API_KEY is unset in .dev.vars
      // — can be read back by the test. No test-only endpoint for this.
      command:
        "pnpm db:migrate:local && pnpm seed:client && pnpm exec wrangler dev 2>&1 | tee .wrangler-e2e.log",
      cwd: "../api",
      url: "http://localhost:8787/health",
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      command: "pnpm dev",
      url: "http://localhost:3000/",
      reuseExistingServer: !process.env.CI,
      timeout: 60_000,
      env: {
        NEXT_PUBLIC_API_URL: "http://localhost:8787",
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "1x00000000000000000000AA",
      },
    },
  ],
});
