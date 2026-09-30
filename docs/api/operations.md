# Operations

This document covers running the API locally, the `package.json` scripts, regenerating Env types, the deploy pipeline in `.github/workflows/deploy-api.yml`, rollback, and querying production D1. Credentials and one-time bootstrap live in [../INFRA.md](../INFRA.md); they are not repeated here.

## Key files

| Path | Role |
|---|---|
| `apps/api/package.json` | Scripts |
| `apps/api/wrangler.toml` | Config, bindings, `[env.production]` |
| `apps/api/.dev.vars.example` | Template for local secrets (copy to the git-ignored `.dev.vars`) |
| `apps/api/scripts/seed-client.ts` | Registers the desktop OAuth client |
| `apps/api/scripts/publish-model.ts` | Model publisher ([model-delivery.md](model-delivery.md)) |
| `apps/api/drizzle.config.ts` | drizzle-kit config |
| `.github/workflows/deploy-api.yml` | CI: test, migrate, deploy |
| `../INFRA.md` | Credentials, Terraform, bootstrap, rollback summary |

## Scripts (`pnpm -C apps/api <script>`)

| Script | Runs | Use |
|---|---|---|
| `dev` | `wrangler dev` | Local Worker on `http://localhost:8787` with local D1 and R2 |
| `typecheck` | `tsc --noEmit` | |
| `test` | `vitest run` | See [testing.md](testing.md) |
| `db:generate` | `drizzle-kit generate` | New migration from `src/db/schema.ts` |
| `db:migrate:local` | `wrangler d1 migrations apply narator --local` | Apply migrations to local D1 |
| `seed:client` | `node scripts/seed-client.ts` | Insert the `narator-desktop` client, resource and link (`--remote` targets production; set `API_ORIGIN` to the real origin for remote) |
| `publish:model` | `node scripts/publish-model.ts` | Publish/deactivate a model version |

## Local development

```bash
cp apps/api/.dev.vars.example apps/api/.dev.vars     # fill only what you need
pnpm -C apps/api db:migrate:local
pnpm -C apps/api dev                                 # http://localhost:8787
pnpm -C apps/api seed:client                         # once per local DB
```

