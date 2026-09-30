# Account and telemetry

Sign-in to `apps/api` (OAuth 2.1 + PKCE over a loopback redirect), the session state machine, token storage, the two gates that block paid work when signed out, device registration and the closed-beta `not_invited` state, and the telemetry outbox with its allowlist.

The server side (endpoints, rate limits, beta role) is documented in `apps/api/README.md` ("Facts the other apps depend on"), [INFRA](../INFRA.md) and [LICENSING](../LICENSING.md) §6-7. This doc covers only the desktop client.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/account/oauth.ts` | Electron-free PKCE + loopback login, token refresh and revoke |
| `apps/desktop/main/features/account/session.ts` | State machine, sealed refresh token, single-flight refresh, device registration, gates |
| `apps/desktop/main/features/account/api.ts` | `apiFetch`: bearer + `x-device-id`, one retry after 401, `device_revoked` handling |
| `apps/desktop/main/features/account/router.ts` | `account.*` tRPC procedures |
| `apps/desktop/main/features/account/telemetry.ts` | Outbox queue, opt-out, `llm_calls` watermark sync, flush |
| `apps/desktop/main/features/account/telemetryEvents.ts` | Electron-free event shapes and THE allowlist mapping |
| `apps/desktop/main/shared/db/repository/analyticsOutbox.ts` | Outbox persistence (10,000-row cap) |
| `apps/desktop/main/core/config.ts` | `API_URL`, `WEB_URL`, `OAUTH_CLIENT_ID`, `AUTH_REQUIRED` |
| `apps/desktop/renderer/components/account/AccountGate.tsx` | The sign-in / offline / device-limit / not-invited screens |
| `apps/desktop/tools/checks/pkce.check.ts`, `telemetry.check.ts` | Pin the login flow and the allowlist |

## When auth applies

`AUTH_REQUIRED = app.isPackaged || NARATOR_AUTH=on`. Dev runs without sign-in unless `NARATOR_AUTH=on`, so the everyday loop does not need `apps/api` running. `API_URL`/`WEB_URL` are `https://narrator-api.dineshwar.me` / `https://narrator.dineshwar.me` when packaged, otherwise `NARATOR_API_URL` (default `http://localhost:8787`) and `NARATOR_WEB_URL` (default `http://localhost:3000`). The OAuth client id is the constant `narator-desktop`.

## Login flow (`oauth.ts`)

RFC 8252 loopback with PKCE. No token ever travels in a URL.

```
login()                                              browser                    apps/api
  │ verifier = base64url(32 random bytes); challenge = S256(verifier)
  │ state    = base64url(32 random bytes)
  │ listen 127.0.0.1:0  (one-shot)   redirect_uri = http://127.0.0.1:<port>/callback
  │ shell.openExternal(<API>/api/auth/oauth2/authorize?response_type=code&client_id&redirect_uri
  │                     &code_challenge&code_challenge_method=S256&state
  │                     &scope=openid offline_access&resource=<API_URL>) ──────►
  │                                              user signs in on WEB_URL ◄────► api
  │ ◄──────── GET /callback?code=...&state=...  (302 to WEB_URL/desktop/signed-in)
  │ verify state (timingSafeEqual); wrong state: 400 for THAT request only, keep listening
  │ POST <API>/api/auth/oauth2/token  grant_type=authorization_code, code_verifier, resource ──►
  ▼ { access_token (JWT), refresh_token, expires_in }
```

- `resource=<API_URL>` (RFC 8707) must be sent on **both** `/authorize` and `/token`, or the server issues an opaque access token instead of a JWT.
- The loopback listener times out after 5 minutes (`timeout` error), honours an `AbortSignal` (`cancelled`), and maps `error=access_denied` to `denied`.
- Loopback redirects match any port server-side (RFC 8252 §7.3), so the OS-assigned port is fine.
- `OAuthError.code`: `network` (offline), `invalid_grant` (refresh/code rejected: signed out server-side), `server`, `denied`, `timeout`, `cancelled`.
- `open` is injected (`shell.openExternal` from the router) so `oauth.ts` never touches electron, which is what lets `pkce.check.ts` and `apps/web`'s Playwright suite import it.
- Logout `revokeToken` is best-effort: local state is cleared even when the server is unreachable.

## Session state machine (`session.ts`)

`AccountState`: `signed_out | signing_in | signed_in | offline | device_limit | not_invited`.

```
              login()                    registerDeviceAndLoadMe()
signed_out ───────────► signing_in ───────────────────────────────► signed_in
   ▲  ▲                     │ error/cancel                             │  │
   │  └─────────────────────┘                                          │  │ refresh fails (network)
   │ invalid_grant / device_revoked / logout / removeDevice(self)      │  ▼
   └───────────────────────────────────────────────────────────────────┘ offline ──retry()/next refresh ok──► signed_in
   device registration:  409 device_limit ──► device_limit   (renderer offers Remove; a successful remove re-registers)
                         403 beta_invite_required ──► not_invited  (email/name from /v1/me; retry() after an invite)
```

