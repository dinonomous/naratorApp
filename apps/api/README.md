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

## Schema generation

There is no working `@better-auth/cli generate` for the installed
`better-auth@1.7.6` / `@better-auth/oauth-provider@1.7.6`: the standalone
`@better-auth/cli` package tops out at `1.5.0-beta.13` on npm, and this
version of `better-auth` ships no CLI binary of its own. `src/db/schema.ts`
was instead hand-written against the **exact** field list for our plugin
config, read by calling `getAuthTables()` (from `@better-auth/core/db`, a
pure function of the `betterAuth()` options — no live DB needed) with the
same `jwt`/`oauthProvider`/`emailOTP`/`captcha`/`admin`/`rateLimit(database)`
plugins `src/auth.ts` uses. If plugin options change in a way that adds or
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
- Refresh rotation has a 30s reuse grace (a racing retry gets the same
  response); outside that window, reuse revokes the whole refresh family.
- The ban hook (`src/auth.ts` `databaseHooks.user.update.after`) revokes
  OAuth tokens — `admin.banUser` alone does not.
- The email-OTP plugin rate-limits sign-in at 3 attempts per 60s per IP.

## CSRF on `/v1`

Hono's `csrf()` only inspects form-submission content types, and every `/v1`
write here is JSON, so `src/index.ts` instead requires a matching `Origin`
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
