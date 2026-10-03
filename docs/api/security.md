# Security

This document is the threat-model summary for the API: how tokens, cookies, CSRF, captcha, rate limits and secrets are handled, every `audit_log` kind the code writes, and what is deliberately not prevented.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/index.ts` | Secure headers, CORS, mounts the `/v1` Origin check (`middlewares/origin.ts`) and body limit |
| `apps/api/src/middlewares/auth.ts` | JWT verification, JWKS throttle, rate limit |
| `apps/api/src/services/devices.ts` | Country-jump flag, device caps, swap cap |
| `apps/api/src/services/auth.ts` | Captcha, OTP limits, ban hook, token lifetimes |
| `apps/api/src/services/models.ts` | Model rate limits and download flags |
| `apps/api/src/db/schema.ts` | `audit_log` |
| `../LICENSING.md` (section 2) | The product threat model (why keys and devices matter) |
| `../INFRA.md` | Where secrets live and how they are rotated |

## What is being protected

1. **Model decryption keys and blobs:** the product's IP. Only an invited, signed-in account with a registered device may obtain them (see [model-delivery.md](model-delivery.md)).
2. **User accounts and tokens.**
3. **Account sharing limits** (two devices, three swaps per 30 days).
4. **Telemetry privacy** (nothing server-side inspects content; see [telemetry.md](telemetry.md)).

## Controls

### Tokens

| Control | Detail |
|---|---|
| Asymmetric access tokens | EdDSA JWTs, 15 min, verified with `iss`, `aud`, algorithm pinned to `EdDSA`, 30 s clock tolerance. Anything else is a uniform `401` |
| Refresh rotation | 30-day refresh tokens rotate each use; a replay after a 30 s grace revokes the whole family |
| PKCE and loopback | No secret in the desktop; the code is single-use and bound to the verifier; no token in any URL; no custom URL scheme |
| Key rotation | 90-day JWKS rotation, 30-day overlap; unknown-`kid` refetch throttled to once per 60 s per isolate |
| Sign-out everywhere | Deletes sessions and OAuth token rows (JWTs already issued live to their expiry) |
| Ban | Deletes sessions (admin plugin) and OAuth tokens (hook in `auth.ts`) |
| Signing key at rest | `jwks.private_key` is stored encrypted with `BETTER_AUTH_SECRET` by the jwt plugin |

### CSRF and CORS

- Cookie sessions are attached by the browser, so every cookie-authenticated mutating `/v1` request must carry `Origin: WEB_ORIGIN`, else `403 forbidden_origin`. Hono's `csrf()` is not used because it ignores JSON. Bearer requests skip the check.
- CORS allows only `WEB_ORIGIN` with credentials.
- `secureHeaders()` adds Hono's default set of security headers to every response.
- Better Auth's `trustedOrigins` is `[WEB_ORIGIN]`, and its own origin/CSRF handling applies to `/api/auth/*`.

### Captcha and sign-in abuse

- Cloudflare Turnstile is required (header `x-captcha-response`) on `/sign-in/social`, `/sign-in/email-otp` and `/email-otp/send-verification-otp`. Verification calls Cloudflare's siteverify with the client IP and times out at 10 s, failing closed.
- OTP: 6 digits, 5 minute expiry, 3 allowed attempts, and the plugin's 3-per-60-s-per-IP rule on its endpoints.
- Better Auth rate limiting is enabled with database storage; the client IP is taken from `cf-connecting-ip`.

### Rate limits (summary)

| Scope | Limit | Where |
|---|---|---|
| Every `requireUser` route | 120 requests / 60 s per user (Workers Rate Limiting binding) | `middlewares/auth.ts` |
| `/api/auth/*` | Better Auth limiter (per IP and path), OTP rule | `auth.ts` |
| Manifest fetch | 30 / hour / device, audited | `models.ts` |
| Model download | flag (not block) above 10 per model per device per 24 h | `models.ts` |
| Devices | 2 active per account; 3 removals per rolling 30 days | `devices.ts` |
| Events | 200 per batch, 8 KiB per event props | `events.ts` |

### Secrets

Seven Worker secrets (`BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`, `TURNSTILE_SECRET_KEY`, `BETA_NOTIFY_TO`, `MODEL_KEY_MASTER`) are stored as GitHub `production` environment secrets and uploaded on each deploy. Locally they come from the git-ignored `apps/api/.dev.vars`. No secret is in `wrangler.toml`. `BETTER_AUTH_SECRET` and `MODEL_KEY_MASTER` **must never change** once live: the first signs sessions and encrypts the JWKS private keys, the second wraps every stored model key. The publisher reads the master from the environment or `.dev.vars`; never paste it into commands or logs. Procedures: [../INFRA.md](../INFRA.md).

### Input handling

All request bodies are validated with zod (`.strict()` for the beta form). SQL goes through Drizzle parameters; the one raw fragment (`json_extract(meta, '$.name') = ${name}`) is parameterised. Device ids, event ids are UUID-validated; `X-App-Version` is regex-validated.

## Audit log kinds

Every `audit_log.kind` written anywhere in `apps/api/src`:

| Kind | Written by | When | `device_id` | `meta` |
|---|---|---|---|---|
| `device_added` | `services/devices.ts` | New device registered | the device | none |
| `device_limit_hit` | `services/devices.ts` | Third device refused | null | none |
| `device_removed` | `services/devices.ts` | Device revoked (also the swap-cap counter) | the device | none |
| `country_jump` | `services/devices.ts` (`checkDevice`) | Another unrevoked device of the user was seen in a different country within 1 h | this device | none (`ip` and `country` columns set) |
| `logout` | `routes/me.ts` | `sign-out-everywhere` | null | `{everywhere: true}` |
| `models_fetched` | `services/models.ts` | Every served manifest call (also the rate counter) | the device | none |
| `models_rate_limited` | `services/models.ts` | Manifest call refused at 30 per hour | the device | none |
| `model_download` | `services/models.ts` | Every blob response (including each Range request) | the device | `{name, version, rangeStart}` |
| `model_download_flag` | `services/models.ts` | More than 10 downloads of one model by one device in 24 h | the device | `{name, count}` |

`docs/LICENSING.md` lists a `login` kind; no code writes it. Ban, invite, account deletion and beta submissions write **no** audit rows. Note that audit rows cascade away with the user.

Audit rows double as counters (swap cap, models rate limit, download flag), so deleting rows changes enforcement.

## What is deliberately NOT prevented

- **A banned or signed-out user's live JWT works for up to 15 minutes.** Verification is stateless by design, to avoid a D1 read per request.
- **Role changes lag by up to 15 minutes** for bearer callers (the role is a token claim).
- **Account sharing is limited, not eliminated.** A country jump is only flagged. Two people can share a two-device account; three swaps per 30 days is the cost of churn.
- **Heavy downloads are flagged, never blocked** (a legitimate resumed download must not break).
- **No tamper defence for the desktop app itself.** Once a key reaches a running client it can be extracted from process memory; the design goal is to stop casual copying and unauthenticated redistribution, not a determined attacker (see [../LICENSING.md](../LICENSING.md)).
- **Deleting your account resets the counters** (devices and audit rows cascade), so a deleted-and-recreated account gets fresh device slots. This is bounded by sign-in cost (captcha, OTP, and the beta invite being tied to the old user id).
- **The rest of the stock Better Auth surface is reachable** (`/api/auth/sign-up/email`, `change-email`, admin endpoints, OAuth client management). Email/password is not enabled; admin endpoints require an admin session. Captcha covers only the three configured endpoints. If you add plugins or options, re-audit the path list.
- **`/health` and `/api/auth/jwks` are public** by nature.
- **`GET /v1/devices` returns `lastIp`** for the caller's own devices to the caller.
- **Events content is not inspected server-side** ([telemetry.md](telemetry.md)).
- **The beta applicant email and answers** are emailed in plain text to `BETA_NOTIFY_TO`.

## Gotchas when changing security-relevant code

- New `/v1` routes must add `requireUser` (and `requireDevice` if bearer-only semantics are needed). Routes that return keys or bytes must also refuse cookie sessions themselves.
- Adding a new mutating cookie path: make sure the Origin check still covers it (it applies to all of `/v1/*`, not `/api/auth/*`).
- Changing token lifetimes changes both the ban window and how quickly role changes propagate.
- Changing `API_ORIGIN` invalidates `aud`/`iss` for all issued tokens and the resource row.