- **Status** (`AccountStatus`): state, email/name/image/plan, `deviceId`, `devices` (populated only in `device_limit`), `error`, `authRequired`, `refreshTokenEncrypted` (drives Settings' unencrypted-storage warning). `account.events` streams snapshots; `account.status` seeds them. `withExtras` adds `telemetryEnabled` and `webUrl`.
- **Tokens**: the access token lives in **memory only**. The refresh token is sealed with `sealSecret` (safeStorage; see [LLM and settings](llm-and-settings.md)) into `app_settings['account.refreshToken']`. If it cannot be opened (a different keyring), it is treated as absent, not a crash loop.
- **Refresh**: single-flight (`refreshing` promise: every concurrent caller shares one), triggered when under 2 minutes remain (`REFRESH_MARGIN_MS`), or forced after a 401 (`forceRefresh`). The rotated refresh token is **stored before the promise resolves**, so a crash between "server rotated it" and "we saved it" cannot strand the app on a token the server already revoked as reused (the server has a 30 s reuse grace for a racing retry; outside it, reuse revokes the whole family). `invalid_grant` clears the stored token and goes `signed_out`; any other failure goes `offline` with the message.
- **Device**: a persistent UUID in `app_settings['account.deviceId']`, sent as `x-device-id` on every API call. `restoreSession()` at startup (not awaited by `background.ts`) refreshes and registers; it never throws, since the refresh and registration functions already set the right state.
- **Registration** (`POST /v1/devices` with `id, name=os.hostname(), platform, arch, appVersion`, then `GET /v1/me`): `409` means device limit (the response lists devices); `403 { error: 'beta_invite_required' }` means `not_invited` (closed beta: the API refuses devices for accounts without the beta role); a `403 device_revoked` on any call signs out locally (`checkDeviceRevoked`, and the same rule in `apiFetch`).
- **`retry()`**: from `offline` it re-runs `restoreSession`; from `not_invited` it forces a token refresh first, because the role rides in the access token, so a fresh invite needs a fresh token.
- **Device swap**: `account.removeDevice` maps the API's `429 swap_limit` (`retryAfter`) to a tRPC `TOO_MANY_REQUESTS`. Removing the current device signs out; removing another from `device_limit` re-registers this one.

### `apiFetch`

For any `/v1/*` call outside `session.ts` (telemetry, model manifest and blob download). Adds `authorization: Bearer` and `x-device-id`; on 401 forces one refresh and retries once; on a `device_revoked` 403 signs out.

## The two gates

| Gate | Function | Where it fires | Rule |
|---|---|---|---|
| Start gate | `requireSignedIn()` | `pipeline.run`, `pipeline.runChunk` (before `requireModelsReady()`) | Throws `Sign in to Narator first.` unless `signed_in` (only when `AUTH_REQUIRED`) |
| Paid-call gate | `requireAccountForPaidCall()` | Inside `getApiKey()` via `setAccountGate` | Allows `signed_in`, or `offline` **if the session was verified this launch** (`verifiedThisLaunch`); otherwise throws. No offline grace beyond that |

Why the paid-call gate is looser: a network blip that drops a verified session to `offline` must not kill a running stage. Offline since launch (never verified) still blocks. Because every paid call reads a key through `getApiKey`, this one line covers every paid path. Both are no-ops when `AUTH_REQUIRED` is false.

## Telemetry

`telemetry.ts` uploads to `POST /v1/events` in two streams.

| Stream | Source | Sync mechanism |
|---|---|---|
| Outbox events | `track(name, props)` -> `analytics_outbox` | Drained oldest-first in batches of 200; rows deleted only after a 2xx; a failure stops the flush and retries next time |
| `llm_calls` ledger | The same table the Usage page reads | An **id watermark** in `app_settings['telemetry.llmCallsSyncedTo']`, advanced only after a 2xx. No second write path |

Events emitted today: `app_started` (`background.ts`), `stage_completed` / `stage_failed` (`pipeline/run.ts`; failures carry `errorClass`), `model_download_completed` (`features/models/store.ts`), and one `llm_call` per ledger row.

- **Opt-out**: `telemetry.enabled` in `app_settings`, **on by default** (unset = on). `track()` is a no-op when off, so call sites fire and forget, and it never throws. Turning it back on jumps the watermark to the current max id only on a real off-to-on change, so calls made while opted out never upload, but a redundant "on" does not skip history that was never opted out.
- **Flush** (`flush()`): single-flight; does nothing unless enabled and `signed_in`. Triggered on every sign-in, every 5 minutes (`setInterval` in `background.ts`, `unref`'d), and once on quit capped at 3 s. Failures log a short line with no payloads.
- **Outbox cap**: newest 10,000 rows; an offline stretch loses the oldest events, not an unbounded `app.db`.
- **Deterministic ids**: an `llm_call` event id is `sha256(deviceId:llm:<rowId>)` reshaped into a valid UUID (version 8, RFC 4122 variant), so re-sending after a lost watermark dedupes server-side.

### The allowlist (`toLlmCallEvent`)

`telemetryEvents.ts` is THE mapping from an `llm_calls` row to what leaves the machine. It builds `props` from an explicit list, never by spreading the row, so a new column (a series slug, a prompt snippet) cannot leak by accident; it has to be added on purpose. Sent: `label, provider, model, stage, inputTokens, outputTokens, cachedTokens, costUsd, latencyMs, ok, errorClass`. **Not sent**: `seriesSlug`, `chapterNumber`, `servedBy`, `totalTokens`, and the error message (the input type deliberately omits them). `classifyError()` reduces error text to a label (`RateLimit`, `Timeout`, `Cancelled`, `Network`, `Auth`, `InvalidResponse`, `Error`) because a message can hold a file path. The rule for anything new: counts, models and durations, never content, slugs or paths.

## Gotchas

- `oauth.ts` and `telemetryEvents.ts` must stay electron-free; both are imported by `apps/desktop/tools/checks` and by `apps/web`'s Playwright suite by relative path.
- A dev machine with `NARATOR_AUTH` unset has `AUTH_REQUIRED` false, so **both gates are no-ops** and flush does nothing without a session. Test the gates with `NARATOR_AUTH=on`.
- `account.login` and `models.openWebUrl` call `shell.openExternal`; do not invoke them from a headless test run.
- The desktop and the API must agree on `resource=<API_ORIGIN>` byte for byte; `API_URL` is used for both.
- The `plan` field from `/v1/me` is displayed but nothing in `main/` branches on it.
