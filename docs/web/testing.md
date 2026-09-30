# Testing

The Playwright suite in `apps/web/e2e/`: how it boots the API and the web app, how it reads the sign-in code, why it waits out a rate limit, what each test covers, and how CI runs it.

## Key files

| Path | Role |
|---|---|
| `apps/web/playwright.config.ts` | Config; `webServer` starts the API (wrangler) and the web dev server |
| `apps/web/e2e/otp.ts` | Shared helpers: `readOtp`, `dbExec`, `waitForCaptchaReady`, `waitOutSignInRateLimit`, `signInWithEmailCode` |
| `apps/web/e2e/auth.spec.ts` | Sign-in, account page, desktop OAuth resume |
| `apps/web/e2e/beta.spec.ts` | Beta form and admin |
| `apps/web/e2e/home.spec.ts` | Homepage (no API calls) |
| `.github/workflows/ci.yml` | `web` job |
| `apps/api/.dev.vars.example` | Copied to `.dev.vars` in CI; leaves `RESEND_API_KEY` unset so OTPs are logged |
| `apps/web/eslint.config.mjs` | Lint config; ignores `e2e/**` |

Playwright is the web app's only test framework (no unit tests). The API has its own vitest suite; the desktop has `pnpm check` scripts.

## How the config boots the stack

`playwright.config.ts`: `testDir: ./e2e`, `workers: 1`, `fullyParallel: false`, `timeout: 90_000`, `baseURL: http://localhost:3000`, one `chromium` project, trace on failure. Two `webServer` entries:

| Server | Command (cwd) | Ready check | Notes |
|---|---|---|---|
| API | `pnpm db:migrate:local && pnpm seed:client && pnpm exec wrangler dev 2>&1 \| tee .wrangler-e2e.log` (`apps/api`) | `http://localhost:8787/health` | Migrates local D1, seeds the `narator-desktop` OAuth client, and tees stdout/stderr to `apps/api/.wrangler-e2e.log` (git-ignored) so tests can read the OTP |
| Web | `pnpm dev` (`apps/web`) | `http://localhost:3000/` | `next dev` with `NEXT_PUBLIC_API_URL=http://localhost:8787` and the Turnstile always-pass site key set explicitly |

`reuseExistingServer: !process.env.CI`: locally an already-running API or dev server is reused (its state and rate-limit counters included); in CI both are started fresh. Each has a 60 s startup timeout.

The tests run against `next dev`, not a production build.

## Reading the OTP without a test endpoint

The API's `sendVerificationOTP` logs `[dev] email OTP for <email>: <code>` when `RESEND_API_KEY` is unset (which `.dev.vars.example` leaves it). `readOtp(email)` polls `apps/api/.wrangler-e2e.log` every 500 ms (up to 40 tries, about 20 s) with a regex on that line and returns the latest match. Design rule: no test-only backdoor in the API. Consequence: the API must have been started by this config (or otherwise tee to that exact log file), otherwise `readOtp` times out with "OTP ... never appeared".

