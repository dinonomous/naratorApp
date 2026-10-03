# Narrator API (`apps/api`) documentation

This folder documents the Narrator API, a Cloudflare Worker (Hono + Better Auth 1.7 + D1/Drizzle + R2) live at https://narrator-api.dineshwar.me, for an engineer who has to understand, operate and safely change it.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/index.ts` | Worker entry: middleware order, route mounting |
| `apps/api/src/services/auth.ts` | Better Auth configuration (OAuth provider, JWT, OTP, captcha, admin) |
| `apps/api/src/middlewares/` | `requireUser` / `requireAdmin` (`auth.ts`), `requireDevice`, `requireSameOrigin`, `requireSecrets` |
| `apps/api/src/services/` | Business logic + D1 queries per domain |
| `apps/api/src/routes/*.ts` | The `/v1` route modules: `me`, `devices`, `events`, `beta`, `models` |
| `apps/api/src/db/schema.ts` | Drizzle schema (Better Auth tables + ours) |
| `apps/api/wrangler.toml` | Bindings, vars, `[env.production]` |
| `apps/api/README.md` | The binding contract other apps code against ("Facts the other apps depend on") |

## What the service does

- **Accounts and login for the desktop app.** It is an OAuth 2.1 authorization server (authorization code + PKCE, loopback redirect) that issues 15-minute EdDSA JWT access tokens and rotating refresh tokens to the public client `narator-desktop`.
- **Web sessions.** Cookie sessions for the web app's sign-in (Google, or emailed one-time code behind a Turnstile captcha), account page and beta application form.
- **Device registry.** At most two active devices per account, with a 30-day swap cap and audit rows.
- **Model delivery.** Publishes a manifest of ML models with decryption keys, and streams encrypted blobs from a private R2 bucket. Keys never reach a cookie session.
- **Closed beta.** Applications, admin review and invite, and the gate that keeps uninvited accounts off the device registry (and therefore off model keys).
- **Telemetry intake.** Idempotent batch ingestion of usage events from the desktop app.

## Who calls it

| Caller | Auth | Uses |
|---|---|---|
| Desktop app (`apps/desktop`, `main/features/account`, `main/features/models`) | Bearer JWT + `X-Device-Id` (+ `X-App-Version` for models) | `/api/auth/oauth2/*`, `/v1/me`, `/v1/devices`, `/v1/events`, `/v1/models*` |
| Web app (`apps/web`, https://narrator.dineshwar.me) | Better Auth cookie session, `Origin` must equal `WEB_ORIGIN` on writes | `/api/auth/*` (sign-in, session), `/v1/me`, `/v1/devices`, `/v1/beta/applications`, `/v1/admin/beta*` |
| Operators | Wrangler / D1 SQL | `scripts/seed-client.ts`, `scripts/publish-model.ts`, audit queries |

## Documents

| Doc | Covers |
|---|---|
| [architecture.md](architecture.md) | Request pipeline, bindings, env vars vs secrets, local vs production |
| [authentication.md](authentication.md) | Better Auth config, desktop OAuth + PKCE flow, JWTs, refresh rotation, web session, ban |
| [authorization-and-devices.md](authorization-and-devices.md) | `requireUser`, `requireDevice`, rate limiting, device limits, beta gate, roles |
| [endpoints.md](endpoints.md) | Every route: auth, request, response, errors, audit rows |
| [data-model.md](data-model.md) | Every table, relations, indexes, migration history, expand-only rule |
| [model-delivery.md](model-delivery.md) | Manifest, version selection, key wrapping, blob route, publisher script |
| [beta.md](beta.md) | Applications, admin review and invite, emails |
| [telemetry.md](telemetry.md) | Event ingestion and what is and is not collected |
| [security.md](security.md) | Threat-model summary, audit kinds, what is deliberately not prevented |
| [testing.md](testing.md) | vitest + workers pool, helpers, coverage per test file |
| [operations.md](operations.md) | Local dev, scripts, deploy, rollback, querying production D1 |

Repo-level context: [../INFRA.md](../INFRA.md) (credentials, Terraform, deploy runbook) and [../LICENSING.md](../LICENSING.md) (why models are encrypted, threat model, plan).

## The contract

`apps/api/README.md` section **"Facts the other apps depend on"** is the binding contract that `apps/web` and the desktop `features/account` / `features/models` code against. If you change a status code, error string, header or response shape described there, you are changing that contract: update it in the same change and check both callers. Where these docs and that README ever disagree, the code wins; the differences found while writing these docs are listed at the end of [endpoints.md](endpoints.md#discrepancies-with-other-docs).
