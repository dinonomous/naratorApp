# Data model

This document covers every table in `apps/api/src/db/schema.ts` (Better Auth's and ours), how they relate, the indexes, the migration history in `apps/api/drizzle/`, and the expand-only migration rule.

## Key files

| Path | Role |
|---|---|
| `apps/api/src/db/schema.ts` | Drizzle schema, the source of truth |
| `apps/api/drizzle/*.sql`, `apps/api/drizzle/meta/` | Generated migrations and snapshots (committed) |
| `apps/api/drizzle.config.ts` | drizzle-kit: sqlite dialect, schema path, `out: ./drizzle` |
| `apps/api/wrangler.toml` | `migrations_dir = "drizzle"` on the D1 binding |
| `apps/api/tests/apply-migrations.ts` | Applies the migrations to the test D1 |
| `.github/workflows/deploy-api.yml` | Applies migrations to production before deploying code |

## Conventions

- SQLite on D1. All timestamps are `integer` columns in Drizzle `timestamp_ms` mode (milliseconds since epoch, exposed as `Date`). JSON columns are `text` in `json` mode. Booleans are `integer` 0/1.
- Ids are text: Better Auth generates its own; ours are `crypto.randomUUID()`, except `devices.id` and `events.id` which are **client-generated** UUIDs.
- **The Better Auth tables are hand-written** to match the installed `better-auth@1.7.6` / `@better-auth/oauth-provider@1.7.6` field set (no working CLI exists for this version). When plugin options change, dump `getAuthTables()` (from `@better-auth/core/db`) for the same options and diff it against `schema.ts`; do not guess. Then `pnpm -C apps/api db:generate`.
- Never hand-edit files in `apps/api/drizzle/` (a repo hook blocks it).

## Better Auth core

| Table | Purpose | Notable columns / constraints |
|---|---|---|
| `user` | Account | `email` unique; `email_verified`; admin plugin adds `role` (text, null = user), `banned`, `ban_reason`, `ban_expires` |
| `session` | Web cookie sessions | `token` unique; `user_id` -> `user` cascade; `ip_address`, `user_agent`, `impersonated_by` |
| `account` | Linked login providers (Google) and, if ever enabled, passwords | `user_id` -> `user` cascade; provider tokens; `password` |
| `verification` | One-time values (email OTP codes, etc.) | `identifier`, `value`, `expires_at` |

## jwt plugin

| Table | Purpose | Notes |
|---|---|---|
| `jwks` | Signing key pairs | `public_key`, `private_key`, `alg`, `crv`, `expires_at`. The plugin stores the private key encrypted with `BETTER_AUTH_SECRET`, so **rotating that secret also breaks token signing**, not just cookies |

## rateLimit (database storage)

| Table | Purpose |
|---|---|
| `rate_limit` | Better Auth's per-IP/path counters: `key` unique, `count`, `last_request`. Rows are only pruned/overwritten by the library; nothing in this repo cleans it |

## oauth-provider plugin

| Table | Purpose | Keys |
|---|---|---|
| `oauth_client` | Registered clients (only `narator-desktop`) | `client_id` unique; `redirect_uris` (JSON, NOT NULL); `require_pkce`, `skip_consent`, `token_endpoint_auth_method`, `grant_types`, `scopes`; `user_id` -> `user` (no cascade) |
| `oauth_resource` | RFC 8707 resource indicators (one row, identifier = `API_ORIGIN`) | `identifier` unique; `disabled`; `policy_version` |
| `oauth_client_resource` | Client-to-resource allow list | `client_id` -> `oauth_client.client_id` cascade; `resource_id` -> `oauth_resource.identifier` cascade; unique `(client_id, resource_id)` |
| `oauth_refresh_token` | Refresh tokens and rotation state | `token` unique; `client_id` -> client; `session_id` -> `session` **set null**; `user_id` -> `user` **cascade**; `revoked`, `rotated_at`, `rotation_replay_response`, `rotation_replay_expires_at`, `scopes` |
| `oauth_access_token` | Issued access-token records (opaque tokens; JWTs are stateless) | `token` unique (nullable); `session_id` set null; `user_id` -> `user` cascade; `refresh_id` -> `oauth_refresh_token` cascade |
| `oauth_consent` | Remembered consent (unused while `skip_consent`) | `client_id` -> client; `user_id` -> `user` cascade |
| `oauth_client_assertion` | Client-assertion replay guard | `id`, `expires_at` |

## Ours

| Table | Purpose | Columns of note | Indexes |
|---|---|---|---|
| `devices` | Registered installs | `id` (client UUID, PK), `user_id` -> `user` cascade, `name`, `platform`, `arch`, `app_version`, `first_seen`, `last_seen`, `last_ip`, `last_country`, `revoked_at` (soft delete) | `devices_user_id` |
| `audit_log` | Append-only security/usage trail | `id`, `user_id` -> `user` cascade, `device_id` (plain text, **no FK**), `kind`, `ip`, `country`, `at`, `meta` (JSON) | `audit_log_user_id`; `audit_log_user_kind_at (user_id, kind, at)` |
| `events` | Telemetry | `id` (client UUID, PK, the dedupe key), `user_id` -> `user` cascade, `device_id` (no FK), `name`, `props` (JSON), `client_ts`, `received_at` | `events_user_id` |
| `beta_applications` | Beta waitlist | `user_id` unique -> `user` cascade, `answers` (JSON, NOT NULL), `status` default `pending` (`pending`/`invited`; `declined` is documented in a comment but never written), `created_at`, `updated_at` | unique on `user_id` |
| `model_versions` | Published model files | `id`, `name`, `version`, `file`, `r2_key` (null for an external model), `url` (null for an R2 model), `sha256`, `size`, `encrypted`, `wrapped_key` (base64 `iv||ciphertext||tag` under `MODEL_KEY_MASTER`; null when unencrypted), `min_app_version`, `active` default true, `created_at` | unique `(name, version)`; `model_versions_name` |

`audit_log.device_id` and `events.device_id` are deliberately not foreign keys: they must survive a device row's lifecycle and are just labels. The main audit-log consumers (swap cap, models rate limit, download flag) query by `user_id`/`device_id` plus `kind` and `at`; the composite index only serves `user_id`-first lookups (the swap cap). The per-device queries in `models.ts` (`device_id` + `kind` + `at`) filter on `device_id` first and have no matching index, so they scan; fine at beta scale, worth an index if `audit_log` grows.

## Relations and cascades

```
user ─┬─< session ───────────────< oauth_refresh_token.session_id   (SET NULL)
      │                          < oauth_access_token.session_id    (SET NULL)
      ├─< account                                            (CASCADE)
      ├─< devices                                            (CASCADE)
      ├─< audit_log                                          (CASCADE)
      ├─< events                                             (CASCADE)
      ├─< beta_applications  (1:1, unique)                   (CASCADE)
      ├─< oauth_refresh_token ──< oauth_access_token.refresh_id  (CASCADE)
      ├─< oauth_access_token                                 (CASCADE)
      ├─< oauth_consent                                      (CASCADE)
      └─< oauth_client.user_id                               (NO ACTION)

oauth_client ─< oauth_client_resource >─ oauth_resource      (CASCADE both sides)
oauth_client ─< oauth_refresh_token / oauth_access_token / oauth_consent  (NO ACTION)
```

Consequences:

- `DELETE /v1/me` is a single `DELETE FROM user`; the cascades wipe sessions, tokens, devices, audit rows, events and the beta application. Rows in `verification` are keyed by identifier (email), not by user, so they remain until they expire.
- Deleting a `session` never deletes tokens: it nulls `session_id`. That is why `sign-out-everywhere` and the ban hook delete token rows explicitly.
- FK enforcement on D1 is on by default; the `oauth_client` -> tokens references are `NO ACTION`, so a client cannot be deleted while tokens exist.

## Migration history

| Migration | What |
|---|---|
| `0000_harsh_pride` | Creates every Better Auth table (core, jwks, rate_limit, oauth-provider) plus `devices`, `audit_log`, `events` and their indexes |
| `0001_curved_shiva` | **Table rebuilds** (create copy, insert, drop, rename) of `oauth_access_token`, `oauth_consent`, `oauth_refresh_token` to add `ON DELETE CASCADE` on their `user_id` (and `refresh_id` for access tokens), so `DELETE /v1/me` reaches OAuth tokens. Wrapped in `PRAGMA foreign_keys=OFF/ON` |
| `0002_typical_sunfire` | Adds `beta_applications` and its unique index |
| `0003_complete_brother_voodoo` | Adds `model_versions` with its two indexes |

The journal is `apps/api/drizzle/meta/_journal.json`; each migration has a snapshot in `apps/api/drizzle/meta/`. `0001` was a rebuild rather than an additive change; do not treat it as a precedent for the expand-only rule.

## The expand-only rule

`.github/workflows/deploy-api.yml` applies migrations to production **before** deploying the new Worker code, and the old code keeps serving traffic in between. So a migration must be safe for the code that is still running:

- Allowed: add a table, add a nullable column or one with a default, add an index.
- Not allowed in the same release as the code that stops using it: drop or rename a column or table, add a NOT NULL column without a default, tighten a constraint.
- To remove something, ship the code that no longer uses it first, and drop it in a later release.
- A bad migration is fixed forward with another migration; there is no down migration (see [operations.md](operations.md#rollback)).
- Column type/FK changes force SQLite rebuilds like `0001`; avoid them, or run them only while the table is safe to lock and the old code tolerates the result.

## Workflow

1. Edit `apps/api/src/db/schema.ts`.
2. `pnpm -C apps/api db:generate` creates a new numbered file and snapshot.
3. Review the SQL, run `pnpm -C apps/api db:migrate:local`, run `pnpm -C apps/api test` (the pool applies the migrations to a fresh D1).
4. Commit; CI applies to production on push to `main`.

## Gotchas

- **Tests seed a real D1, not a mock.** New NOT NULL columns without defaults break every helper that inserts rows (`apps/api/tests/helpers.ts`).
- **`transaction: false`** on the Drizzle adapter: D1 has no interactive transactions, so multi-statement handlers (device limit check then insert) are not atomic.
- **`beta_applications.answers` and `events.props` are opaque JSON**; validation is at the route, not the DB.
- **`user.role` is free text.** Valid values by convention: `user` (or null), `beta`, `admin`.