- **`.dev.vars`** (git-ignored) supplies the secrets: `BETTER_AUTH_SECRET` (at least 32 bytes), `GOOGLE_CLIENT_ID/SECRET` (can stay empty unless testing Google), `RESEND_API_KEY` (empty), `TURNSTILE_SECRET_KEY` (the template has Cloudflare's always-pass test key), `BETA_NOTIFY_TO`, and `MODEL_KEY_MASTER` (`openssl rand -base64 32`, needed to publish encrypted models locally).
- **Local state** lives under `apps/api/.wrangler/` (D1 and R2 emulation, git-ignored). `rm -rf apps/api/.wrangler` resets both; then re-run `db:migrate:local` and `seed:client`.
- **Email OTP appears in the terminal.** With `RESEND_API_KEY` empty, the OTP sender prints `[dev] email OTP for <email>: <code>`; beta emails print `[dev] email to ...`. Watch the `wrangler dev` output.
- **Turnstile** in dev uses the always-pass test secret; the web app must send any non-empty `x-captcha-response`.
- **Origins** default to `http://localhost:8787` (API) and `http://localhost:3000` (web). The `[vars]` there are also what the tests use.
- Local model publishing: `pnpm -C apps/api publish:model panel-detector 2026.10.1 <file> --local` (files up to 300 MB), then run the desktop with `NARATOR_AUTH=on` and `NARATOR_MODELS=remote`. See [model-delivery.md](model-delivery.md) and [../INFRA.md](../INFRA.md).
- Do not start servers casually while other agents or the desktop dev app are running; the desktop's dev flow has its own restart hazards (see the repo `CLAUDE.md`).

## Regenerating Env types

After changing a `[vars]` entry or a binding in `wrangler.toml`:

```bash
pnpm -C apps/api exec wrangler types --include-runtime=false
```

This rewrites `apps/api/worker-configuration.d.ts`. Without `--include-runtime=false` it grows to about 16k lines of runtime types that `@cloudflare/workers-types` already provides. Secrets are typed there as `string`; add a new secret to `.dev.vars.example`, `vitest.config.ts` (test binding), the workflow's `secrets:` list and the `env:` block, then regenerate.

## Adding a migration

See [data-model.md](data-model.md#workflow). Migrations must be expand-only.

## Deploy: `.github/workflows/deploy-api.yml`

Triggers: push to `main` touching `apps/api/**` or `pnpm-lock.yaml`, or manual `workflow_dispatch` (also how you redeploy an earlier commit). One concurrent run (`concurrency: deploy-api`), job runs in the GitHub `production` environment.

```
checkout -> pnpm 10 -> node 24 (pnpm cache)
   -> pnpm install --frozen-lockfile --filter ./apps/api...      (installs only this app, never the desktop's native rebuild)
   -> pnpm -C apps/api test                                      (a failure stops here)
   -> wrangler d1 migrations apply narator --remote --env production
   -> cloudflare/wrangler-action: deploy --env production, uploading the 7 Worker secrets
```

- **Migrations run before the new code is live**, so the old Worker keeps serving against the new schema. That is the origin of the expand-only rule.
- **Secrets** are re-uploaded from GitHub `production` secrets on every deploy: `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`, `TURNSTILE_SECRET_KEY`, `BETA_NOTIFY_TO`, `MODEL_KEY_MASTER`. `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` authenticate wrangler. Where each value comes from and how to set or rotate them: [../INFRA.md](../INFRA.md).
- **No approval gate** (GitHub required reviewers need a paid plan for private repos), so a push to `main` is a production deploy.
- Vars (`WEB_ORIGIN`, `BETA_CLOSED`, `MIN_APP_VERSION`, ...) change by editing `[env.production.vars]` in `wrangler.toml` and pushing.
- The Worker is served at the `custom_domain` route `narrator-api.dineshwar.me`; DNS and D1/R2/Turnstile resources are Terraform-managed (`infra/`), not by this workflow.
- One-time steps (seeding the OAuth client remotely, making yourself admin, publishing models) are in [../INFRA.md](../INFRA.md).

## Rollback

| What | How |
|---|---|
| Worker code | `pnpm -C apps/api exec wrangler rollback --env production`, or re-run the workflow from an earlier commit with `workflow_dispatch` (note this re-runs tests and migrations too) |
| D1 migration | There is nothing to revert: expand-only means the old code already tolerated the new schema. Fix a bad migration **forward** with another migration |
| A bad var (for example `BETA_CLOSED`) | Edit `wrangler.toml` and push |
| A bad model version | `pnpm -C apps/api publish:model --deactivate <name>@<version> --remote`; it disappears from the manifest and its blob returns 404. Raising `MIN_APP_VERSION` forces old apps to update |
| A leaked or bad secret | Update the GitHub secret and re-deploy. **Not** `BETTER_AUTH_SECRET` or `MODEL_KEY_MASTER` without a migration plan (they break all sessions/keys) |

## Querying production D1

Use the deploy token (see [../INFRA.md](../INFRA.md) for how to export it without printing the `.env`), from the repo root:

```bash
pnpm -C apps/api exec wrangler d1 execute narator --remote --env production --command "<SQL>"
```

Both `--remote` and `--env production` are needed: the top-level D1 binding is a local placeholder.

Useful queries:

```sql
-- abuse signals
SELECT * FROM audit_log WHERE kind IN ('model_download_flag','models_rate_limited') ORDER BY at DESC;
SELECT * FROM audit_log WHERE kind = 'country_jump' ORDER BY at DESC LIMIT 50;
SELECT * FROM audit_log WHERE kind IN ('device_limit_hit','device_removed') ORDER BY at DESC LIMIT 50;

-- one user's history (at is epoch milliseconds)
SELECT kind, device_id, country, datetime(at/1000,'unixepoch') AS at_utc, meta
  FROM audit_log WHERE user_id = '<id>' ORDER BY at DESC LIMIT 100;

-- who is who
SELECT id, email, role, banned FROM user WHERE email = '<email>';
SELECT id, name, platform, app_version, datetime(last_seen/1000,'unixepoch') AS seen, last_country, revoked_at
  FROM devices WHERE user_id = '<id>';

-- beta queue
SELECT u.email, b.status, datetime(b.created_at/1000,'unixepoch') AS applied
  FROM beta_applications b JOIN user u ON u.id = b.user_id ORDER BY b.created_at DESC;

-- published models
SELECT name, version, active, min_app_version, encrypted, size FROM model_versions ORDER BY name, version;
```

Making someone admin, or banning without the API: see [beta.md](beta.md#becoming-admin) and [authentication.md](authentication.md#ban). A ban done by raw SQL skips the token-revocation hook; prefer Better Auth's `/admin/ban-user`, or also delete the user's `oauth_refresh_token` and `oauth_access_token` rows.

Worker logs (`console.log`/`console.error`, for example beta email failures) are read with `wrangler tail --env production`; no `[observability]` block is configured in `wrangler.toml`.

## Gotchas

- **Two D1 targets:** local commands need `--local`, production commands need `--remote --env production`. Forgetting `--env production` on `--remote` hits the placeholder id and fails.
- **`seed:client` remote needs the real `API_ORIGIN`**; the default is the local origin and would create a resource nobody can request.
- **Bindings and vars are per environment.** After editing `wrangler.toml`, check both the top-level and `[env.production]` blocks.
- **A push is a deploy.** Run `pnpm -C apps/api test` and `typecheck` first; CI reruns the tests but has no approval step.
- **The desktop's postinstall must never run for this app.** CI installs with `--filter ./apps/api...` so the Electron native rebuild does not run; do the same when installing on a server.
