# Security audit (production readiness)

Scope: `apps/api/src`, `apps/web/app`, `apps/desktop/main`, `.github/workflows`, `pnpm audit --prod` for api and web. Read-only, code-verified; nothing was run against live systems. Findings already in `operations.md` and `api-web-code-quality.md` (O-3 desktop CVEs, A-3 OTP logged, A-11 token lifetime after ban, A-18 body size, W-11 web security headers) are not repeated.

## Summary

No Critical or High findings. Auth is solid: pinned-algorithm JWT verification, uniform 401s, strict zod input, parameterised SQL, cookie-vs-bearer separation on key routes, hardened Electron `webPreferences` basics. The open items are hardening gaps: 3 Medium, 5 Low.

| Severity | Count |
|---|---|
| Critical | 0 |
| High | 0 |
| Medium | 3 |
| Low | 5 |

## Findings

### S-1 (Medium): `POST /v1/events` bypasses the closed beta and the device check for cookie sessions
- File: `apps/api/src/routes/events.ts`, `apps/api/src/middleware.ts` (`requireDevice`), `apps/api/src/db/schema.ts` (`events.deviceId`)
- Issue: `requireDevice` does `if (via !== "bearer") return next()`. `events` never refuses cookie sessions (unlike `models.ts`). `deviceId` is taken from the unvalidated `x-device-id` header and the column has no foreign key. Sign-in is open to anyone (OTP or Google), and the beta gate (`BETA_CLOSED`) sits only on `POST /devices`.
- Exploit: anyone signs up, then scripts `POST /v1/events` with the cookie, `Origin: https://narrator.dineshwar.me` (a non-browser client sets any Origin) and a fake `x-device-id`. Each request carries 200 events of up to 8 KiB, at 120 requests/min, so about 190 MB/min goes into D1 (10 GB cap, bills per row written). It also pollutes the telemetry ledger.
- Fix: in `events.ts`, return 403 `bearer_required` when `via !== "bearer"`, like `models.ts`. Better, make `requireDevice` fail closed for cookie sessions on routes that need a device. Add a per-user daily event cap.
- Effort: S

### S-2 (Medium): The desktop renderer has no CSP, no sandbox and a broad IPC surface
- File: `apps/desktop/main/core/window.ts:87-94`, `apps/desktop/main/preload.ts`, `apps/desktop/main/features/library/routers/files.ts:36-40` (`files.import`)
- Issue: `contextIsolation: true` and `nodeIntegration: false` are right, but `sandbox: false` is set and no CSP exists anywhere (grep found no `Content-Security-Policy` or `onHeadersReceived`). The preload exposes every tRPC procedure to any script in the page. `files.import` takes any absolute path (`z.string()`), copies the file into storage and returns a media URL with the token, so any script running in the renderer can read any file the user can read. The window handlers do stop popups and off-origin navigation.
- Exploit: series titles, chapter names and cast names come from scraped sites (webtoons, mangadex). If a renderer sink ever renders one as HTML, the script calls `files.import("/home/u/.ssh/id_ed25519")`, fetches the returned URL and sends it out with `fetch`. I found no `dangerouslySetInnerHTML` sink in the renderer's data paths, so this is defence in depth, not a live XSS. Needs confirmation with a `dangerouslySetInnerHTML`/`innerHTML` grep of `renderer/` (not run here).
- Fix: set a CSP (`default-src 'self'`, `img-src/media-src 'self' http://127.0.0.1:*`, `connect-src 'self' http://127.0.0.1:*`, no `unsafe-eval` in the packaged build) through `session.defaultSession.webRequest.onHeadersReceived`. Accept import paths only from the main-process file dialog or from paths registered by `webUtils.getPathForFile` for a dropped file. Consider the sandboxed preload that electron-trpc 0.7 supports through `contextBridge`.
- Effort: M

