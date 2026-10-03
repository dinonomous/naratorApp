# Authentication

This document covers how users and the desktop app prove who they are: the Better Auth setup in `apps/api/src/services/auth.ts`, the desktop OAuth 2.1 + PKCE loopback flow, JWT access tokens, refresh rotation, the web cookie session, and what a ban does.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/services/auth.ts` | `createAuth(env)`: every Better Auth option and plugin |
| `apps/api/scripts/seed-client.ts` | Registers the `narator-desktop` OAuth client and the resource row |
| `apps/api/src/middlewares/auth.ts` | Verifies the JWTs this file issues (JWKS cache, issuer/audience checks) |
| `apps/api/src/db/schema.ts` | `oauth_*`, `jwks`, `session`, `account`, `verification`, `rate_limit` tables |
| `apps/api/tests/oauth-flow.test.ts` | End-to-end proof of the flow below, including replay and ban |
| `apps/api/README.md` | The contract summary ("Facts the other apps depend on") |

## Better Auth configuration (`createAuth`)

| Option | Value | Why |
|---|---|---|
| `baseURL` / `basePath` | `API_ORIGIN` / `/api/auth` | The issuer of every token is `API_ORIGIN/api/auth`; `middleware.ts` hard-codes the same base path, keep them in sync |
| `database` | Drizzle adapter, `provider: "sqlite"`, `transaction: false` | D1 has no interactive transactions |
| `trustedOrigins` | `[WEB_ORIGIN]` | The web app may call auth endpoints with credentials |
| `socialProviders.google` | client id/secret from env | Web sign-in with Google |
| `advanced.ipAddress.ipAddressHeaders` | `["cf-connecting-ip"]` | Cloudflare's client IP, used by rate limiting and captcha |
| `advanced.crossSubDomainCookies` | enabled only when `COOKIE_DOMAIN` is non-empty | Currently empty in both environments |
| `rateLimit` | `enabled`, `storage: "database"` | Counts live in the `rate_limit` table; Workers have no shared memory |
| `databaseHooks.user.update.after` | on `banned === true`, delete the user's `oauth_refresh_token` and `oauth_access_token` rows | `admin.banUser` revokes sessions only; see "Ban" below |

### Plugins

| Plugin | Configuration | Notes |
|---|---|---|
| `jwt` | EdDSA key pairs; `rotationInterval` 90 days; `gracePeriod` 30 days | Keys live in the `jwks` table. The grace period keeps a rotated-out key in the JWKS so tokens issued just before rotation still verify |
| `oauthProvider` (`@better-auth/oauth-provider` 1.7.6) | `loginPage` = `WEB_ORIGIN/sign-in`; `consentPage` = `WEB_ORIGIN/consent`; `resources: [{ identifier: API_ORIGIN, name: "narator-api" }]`; access token 15 min; refresh token 30 days; `refreshTokenReuseInterval` 30 s; custom claims below | `narator-desktop` is `skipConsent`, the consent page exists for a future third-party client |
| `emailOTP` | 6 digits, expires in 5 min, 3 allowed attempts; sender uses Resend, or logs `[dev] email OTP for <email>: <otp>` when `RESEND_API_KEY` is empty | A failed send throws, so the caller sees an error (unlike the beta emails, which swallow failures) |
| `captcha` | provider `cloudflare-turnstile`; endpoints `/sign-in/social`, `/sign-in/email-otp`, `/email-otp/send-verification-otp` | The client sends the token in the `x-captcha-response` header; a missing header is a 400 from the plugin |
| `admin` | defaults | Adds `role`, `banned`, `banReason`, `banExpires` columns and `/admin/*` endpoints; a banned user cannot sign in |

The email-OTP plugin also installs its own per-path rate rule: 3 requests per 60 s per IP on the OTP send/verify/sign-in endpoints.

### Custom access-token claims

Every access token carries:

| Claim | Value |
|---|---|
| `<API_ORIGIN>/plan` | `"free"` (hard-coded until billing exists) |
| `<API_ORIGIN>/role` | the user row's `role`, or `"user"` |

`requireUser` reads the role claim, so **role changes only reach a bearer caller when their token is refreshed (up to 15 minutes)**. This is why an invite takes effect "within 15 minutes" and why the desktop's "Check again" force-refreshes the token.

## The `resource` rule (why tokens are JWTs)

Better Auth's oauth-provider issues an **opaque** access token unless the request carries an RFC 8707 `resource` matching a registered `oauth_resource` row. The desktop must send `resource=<API_ORIGIN>` on both `/authorize` and `/token` (and on refresh requests; the tests do). The API verifies `aud === API_ORIGIN`, so a token minted for anything else is rejected.

`scripts/seed-client.ts` creates three rows, idempotently:

1. `oauth_resource` with `identifier = API_ORIGIN` (pass `API_ORIGIN=https://narrator-api.dineshwar.me` for a remote seed: the default is the local origin).
2. `oauth_client` `narator-desktop`: public (`token_endpoint_auth_method: none`), `require_pkce`, `skip_consent`, `application_type: native`, scopes `openid offline_access`, grants `authorization_code` + `refresh_token`, response type `code`, one redirect URI `http://127.0.0.1:53682/callback`.
3. `oauth_client_resource` linking client to resource.

The registered port is never compared: RFC 8252 section 7.3 says a loopback redirect matches on any port, and the provider strips the port before comparing. The desktop binds an OS-assigned port at login.

## Desktop login: OAuth 2.1 authorization code + PKCE (loopback)

```
 Desktop app                 System browser               Web app (WEB_ORIGIN)            API (Worker)
     |                             |                              |                          |
     | bind 127.0.0.1:<port>       |                              |                          |
     | make verifier, S256 challenge, state                       |                          |
     |--- open ------------------->|                              |                          |
     |    GET /api/auth/oauth2/authorize?client_id=narator-desktop&redirect_uri=http://127.0.0.1:<port>/callback
     |        &response_type=code&code_challenge=..&code_challenge_method=S256&state=..
     |        &scope=openid offline_access&resource=<API_ORIGIN>  |                          |
     |                             |------------------------------------------------------->|
     |                             |         no session? 302 -> WEB_ORIGIN/sign-in?<signed query>
     |                             |<-------------------------------------------------------|
     |                             |--- load sign-in page ------->|                          |
     |                             |   Google, or email OTP + Turnstile  ------------------>| POST /api/auth/sign-in/social
     |                             |                              |                          |      | /email-otp/send-verification-otp
     |                             |                              |                          |      | /sign-in/email-otp
     |                             |<-- session cookie (API host) --------------------------|
     |                             |   page does window.location.assign(<url from resumed auth-client call>)
     |                             |------------------------------------------------------->| GET /oauth2/authorize (resumed, cookie)
     |                             |         skipConsent -> 302 http://127.0.0.1:<port>/callback?code=..&state=..
     |<-- loopback request (code, state) ------------------------|                          |
     | check state                 |                              |                          |
     |--- POST /api/auth/oauth2/token (form): grant_type=authorization_code, code, redirect_uri,
     |        client_id, code_verifier, resource=<API_ORIGIN> ---------------------------------->|
     |<-- { access_token (JWT), refresh_token, expires_in ~900 } ---------------------|
     |
     |--- GET /v1/me  Authorization: Bearer <JWT> ---------------------------------------------->|
```

Points that matter:

- **The web sign-in page owns the middle of the flow.** After a resumed auth-client call it must `window.location.assign` the returned `url` to hand control back to `/oauth2/authorize`. That is a contract item in `apps/api/README.md`.
- **No token ever travels in a URL.** Only the one-time `code` does; it is single-use (a reused code returns 400 and revokes what was issued for it) and bound to the PKCE verifier (a wrong verifier does not return 200).
- **`redirect_uri` on `/token` must equal the one used on `/authorize`** (the test uses an unregistered port on both and it works).
- The token endpoint takes `application/x-www-form-urlencoded`. The Worker logs a harmless workerd warning about `.text()` on that body type during tests.

## Access tokens

| Property | Value |
|---|---|
| Format | JWT, `alg: EdDSA` (Ed25519), `kid` from the `jwks` table |
| Lifetime | 15 minutes (`accessTokenExpiresIn: 900`) |
| `iss` | `<API_ORIGIN>/api/auth` |
| `aud` | `<API_ORIGIN>` |
| `sub` | user id |
| Custom | `<API_ORIGIN>/plan`, `<API_ORIGIN>/role` |
| Verification | `jose.jwtVerify` against a local key set built from `GET /api/auth/jwks`, `algorithms: ["EdDSA"]`, `clockTolerance: 30` seconds |

Verification is stateless: the API never looks up the token in `oauth_access_token` on a request. The consequence is in "Ban" below. The JWKS cache and forced-refetch throttle are described in [authorization-and-devices.md](authorization-and-devices.md#jwks-cache).

Public endpoints worth knowing: `GET /api/auth/jwks`, `GET /api/auth/.well-known/openid-configuration` and `/.well-known/oauth-authorization-server` (served by the plugins; see [endpoints.md](endpoints.md)).

## Refresh tokens: rotation and replay

| Rule | Value |
|---|---|
| Lifetime | 30 days (`refreshTokenExpiresIn`) |
| Rotation | every `grant_type=refresh_token` returns a new refresh token and marks the old one rotated |
| Reuse grace | `refreshTokenReuseInterval: 30`. Presenting the just-rotated token again within 30 s returns the same stored response (absorbs a client retry racing the rotation) |
| Replay | Presenting an already-rotated token **after** the 30 s window is a 400 and **revokes the whole refresh family**, including the newest token. The test asserts zero `oauth_refresh_token` rows remain for that user |
| Scope | `offline_access` is what makes a refresh token appear |

Effect for the desktop: a client that loses the response to a rotation and retries more than 30 s later is signed out and must log in again. The state fields for this live on `oauth_refresh_token` (`rotated_at`, `rotation_replay_response`, `rotation_replay_expires_at`, `revoked`).

## Web cookie session

- Sign-in happens on the web app through the Better Auth client: Google, or email OTP (with Turnstile). The result is a `better-auth.session_token` cookie (signed with `BETTER_AUTH_SECRET`) set by the API host.
- `requireUser` falls back to `auth.api.getSession({ headers })` when there is no `Authorization: Bearer` header. `via` is then `"cookie"`.
- Cookie-authenticated **writes** on `/v1` must pass the Origin check (`requireSameOrigin` in `apps/api/src/middlewares/origin.ts`, mounted in `index.ts`) (see [architecture.md](architecture.md#why-a-manual-origin-check)). CORS allows only `WEB_ORIGIN`, with credentials.
- Cookie sessions can use `/v1/me`, `/v1/devices`, `/v1/beta/*`, `/v1/admin/beta*`. They are refused (`403 bearer_required`) on `/v1/models*`, and skip `requireDevice`.
- `POST /v1/me/sign-out-everywhere` deletes every `session` row plus every OAuth refresh and access token for the user.

## Ban

| Step | What happens |
|---|---|
| `admin.banUser` (or any update that sets `banned: true`) | The admin plugin deletes the user's `session` rows, so cookie sessions die immediately and sign-in is refused |
| `databaseHooks.user.update.after` in `auth.ts` | Deletes `oauth_refresh_token` and `oauth_access_token` rows for the user, so the desktop cannot refresh (the test asserts a 400 on refresh after a ban) |
| A JWT already in the desktop's hands | **Stays valid until it expires (at most 15 minutes)**, because verification is stateless and `requireUser` does not read `user.banned` on the bearer path |

`apps/api/README.md` states the hook is required ("`admin.banUser` alone does not" revoke OAuth tokens). There is no API route in this Worker that bans; an admin does it through Better Auth's `/admin/ban-user` endpoint or by SQL (SQL updates do **not** run the hook: set `banned` through Better Auth, or also delete the token rows by hand).

## Gotchas

- **Missing `resource=` gives an opaque token**, which `requireUser` will reject with 401. First thing to check when the desktop "logs in" but every call is unauthorized.
- **`API_ORIGIN` appears in four places** that must agree: `baseURL`, the `oauth_resource.identifier` row, `aud`, and the custom-claim prefix. Seeding the remote DB with the default local `API_ORIGIN` produces a resource nobody can request.
- **Changing `BETTER_AUTH_SECRET` invalidates all cookie sessions.** Never rotate it casually.
- **Key rotation:** JWKS keys rotate every 90 days with a 30-day overlap; a token whose `kid` is unknown triggers one forced JWKS refetch (throttled to once a minute per isolate).
- **`transaction: false`** in the adapter means multi-row auth operations are not atomic on D1.
- **The Better Auth schema is hand-written** in `schema.ts` (there is no working CLI for 1.7.6). If plugin options change, dump `getAuthTables()` and diff against it. See [data-model.md](data-model.md).
