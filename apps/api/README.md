# @narator/api

Cloudflare Worker (Hono + Better Auth + D1) — Stage 1 of the auth plan. See
`docs/LICENSING.md` and the plan for the full picture; this covers only what's
here.

## Setup

```bash
cp .dev.vars.example .dev.vars   # fill in real secrets later; Turnstile's
                                  # test key and RESEND_API_KEY="" both work for dev
pnpm -C apps/api db:generate     # only after editing src/db/schema.ts
pnpm -C apps/api db:migrate:local
pnpm -C apps/api dev
pnpm -C apps/api seed:client     # registers narator-desktop against local D1
```

## Layout

```
src/
  index.ts        # Worker entry: global middleware, route mounting, JSON notFound/onError
  config/         # env.ts (Env, AppEnv context types), secrets.ts (REQUIRED_SECRETS)
  middlewares/    # auth (requireUser, requireAdmin), device, origin, secrets
  routes/         # HTTP only: validate input, call a service, pick the status code
  services/       # business logic + D1 queries, one module per domain; auth.ts is Better Auth
  utils/          # pure helpers (version compare, key unwrap)
  db/             # schema.ts (Drizzle tables, the models) + index.ts (createDb, Db type)
tests/            # vitest against the real Worker, D1 and R2 (pool-workers)
scripts/          # operator scripts (seed-client, publish-model)
```

A new endpoint is a route plus a service function. Keep `c` (the Hono context) out of
services: they take `db`/`env` and plain values and return data or `{ error: "<code>" }`, so the
route alone decides the HTTP status. No controller layer: Hono's own guidance, since splitting
handlers from routes loses the path-param types.

## Schema generation

There is no working `@better-auth/cli generate` for the installed
`better-auth@1.7.6` / `@better-auth/oauth-provider@1.7.6`: the standalone
`@better-auth/cli` package tops out at `1.5.0-beta.13` on npm, and this
version of `better-auth` ships no CLI binary of its own. `src/db/schema.ts`
was instead hand-written against the **exact** field list for our plugin
config, read by calling `getAuthTables()` (from `@better-auth/core/db`, a
pure function of the `betterAuth()` options — no live DB needed) with the
same `jwt`/`oauthProvider`/`emailOTP`/`captcha`/`admin`/`rateLimit(database)`
plugins `src/services/auth.ts` uses. If plugin options change in a way that adds or
renames a field, re-run that dump and diff it against `schema.ts` — don't
guess.

## Facts the other apps depend on

- Loopback redirects match any port (RFC 8252 §7.3) — `scripts/seed-client.ts`
  registers one fixed URI, but the desktop app is free to bind an
  OS-assigned port at login time.
- The web sign-in page must `window.location.assign` the `url` a resumed
  auth-client call returns, to hand control back to `/oauth2/authorize`.
- The desktop app must send `resource=<API_ORIGIN>` on both `/authorize` and
  `/token` to get a JWT (not opaque) access token.
- Refresh rotation has a 300s reuse grace (a racing retry gets the same
  response); outside that window, reuse revokes the whole refresh family.
- The ban hook (`src/services/auth.ts` `databaseHooks.user.update.after`) revokes
  OAuth tokens and sets `user.tokens_revoked_at`, so existing bearer JWTs are rejected immediately;
  `admin.banUser` alone does not. `POST /v1/me/sign-out-everywhere` sets the same timestamp.
