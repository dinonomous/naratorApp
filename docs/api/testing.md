# Testing

This document covers the API's test setup (vitest with `@cloudflare/vitest-pool-workers`), the seams in `apps/api/tests/helpers.ts`, what each test file covers, and how to run them.

## Key files

| Path | Role |
|---|---|
| `apps/api/vitest.config.ts` | Pool config: reads `wrangler.toml`, injects test secrets and the migrations as bindings |
| `apps/api/tests/apply-migrations.ts` | Setup file: applies `drizzle/` migrations to the test D1 |
| `apps/api/tests/env.d.ts` | Adds the test-only `TEST_MIGRATIONS` binding to `Cloudflare.Env` |
| `apps/api/tests/helpers.ts` | Test JWKS seam, `signAccessToken`, `seedUser`, `seedDevice`, shared `db` |
| `apps/api/tests/me.test.ts` | Auth, devices, events, CSRF, JWKS, deletion, ban, sign-out-everywhere |
| `apps/api/tests/beta.test.ts` | Beta application, emails, admin routes, closed-beta gate |
| `apps/api/tests/models.test.ts` | Manifest, version selection, key unwrap, rate limit, blob and Range |
| `apps/api/tests/oauth-flow.test.ts` | The full desktop OAuth + PKCE lifecycle against the real Worker |

## How it runs

- Tests execute **inside workerd** (the Workers runtime) through `cloudflareTest({ wrangler: { configPath: "./wrangler.toml" } })`, so they use the top-level (local) config: the placeholder D1, the `MODELS` R2 bucket, the `API_LIMIT` limiter and the local `[vars]`. `API_ORIGIN` is `http://localhost:8787` and `helpers.ts` duplicates that constant, so do not change the top-level origins in `wrangler.toml` without updating it.
- Requests go through `SELF.fetch(...)`, the real Worker entry, so the middleware order in `index.ts` is exercised. The D1 and R2 are real miniflare-backed instances, not mocks.
- `vitest.config.ts` supplies bindings that are secrets in production: `BETTER_AUTH_SECRET`, Google test ids, an empty `RESEND_API_KEY`, Turnstile's always-pass secret, `BETA_NOTIFY_TO=notify-test@example.com`, and a fixed `MODEL_KEY_MASTER` (base64 of 32 bytes) used only to wrap and unwrap fixtures. **No `.dev.vars` is needed and none is read.**
- `readD1Migrations("./drizzle")` runs once at config load; `apply-migrations.ts` applies them before each test file. A new migration is picked up automatically.
- Some tests mutate `env` (`env.BETA_CLOSED`, `env.RESEND_API_KEY`) and reset it in `afterEach`.

## Seams in `tests/helpers.ts`

| Helper | Purpose |
|---|---|
| `installTestJwks()` | Generates an Ed25519 key (`kid` `test-key-1`) and installs it through `__setJwksFetcherForTests` in `apps/api/src/middlewares/auth.ts`, so tokens can be minted without running Google/OTP/PKCE/consent. Clears the JWKS cache and the forced-refetch throttle |
| `resetTestJwks()` | Restores the real fetcher (`auth.api.getJwks`) |
| `rotateTestJwks()` | Adds a second key without removing the first (grace-period rotation) and makes it the signing key |
| `signAccessToken({sub, expiresInSeconds?, issuedAtSecondsAgo?, role?})` | Signs a JWT with the correct `iss` (`API_ORIGIN/api/auth`) and `aud` (`API_ORIGIN`) and the optional role claim |
| `seedUser(id, email)`, `seedDevice({id,userId,revoked?})` | Direct Drizzle inserts of rows |
| `db` | Drizzle handle over the same D1 the Worker uses |

`oauth-flow.test.ts` deliberately does **not** install the seam (`resetTestJwks()` in `beforeEach`): it needs the real JWKS path. It builds a real session without OTP/captcha by creating the user and session through Better Auth's `internalAdapter` and forging the signed `better-auth.session_token` cookie the same way `better-call` does (HMAC-SHA256 over the token with `BETTER_AUTH_SECRET`); `beta.test.ts` reuses that trick. It seeds the `narator-desktop` client with the same rows as `scripts/seed-client.ts`, using `onConflictDoNothing`, since D1 state can persist across files in one run.

## Coverage by file

The suite is 4 files and **52 tests** (confirmed passing).

### `tests/me.test.ts` (15)