### S-3 (Medium): Beta application edits email the operator with no limit
- File: `apps/api/src/routes/beta.ts` (`POST /beta/applications`)
- Issue: every submit, first or update, sends an email to `BETA_NOTIFY_TO` carrying applicant-controlled `name` (subject) and free text (body). The only limit is the generic 120 requests/min per user, and any signed-in user may apply.
- Exploit: a script signs in with a throwaway address and updates the application 120 times per minute. This floods the operator's inbox, burns the Resend quota (which also blocks sign-in OTP emails) and puts attacker text in the operator's mail.
- Fix: send the operator email only on first submit, or keep a per-user `updated_at` cooldown (for example one email per hour). Strip newlines from `name` before it goes into the subject.
- Effort: S

### S-4 (Low): Model download URL check is a prefix match, so the bearer token can go to a lookalike host
- File: `apps/desktop/main/features/models/store.ts:270-272`
- Issue: `entry.url.startsWith(API_URL)` is true for `https://narrator-api.dineshwar.me.evil.example/x`, and `apiFetch` then attaches the bearer token to the request. Manifest URLs come from the authenticated API (`model_versions.url`, operator-written), so exploitation needs a hostile or compromised manifest row.
- Exploit: a poisoned `model_versions.url` collects every signed-in user's access token on the next download.
- Fix: compare `new URL(entry.url).origin === new URL(API_URL).origin`. Require `https:` for any external URL, and never send `Authorization` to a foreign host.
- Effort: S

### S-5 (Low): One stolen desktop access token can delete the account
- File: `apps/api/src/routes/me.ts` (`DELETE /me`, `POST /me/sign-out-everywhere`)
- Issue: both accept a bearer JWT. The comment in the file accepts this for sign-out. `DELETE /me` cascades the user's devices, audit rows and events with no confirmation or fresh-auth step. Deletion also resets the device swap counters (already documented as a trade-off).
- Exploit: malware or a leaked token from the desktop (15 minute window) deletes the account, or is used to wipe the user's device slots and churn the counters.
- Fix: make `DELETE /me` cookie-only (return 403 for `via === "bearer"`) and require a recent session, or an email OTP, first.
- Effort: S

### S-6 (Low): Model keys and blobs are not re-checked against the beta role
- File: `apps/api/src/routes/models.ts` (`GET /models`, `GET /models/:name/:version/blob`), `apps/api/src/routes/devices.ts`
- Issue: the invite check exists only when a device registers. `/v1/models` only requires a valid user and an unrevoked device. If an invite is withdrawn (role reset to `user`) or a ban is applied, the existing device keeps getting keys until the JWT expires, and after that as long as the user can still sign in (a demoted role is not banned).
- Exploit: a removed beta tester keeps re-downloading models and fresh keys indefinitely with the device they already registered.
- Fix: in `models.ts`, when `BETA_CLOSED === "true"` require `role` in `beta` or `admin`, or revoke the user's devices when the role is removed.
- Effort: S

### S-7 (Low): GitHub Actions use mutable tags, and the deploy job hands every production secret to a third-party action
- File: `.github/workflows/deploy-api.yml:22-68`, `build.yml`, `ci.yml`
- Issue: every action is pinned to a tag (`@v4`, `cloudflare/wrangler-action@v3`, `hashicorp/setup-terraform@v3`), not a commit SHA. `deploy-api.yml` gives `CLOUDFLARE_API_TOKEN` and the seven Worker secrets (including `MODEL_KEY_MASTER` and `BETTER_AUTH_SECRET`) to that job. `build.yml` has no `permissions:` block, so the workflow token gets the repository default. Good news: no `pull_request_target`, no `${{ github.event.* }}` interpolated into `run:` steps, and `ci.yml` and `deploy-api.yml` set `contents: read`.
- Exploit: a compromised tag of `wrangler-action` or `setup-node` exfiltrates the production secrets on the next deploy. The keys wrap every stored model key, so the loss cannot be rotated without re-encrypting all models.
- Fix: pin actions to full SHAs (Dependabot can bump them). Add `permissions: contents: read` to `build.yml`. Scope the Cloudflare token to Workers, D1 and R2 for this account only.
- Effort: S