`beta.spec.ts` also asserts the log contains `[dev] email to <email>` after submit (the API's confirmation email in dev mode).

`dbExec(sql)` runs `wrangler d1 execute narator --local --json --command <sql>` in `apps/api` to insert devices, look up user ids, count events and promote an admin (`UPDATE user SET role='admin'`). It shells out with `execFileSync`, so the SQL is not parameterised (fine for generated test emails).

## Turnstile wait

`waitForCaptchaReady(page, buttonName)` waits up to 20 s for a button to become enabled. Even Cloudflare's always-pass key round-trips to `challenges.cloudflare.com` before calling `onSuccess`, and tokens are single-use, so after each submit the button is disabled until a fresh token arrives. Tests need internet access for this.

## The rate-limit wait

Better Auth's email-OTP plugin registers its own limit on `/sign-in/email-otp` and on sending a code: 3 requests per 60 s window per IP, overriding the generic sign-in rule. Every test signs in from the same IP (`127.0.0.1` locally, `::1` on GitHub runners), so consecutive tests share a bucket. The bucket window slides forward on each call, so a fixed sleep is unreliable.

`waitOutSignInRateLimit(slotsNeeded = 1)` polls the local D1 `rate_limit` table (keys like `%|/sign-in/email-otp` and `%|/email-otp/send-verification-otp`, IP-agnostic) every 500 ms, up to 130 tries, until every row has `count + slotsNeeded <= 3` or `last_request` is older than 60 s. Tests that deliberately submit a wrong code first pass `2`. Local D1 persists between runs, which is why a quick re-run would otherwise start with a full bucket. That wait is why the per-test timeout is 90 s.

## What each test covers

`e2e/auth.spec.ts`

- **email-code sign-in, its cookie, and a wrong code:** a wrong code shows an alert and stays on `/sign-in`; the right code lands on `/account` showing the email; the `better-auth.session_token` cookie is `httpOnly` and `SameSite=Lax`.
- **account page: remove a device, then delete the account:** two devices inserted via SQL show up; Remove drops one; Delete account (confirm dialog accepted) lands on `/sign-in`; `/account` then redirects to `/sign-in`.
- **desktop OAuth resume through the loopback:** runs the real desktop `startLoopbackLogin` (imported from `apps/desktop/main/features/account/oauth.ts`) with Playwright as the "browser": `/sign-in?...` appears, the code is entered, tokens come back (a 3-part JWT); `refreshTokens` rotates the refresh token; `GET /v1/me` with the bearer returns the email; `POST /v1/devices` returns 201; `POST /v1/events` from an unregistered device returns 403 `device_unknown`; a batch built by the real `toLlmCallEvent` is accepted and posting it twice stores one row; `revokeToken` then makes refresh fail with `invalid_grant`. Much of this checks the API, using the web sign-in as its entry point.

`e2e/beta.spec.ts`

- **full flow, keyboard only after the first click:** name, email, OTP, then letters and Enter through every question, Ctrl+Enter to submit; asserts "on the list", the summary and the dev email log line.
- **validation: bad email, wrong code, required choice with nothing picked:** "looks off" on a bad email; a wrong code errors and stays on "Check your inbox."; skipping the optional platforms question; Enter on an empty required choice shows "Pick one".
- **already signed in skips the email and code steps:** after a normal sign-in, `/beta` shows "Signed in and verified" and Continue goes to platforms.
- **admin: non-admin sees Admins only, then promoted admin can invite:** submits an application via `page.evaluate(fetch)`, signs in as a second user (sees "Admins only."), promotes that user with SQL, reloads, and Invite flips the row to "Invited".

`e2e/home.spec.ts` (no API involved)

- **home renders the h1 and every section heading:** h1 contains "Chapter in." and nine section headings are visible.
- **nav "Join the beta" links to /beta.**
- **narrator tabs: click and arrow keys swap the clip and its voice:** default Riot clip src and text, click Descent, ArrowDown moves focus and selection to Witness.
- **hero plays the real chapter clip with captions and a sound toggle:** clip src, first caption, "Hear it" becomes "Sound on" and the video unmutes.
- **FAQ details toggle:** a question's `<details>` opens and closes.
- **no horizontal scroll at phone width, and no console errors:** 390 px viewport, `scrollWidth <= clientWidth`, no `console.error` or page errors.

That is 13 tests (3 + 4 + 6). `docs/HOMEPAGE.md` mentions 12; it predates the last additions.

## Running

```bash
pnpm -C apps/web exec playwright install chromium   # once
pnpm -C apps/web test:e2e                           # boots API + web unless already running
pnpm -C apps/web exec playwright test e2e/home.spec.ts   # homepage only (still boots both servers)
```

Prerequisites: `pnpm install` for `apps/web` and `apps/api`; `apps/api/.dev.vars` exists (`cp apps/api/.dev.vars.example apps/api/.dev.vars`); ports 3000 and 8787 free (or occupied by your own compatible servers); internet for Turnstile. Do not run e2e while another session holds those ports and stale state. Failure traces are in `apps/web/test-results/` (git-ignored).

## CI (`.github/workflows/ci.yml`, job `web`)

`ubuntu-latest`, pnpm 10, Node 24 with pnpm cache. Steps:

1. `pnpm install --frozen-lockfile --filter ./apps/web... --filter ./apps/api...` (the API is installed because e2e boots it);
2. `cp apps/api/.dev.vars.example apps/api/.dev.vars`;
3. `pnpm -C apps/web typecheck`;
4. `pnpm -C apps/web lint`;
5. `pnpm -C apps/web exec playwright install --with-deps chromium`;
6. `pnpm -C apps/web test:e2e`.

`CI` is set, so no server reuse. The same workflow has separate jobs for the API, desktop and Terraform; deployment is not part of it ([deployment.md](deployment.md)).

## Gotchas

- `auth.spec.ts` imports `apps/desktop/main/features/account/oauth.ts` and `telemetryEvents.ts` by relative path. They must stay Electron-free, and CI does not install the desktop's dependencies, so any new import in those files that needs an installed package breaks the web job.
- The comment at the top of `playwright.config.ts` ("one spec file, three golden-path tests") is stale; there are three spec files.
- Tests create real users in the local D1 (`e2e-...@example.com`) and never clean up; delete `apps/api/.wrangler/state` to reset.
- A flaky "OTP never appeared" usually means the API was started outside this config, so nothing is writing `.wrangler-e2e.log`.