| Group | Covers |
|---|---|
| `GET /v1/me auth` | 401 with no auth; 401 on a tampered signature; 401 on an expired token; 200 with a valid bearer token |
| `requireDevice` | 403 `device_unknown` for an unregistered id; 403 `device_revoked` |
| `device limit and swap limit` | 409 on a third unrevoked device; 429 on a fourth removal inside 30 days |
| `POST /v1/events dedupe` | Replaying a batch inserts no duplicates |
| `csrf on cookie-authenticated /v1 writes` | Foreign `Origin` on a non-bearer mutation is rejected |
| `GET /api/auth/jwks` | Returns a key set |
| `DELETE /v1/me` | Cascades to the user's OAuth refresh and access tokens |
| `banning a user` | Ban hook revokes OAuth tokens |
| `POST /v1/me/sign-out-everywhere` | Deletes sessions and OAuth tokens and writes the `logout` audit row |
| `JWKS rotation` | A token signed by a new key is accepted after one forced refetch |

### `tests/beta.test.ts` (16)

| Group | Covers |
|---|---|
| `POST /v1/beta/applications auth + validation` | 401 signed out; 400 unknown key (spoofed email); 400 bad enum; 400 empty genres; 400 name over 80 |
| `... via a real session` | Create on first submit; upsert keeps status on repeat |
| `beta application emails` | Still 200 and row kept when Resend 500s; notify email goes to `BETA_NOTIFY_TO` with the real user email and no HTML |
| `admin beta routes` | 403 for non-admins; 404 for an unknown application; list and invite (status `invited`, role `beta`, idempotent); never downgrades an admin |
| `DELETE /v1/me` | Cascades to the beta application |
| `closed-beta device gate` | Open beta lets anyone register; closed refuses `user`/no role; closed admits `beta` and `admin` |

### `tests/models.test.ts` (19)

| Group | Covers |
|---|---|
| `GET /v1/models auth` | 401 no token; 403 `bearer_required` for a cookie session; 403 unknown device; 400 missing and unparseable `X-App-Version` |
| `version selection` | Newest active version the app clears, hiding a newer row it does not; an app at the floor gets the newer row; numeric (not string) compare; below `MIN_APP_VERSION` gets `updateRequired`; inactive rows hidden; external row returns its URL and no key |
| `key unwrapping` | Returned key round-trips against a fixture wrapped with WebCrypto AES-GCM in the agreed layout |
| `rate limit` | The 31st fetch in an hour returns 429 and audits `models_rate_limited` |
| `blob` | 403 for a cookie; Range gives exact bytes with `206` and a `model_download` audit row; suffix range reports true offsets; 404 for a deactivated version even with bytes in R2; 404 for an unknown row; flag written past 10 downloads without blocking |

### `tests/oauth-flow.test.ts` (2)

| Test | Covers |
|---|---|
| Redirect without a session | `/oauth2/authorize` sends the browser to `WEB_ORIGIN/sign-in` |
| Full lifecycle | Any-port loopback authorize; wrong PKCE verifier fails; code reuse returns 400; the access token is a three-segment EdDSA JWT with `expires_in` about 900; it works on `/v1/me` through the real JWKS path; refresh rotates; an old refresh token replayed after 35 s (fake timers) fails and revokes the whole family; after a ban, refresh fails |

### Not covered by tests

`/v1/devices` list, the `country_jump` audit row, `beta_invite_required` outside the gate tests, Turnstile/OTP behaviour, Google sign-in, `publish-model.ts`, the `updateRequired` audit row, and the rate-limited `429` from the `API_LIMIT` binding. Web-side flows are covered by `apps/web`'s Playwright suite, which boots this API.

## Running

```bash
pnpm -C apps/api test        # vitest run (whole suite, about 10 s)
pnpm -C apps/api typecheck   # tsc --noEmit
pnpm -C apps/api exec vitest run test/models.test.ts    # one file
```

CI (`.github/workflows/deploy-api.yml`) runs `pnpm -C apps/api test` before applying migrations and deploying, so a failing test blocks the deploy.

## Gotchas

- The harmless `Called .text() on an HTTP body ... application/x-www-form-urlencoded` warnings and the standardwebhooks sourcemap warning are noise from the OAuth token endpoint and a dependency.
- Every test uses random ids (`crypto.randomUUID()`), because D1 storage is not reliably reset between tests within a run. Use random ids in new tests and only fixed ids with `onConflictDoNothing`.
- The JWKS cache is module state per isolate; if a new test signs tokens, call `installTestJwks()` in `beforeEach` and `resetTestJwks()` in `afterEach`.
- `env` bindings are live objects: reset anything you mutate.
