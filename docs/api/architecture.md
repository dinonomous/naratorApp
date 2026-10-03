# Architecture

This document covers how a request travels through the Worker in `apps/api/src/index.ts`, what it is bound to, how configuration is split between vars and secrets, and how local differs from production.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/index.ts` | Hono app: secure headers, CORS, auth mount, `/v1` Origin check + 2 MB body limit, route mounting, `/health`, JSON `notFound`/`onError` |
| `apps/api/src/services/auth.ts` | `createAuth(env)`: a Better Auth instance built per request |
| `apps/api/src/services/*.ts` | Business logic and D1 queries, one module per domain (users, devices, events, beta, models, mail) |
| `apps/api/src/routes/*.ts` | HTTP only: validate input, call a service, map the result to a status code |
| `apps/api/src/utils/` | Pure helpers (`version.ts`, `crypto.ts`) |
| `apps/api/src/db/` | `schema.ts` (Drizzle tables) and `index.ts` (`createDb`, the `Db` type) |
| `apps/api/src/middlewares/` | `auth.ts` (`requireUser`, `requireAdmin`), `device.ts` (`requireDevice`), mounted per route; `origin.ts` (`requireSameOrigin`) and `secrets.ts` (`requireSecrets`), mounted globally |
| `apps/api/src/config/env.ts` | `Env = Cloudflare.Env`, plus `Variables`/`AppEnv`, the context every middleware and route shares |
| `apps/api/src/config/secrets.ts` | `REQUIRED_SECRETS` |
| `apps/api/worker-configuration.d.ts` | Generated Env types (`wrangler types --include-runtime=false`) |
| `apps/api/wrangler.toml` | Bindings and vars, local defaults and `[env.production]` |

## Request pipeline

```
 client (desktop | web)
        |
        v
 Cloudflare edge  (custom domain narrator-api.dineshwar.me -> Worker `narator-api`)
        |
        v
 app.use("*") secureHeaders()          hono/secure-headers defaults
        |
 app.use("*") cors({origin: WEB_ORIGIN, credentials: true})
        |
        +--- GET|POST /api/auth/*  --> createAuth(env).handler(req)      (Better Auth: sign-in, OTP,
        |                                                                  OAuth provider, JWKS, admin)
        +--- /v1/*  --> Origin check middleware
        |                 bearer? -> skip
        |                 GET/HEAD/OPTIONS? -> skip
        |                 else Origin header must equal WEB_ORIGIN, else 403 forbidden_origin
        |             --> v1 router: meRoute, devicesRoute, eventsRoute, betaRoute, modelsRoute
        |                   each handler opts in:  requireUser [, requireDevice | requireAdmin]
        |
        +--- GET /health --> {"ok":true}   (no auth, touches no binding)
```

Order matters: `secureHeaders` and `cors` run on everything, including `/api/auth/*`. The Origin check is registered after the auth mount, so it only sees `/v1/*`.

### Why a manual Origin check

Hono's `csrf()` only inspects form content types, and every `/v1` write is JSON, so it would let a cross-site JSON `fetch` through. The hand-written check requires `Origin === WEB_ORIGIN` on any mutating `/v1` request that does not carry `Authorization: Bearer ...`. Bearer requests skip it because a bearer token is not an ambient credential a browser attaches on its own. Note the check keys on the header prefix only; the token is verified later by `requireUser`.

### Route-level middleware

`requireUser` is not global. Each route lists it explicitly, so a new route is unauthenticated unless it adds it. Chains in use:

| Chain | Routes |
|---|---|
| `requireUser` | `/v1/me*`, `/v1/devices*`, `/v1/beta/applications` |
| `requireUser` + `requireDevice` | `/v1/events`, `/v1/models`, `/v1/models/:name/:version/blob` |
| `requireUser` + `requireAdmin` (local to `beta.ts`) | `/v1/admin/beta*` |
| none | `/health`, `/api/auth/*` (Better Auth applies its own rules) |

Details of each middleware: [authorization-and-devices.md](authorization-and-devices.md).

## Statelessness and per-request objects

- `createAuth(env)` builds a fresh `betterAuth()` instance (and a Drizzle handle) on every call: once for the `/api/auth/*` handler and once inside `requireUser`. Nothing about Better Auth is cached between requests. Env is only available at request time in Workers, which is why it is a factory.
- The only module-level state is the JWKS cache in `apps/api/src/middlewares/auth.ts` (per isolate, 10 min) and its forced-refetch timestamp. Each isolate warms its own copy; isolates do not share it.
- `sendVerificationOTP`, beta emails and captcha verification make outbound `fetch` calls to Resend and Turnstile from inside the request.

## Bindings

| Binding | Type | Configured in | Used by |
|---|---|---|---|
| `DB` | D1 database `narator` | `wrangler.toml` `[[d1_databases]]`, migrations dir `drizzle` | everything (Better Auth via Drizzle adapter, routes) |
| `MODELS` | R2 bucket `narator-models` (private) | `[[r2_buckets]]` | `GET /v1/models/:name/:version/blob` only |
| `API_LIMIT` | Workers Rate Limiting, 120 requests per 60 s, key = user id | `[[ratelimits]]`, namespace `1001` | `requireUser`, after authentication |

Bindings are **not inherited** by `[env.production]`. `wrangler.toml` therefore declares each of them twice: once at the top level (local dev and the vitest pool, using a placeholder D1 id of all zeros) and once under `[[env.production.*]]`. If you add a binding, add it in both places and regenerate types.

## Env vars vs secrets

| Name | Kind | Purpose |
|---|---|---|
| `WEB_ORIGIN` | var | Web app origin: CORS, Better Auth `trustedOrigins`, login/consent page base, the CSRF Origin check |
| `API_ORIGIN` | var | Better Auth `baseURL`, JWT `iss` (`API_ORIGIN/api/auth`) and `aud`, the OAuth resource identifier, custom claim prefix, blob URLs |
| `COOKIE_DOMAIN` | var | If non-empty, enables Better Auth cross-subdomain cookies on that domain (empty in both environments today) |
| `EMAIL_FROM` | var | Resend `from` address |
| `BETA_DOWNLOAD_URL` | var | Link put in the invite email; empty means the email says a link follows separately |
| `BETA_CLOSED` | var | `"true"` gates `POST /v1/devices` to `beta` / `admin` roles |
| `MIN_APP_VERSION` | var | App-version floor for `/v1/models` |
| `BETTER_AUTH_SECRET` | secret | Signs session cookies and other Better Auth internals. Never change once live |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secret | Google social sign-in |
| `RESEND_API_KEY` | secret | Transactional email; empty means "log to console" |
| `TURNSTILE_SECRET_KEY` | secret | Captcha verification |
| `BETA_NOTIFY_TO` | secret | Where "new beta application" mail goes (a personal address, hence not a var) |
| `MODEL_KEY_MASTER` | secret | Base64 32-byte AES-256-GCM key that wraps every stored model key. Never change once live |

Vars live in `wrangler.toml` and are read from the deployed bundle. Secrets are uploaded by `deploy-api.yml` on every deploy (see [operations.md](operations.md)) and, locally, come from `apps/api/.dev.vars` (copy `.dev.vars.example`). Typing of the `Env` comes from `apps/api/worker-configuration.d.ts`; after changing a var or binding regenerate it with `pnpm -C apps/api exec wrangler types --include-runtime=false` (the flag avoids a 16k-line runtime dump).

## Local vs production

| | Local (`wrangler dev`, tests) | Production (`--env production`) |
|---|---|---|
| Worker name | `narator-api` | `narator-api` (env production) |
| Origin | `http://localhost:8787` | `https://narrator-api.dineshwar.me` (`custom_domain = true` route) |
| `WEB_ORIGIN` | `http://localhost:3000` | `https://narrator.dineshwar.me` |
| `EMAIL_FROM` | `Narator <noreply@narator.app.example>` | `Narrator <login@narrator.dineshwar.me>` |
| `BETA_CLOSED` | `"false"` | `"true"` |
| D1 | local SQLite under `apps/api/.wrangler/` (placeholder id) | D1 `narator`, real id in `[[env.production.d1_databases]]` |
| R2 | local emulation under `.wrangler/` | bucket `narator-models` |
| Secrets | `.dev.vars` | Worker secrets set by CI |
| OTP email | printed to the terminal when `RESEND_API_KEY` is empty | sent through Resend |
| Turnstile | Cloudflare's always-pass test secret | real secret |

The top-level block comment says the local values are "left exactly as-is — tests depend on these values": the vitest pool reads `wrangler.toml`, so changing `API_ORIGIN` or `WEB_ORIGIN` at the top level breaks `apps/api/tests/helpers.ts` (`API_ORIGIN` is duplicated there).

## Gotchas

- **Adding a route without `requireUser` makes it public.** There is no global auth.
- **A new binding must be declared twice** in `wrangler.toml` (top level and `[env.production]`), or production silently has no such binding.
- **`Env` types are generated.** A stale `worker-configuration.d.ts` shows literal-type mismatches (for example `BETA_CLOSED: "true" | "false"`).
- **`ALL` verbs are not mounted on `/api/auth/*`.** Only `GET` and `POST` are routed to Better Auth; other verbs 404.
- **CORS is a single origin.** Cookie-authenticated calls from any other origin fail preflight; bearer calls from the desktop are not browser requests and do not care.