- The email-OTP plugin rate-limits sign-in at 3 attempts per 60s per IP.
- **`GET /v1/models`** (`src/routes/models.ts`), `requireUser` + `requireDevice`:
  - **Bearer only** — a cookie session gets `403 {error:"bearer_required"}` before any other
    logic runs, so a model decryption key can never reach the web app.
  - Requires an `X-App-Version` header (semantic-version-shaped, e.g. `1.2.0`); `400` if missing
    or unparseable.
  - Response: `{ minAppVersion, models: [{ name, version, file, url, sha256, size, encrypted,
    key? }] }`. Per model `name`, the newest `active` row whose `minAppVersion` the caller's
    `X-App-Version` clears — compared numerically dot-by-dot, never as strings. If the caller is
    below `env.MIN_APP_VERSION`, the response is `{ minAppVersion, updateRequired: true }` with no
    `models`.
  - `url` is `${API_ORIGIN}/v1/models/:name/:version/blob` for an R2-hosted row (`r2Key` set), or
    the row's own external `url` otherwise (e.g. Kokoro on GitHub).
  - `key` (base64, 32 bytes) is present only for an `encrypted` row, unwrapped from `wrappedKey`
    with `env.MODEL_KEY_MASTER` via WebCrypto AES-256-GCM (base64 `iv‖ciphertext‖tag`, the same
    layout `apps/desktop/main/ml/modelFormat.ts`'s `wrapKey`/`unwrapKey` use).
  - Writes a `models_fetched` audit row per call; more than 30 for one device in the last hour
    gets `429 {error:"rate_limited"}` plus one `models_rate_limited` audit row instead.
- **`GET /v1/models/:name/:version/blob`**, same auth (bearer + registered device; no
  `X-App-Version` needed): streams the row's R2 object (`404` if the row or its `r2Key` is
  missing). Supports HTTP `Range` — `206` with `Content-Range`/`Content-Length` for a ranged
  request, `200` otherwise; always sets `ETag: "<sha256>"` and `Accept-Ranges: bytes`. Writes a
  `model_download` audit row per call; past 10 downloads of one model by one device in 24h also
  writes `model_download_flag` (flagged, never blocked).
- **Beta application routes** (`src/routes/beta.ts`), all under `requireUser`:
  - `POST /v1/beta/applications` — body validated against the Answer contract
    in `docs/HOMEPAGE.md` §7 (unknown keys rejected). Upserts by the signed-in
    user's id; the applicant's email is always the user row's, never the body.
    Response: `{ ok: true, status: "pending" | "invited" | "declined" }`
    (the row's status *before* this submit, since submitting never changes it). Identical
    resubmits are no-ops; changed updates notify the admin at most once per 10 minutes.
  - `GET /v1/admin/beta` — admin role only (403 otherwise). Response:
    `{ applications: { userId, email, answers, status, createdAt, updatedAt }[] }`,
    newest first.
  - `POST /v1/admin/beta/:userId/invite` — admin role only. Sets that
    application's status to `invited` and the user's role to `beta` (never
    downgrades an existing `admin`). Idempotent. 404 if there is no
    application for that `userId`. Response: `{ ok: true }`.
  - To make yourself admin once you have an account:
    `wrangler d1 execute narator --remote --env production --command "UPDATE user SET role='admin' WHERE email='…'"`
- **Closed-beta gate.** While the `BETA_CLOSED` var is `"true"` (production), `POST /v1/devices`
  answers `403 { error: "beta_invite_required" }` unless the caller's role is `beta` or `admin`.
  With no device there are no model keys. The desktop maps this to the `not_invited` account state,
  and its "Check again" force-refreshes the access token, because the role rides in the token.
  An invite takes effect on the tester's next refresh, so within 15 minutes.
- Every `/v1` error is JSON `{ error: "<snake_code>" }`, including unknown routes
  (`404 not_found`) and crashes (`500 { error: "internal", reqId }`, where `reqId` is the
  `cf-ray` to find the logged stack). Every 429 sets `Retry-After` in seconds.
- `DELETE /v1/devices/:id` on an already-removed device answers `200 { ok: true }` and
  spends no swap.

## CSRF on `/v1`

Hono's `csrf()` only inspects form-submission content types, and every `/v1`
write here is JSON, so `requireSameOrigin` (`src/middlewares/origin.ts`) instead requires a matching `Origin`
header on any cookie-authenticated mutating request. Bearer requests (the
desktop app) skip this — they carry no forgeable cookie.

## Desktop client

`narator-desktop` is a **public** client (`token_endpoint_auth_method:
"none"`), PKCE-required, `skip_consent: true`, `application_type: "native"`,
scopes `openid offline_access`, grant types `authorization_code` +
`refresh_token`. One redirect URI is registered
(`http://127.0.0.1:53682/callback`); the port is never matched against (any
loopback port works), so the desktop app is free to bind an OS-assigned port
at runtime. It must pass `resource=<API_ORIGIN>` on `/authorize` and `/token`
to get JWT (not opaque) access tokens.