### S-8 (Low): `pnpm audit --prod` findings for api and web
Only two advisories have paths under `apps__api` or `apps__web` (the other 65 of the workspace's 67 are the desktop, covered by O-3):
- `sharp <0.35.4` (high) via `apps__web>next>sharp`. The Next image optimizer decodes images with it. `next.config.ts` is empty, so there are no `remotePatterns` and only bundled files are optimised. Exposure is low. Fix: add a root `pnpm.overrides` entry for `sharp >=0.35.4` (or bump `next`). Effort: S
- `esbuild <=0.24.2` (moderate) via `apps__api>better-auth>drizzle-kit>@esbuild-kit`. This is a build-time tool, not in the deployed Worker bundle. The dev-server CORS advisory applies only if someone runs the tool's dev server. Fix: override `esbuild`. Effort: S

## Needs confirmation
- Whether the Better Auth `emailOTP` limit of 3 attempts holds against `POST /api/auth/email-otp/check-verification-otp` and `verify-email`, which the Turnstile captcha does not cover (`auth.ts` lists three endpoints). Confirm with a live test on staging: 4 wrong guesses, then the right code.
- Whether the `oauthProvider` plugin accepts a `redirect_uri` on `127.0.0.1` with a port other than the seeded `53682` (`scripts/seed-client.ts` registers a fixed port, while `oauth.ts` listens on port 0). This is a functionality and RFC 8252 matching question. If the plugin matches loopback ports loosely, that is the intended design; if it matches exactly, sign-in works only by a route I did not trace.
- The `rel="noopener noreferrer"` attribute on the applicant-supplied channel link in `apps/web/app/admin/beta/AdminBeta.tsx` (the `safeHref` scheme check is verified; the `rel` on the anchor was not read).

## Verified clean (no finding)
- **Authz**: every `/v1` route uses `requireUser`. `/admin/beta*` checks `role === "admin"` on the server (JWT claim or DB role for cookies). Devices are looked up by id and `userId`, so no IDOR. `GET /me` and all device routes scope to the caller's `userId`.
- **Cookie vs bearer**: an invalid bearer never falls back to the cookie. The Origin check requires an exact `WEB_ORIGIN` match for cookie mutations, and a missing Origin is rejected. `/models` and the blob route refuse cookie sessions.
- **JWT**: `algorithms: ["EdDSA"]`, `iss`, `aud` are checked, and the forced JWKS refetch is throttled to one per 60 s per isolate.
- **SQL**: Drizzle parameters throughout; the single raw fragment (`json_extract(...) = ${name}`) is bound. `name` and `version` in the blob route are only used as bound query values (the R2 key comes from the row).
- **Web**: no `dangerouslySetInnerHTML` anywhere in `apps/web`. The sign-in and consent redirects use a URL from the OAuth server response, never a query parameter (no open redirect). The admin page is gated by the API's 401 and 403.
- **Desktop**: media server binds to `127.0.0.1`, needs a 192-bit per-launch token, and resolves files only by asset id or panel id (no user-supplied paths, no traversal). `openPath` takes an enum. `openExternal` gets URLs built from config only. The loopback OAuth callback checks `state` with `timingSafeEqual`. No token or model key is logged (grep of `log.*` and `console.*`); the renderer status type has no key field. No secret patterns in tracked files.

## Done well
1. Token model: 15 minute EdDSA access tokens, refresh rotation with family revocation, PKCE with a loopback redirect and no secret in the desktop app.
2. Model keys never reach a cookie session, are wrapped under `MODEL_KEY_MASTER`, and live in desktop memory only.
3. Strict, small input schemas everywhere (`.strict()` on the beta form, UUID checks, size caps on event props) and parameterised SQL.
4. Electron basics: `contextIsolation` on, `nodeIntegration` off, `setWindowOpenHandler` deny, `will-navigate` locked to the app origin, refresh token sealed with `safeStorage` and flagged when the backend is `basic_text`.
5. CI hygiene: least-privilege `permissions`, no `pull_request_target`, deploy gated by a `production` environment, secrets kept out of `wrangler.toml` and the repo.
