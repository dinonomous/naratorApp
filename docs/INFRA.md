# Infrastructure

`narrator.dineshwar.me` (web, Vercel) and `narrator-api.dineshwar.me` (Worker,
Cloudflare) live on Dineshwar's personal domain, `dineshwar.me`, which also
hosts other things. Everything here — Terraform and CI — touches only
`narrator`-prefixed DNS names and resources; it never manages the zone itself
or any zone-wide setting (SSL mode, DNSSEC, etc.), since those apply to every
site on the domain.

The root `.env` (git-ignored) is the credentials notebook for this doc: it
holds the non-secret values Terraform variables default to, plus this
machine's copy of the tokens listed below. It is the source to copy from, not
something these workflows read directly — CI gets everything through GitHub
`production` secrets, and HCP Terraform gets everything through workspace
variables.

## Ownership split

- **Terraform (`infra/`) owns what exists**: the `narrator` DNS records, the
  `narator` D1 database, the Turnstile widget, and the Vercel project. It
  reads the `dineshwar.me` zone as a `data` source and never creates,
  deletes, or reconfigures it.
- **Wrangler owns what runs**: the Worker's code, its custom domain route
  (`apps/api/wrangler.toml`'s `[env.production]`), and its secrets
  (`deploy-api.yml`).
- **Vercel's git integration owns web deploys** once Terraform creates the
  project — no GitHub Actions workflow builds or deploys `apps/web`.

## One-time bootstrap

1. **HCP Terraform**: create the org (`HCP_TERRAFORM_ORG` in `.env`) and the
   `narator-infra` workspace, VCS-driven, working directory `infra/`. Connect
   this GitHub repo. Auto-apply stays off — a DNS mistake here affects other
   sites on the domain, so every apply is confirmed by hand.
2. **HCP workspace variables** — only the four Terraform can't default:
   | Variable | Sensitive | Source |
   |---|---|---|
   | `cloudflare_api_token` | yes | Cloudflare token: Zone:Read, DNS:Edit, D1:Edit, Turnstile:Edit, Workers R2 Storage:Edit (the `narator-models` bucket) — scoped to the `dineshwar.me` zone, not account-wide |
   | `cloudflare_account_id` | no | Cloudflare dashboard, right sidebar |
   | `vercel_api_token` | yes | Vercel account settings → Tokens |
   | `resend_dkim` | no | `.env` `RESEND_DKIM` (step 4). Set it BEFORE the first apply: a VCS-driven HCP run can't prompt, it fails on a missing variable |

   `domain`, `resend_region_mx` and `github_repo` already default correctly
   (`dineshwar.me`, the Tokyo MX, `dinonomous/naratorApp`) and need no
   workspace variable.
3. **Vercel**: install the Vercel GitHub App on this repo (`git_repository`
   needs it), then generate the API token used above.
4. **Resend**: add domain `narrator.dineshwar.me`. Copy the DKIM value it
   shows into the `resend_dkim` workspace variable.
5. **First apply**, from HCP. Confirm the plan touches only `narrator`-
   prefixed records — nothing else on the zone.
6. **Copy `d1_database_id`** (an apply output) into
   `apps/api/wrangler.toml`'s `[[env.production.d1_databases]]` →
   `database_id`, replacing `FILL_FROM_TERRAFORM_OUTPUT`. Commit it — D1 ids
   aren't secrets.
7. **Google Cloud Console**: OAuth client (type "Web"). Redirect URIs:
   `https://narrator-api.dineshwar.me/api/auth/callback/google` and
   `http://localhost:8787/api/auth/callback/google`. Consent screen scopes:
   `email` and `profile` only (no Google review needed).
8. **GitHub `production` environment** — create it, then its secrets:
   | Secret | Value |
   |---|---|
   | `CLOUDFLARE_API_TOKEN` | `.env`'s `CLOUDFLARE_DEPLOY_TOKEN` — a separate token from Terraform's: Workers Scripts:Edit + D1:Edit, and on the `dineshwar.me` zone Workers Routes:Edit + DNS:Edit (the Worker's custom domain creates its DNS record) |
   | `CLOUDFLARE_ACCOUNT_ID` | same account id as above |
   | `BETTER_AUTH_SECRET` | `.env`'s `BETTER_AUTH_SECRET` (already generated; never change it once live) |
   | `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | from step 7 |
   | `RESEND_API_KEY` | Resend dashboard |
   | `TURNSTILE_SECRET_KEY` | `terraform output -raw turnstile_secret` (from HCP, after step 5) |
   | `MODEL_KEY_MASTER` | `.env`'s `MODEL_KEY_MASTER`. Wraps every model key in D1. **Never change it once a model is published**: every stored key becomes unreadable |
   | `BETA_NOTIFY_TO` | Your own email address — where beta application notifications go. Personal, so it's a secret, not a `[vars]` entry |
9. **First deploy**: push to `main` touching `apps/api/**`. `deploy-api.yml`
   applies migrations and deploys the Worker to `narrator-api.dineshwar.me`.
10. **Seed the OAuth client** once, against production:
    ```bash
    CLOUDFLARE_API_TOKEN=<.env CLOUDFLARE_DEPLOY_TOKEN> CLOUDFLARE_ACCOUNT_ID=<.env CLOUDFLARE_ACCOUNT_ID> \
    API_ORIGIN=https://narrator-api.dineshwar.me pnpm -C apps/api seed:client --remote
    ```
    `--remote` always targets `[env.production]`. `API_ORIGIN` must be the
    production origin: it's the `resource` the desktop asks for its JWT.
11. **Resend**: click Verify once the MX/SPF/DKIM records have propagated
    (`dig TXT resend._domainkey.narrator.dineshwar.me`).

## Day-to-day

- **Infra changes** (`infra/**`): open a PR. `ci.yml`'s `terraform` job runs
  `fmt -check` and a credential-free `validate`. HCP posts the real plan on
  the PR and applies on merge — confirmed by hand.
- **API changes** (`apps/api/**`): merging to `main` runs `deploy-api.yml`
  automatically. **Migrations must be expand-only** — they run before the
  new Worker code is live, so the old code (still serving traffic) has to
  keep working against the new schema. Drop or rename a column in a later
  release, never the one that adds it.
- **Beta testers:** approve them at `/admin/beta` (your account needs role `admin`; see
  `apps/api/README.md`). At public launch, set `BETA_CLOSED = "false"` in `apps/api/wrangler.toml`
  `[env.production.vars]` and merge.
- **Web changes** (`apps/web/**`): Vercel's git integration builds previews
  per PR and production on merge to `main`; nothing in this repo's CI does.

## Publishing models

The installer ships no models. After sign-in the app downloads them from `/v1/models`: our three are
AES-256-GCM encrypted in the private `narator-models` R2 bucket, and Kokoro comes straight from its
GitHub release. One script does it all: `pnpm -C apps/api publish:model`. Contract:
`apps/api/README.md`; design: `docs/LICENSING.md` §5.

**How the app picks a version:** for each model, the newest active version whose `--min-app` is at or
below the app's own version. Older apps keep the version they have. Apps below `MIN_APP_VERSION`
(`wrangler.toml`) get "update required" and no keys.

**Local (testing against `wrangler dev`)**
1. Put `MODEL_KEY_MASTER=<openssl rand -base64 32>` in `apps/api/.dev.vars`. The Worker and the script
   both read it there.
2. Run `pnpm -C apps/api dev`, then:
   ```bash
   pnpm -C apps/api publish:model panel-detector 2026.10.1 ../desktop/resources/models/best.onnx --local
   pnpm -C apps/api publish:model kokoro 1.0 ../desktop/resources/models/kokoro-v1.0.onnx \
     --url https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx --local
   ```
3. Local uploads are capped at 300 MB (wrangler's limit), so only the panel detector goes local. In dev,
   a model missing from the manifest falls back to the plain file in `apps/desktop/resources/models/`.
4. Desktop: `NARATOR_AUTH=on` and `NARATOR_MODELS=remote` in `apps/desktop/.env`.
5. `rm -rf apps/api/.wrangler` resets local R2 and D1 (then `db:migrate:local` and `seed:client` again).

**Remote (production)**
- **Needs,** exported from the root `.env`:
  - `MODEL_KEY_MASTER` (the same value as the GitHub secret);
  - `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY` (an R2 API token with Object Read & Write on `narator-models` only);
  - `CLOUDFLARE_ACCOUNT_ID`, plus `CLOUDFLARE_API_TOKEN` = the deploy token, for the D1 write.
- **First time,** in order:
  1. apply Terraform (it creates the bucket);
  2. deploy the Worker (it needs the `MODELS` binding and the secret);
  3. publish all five, each with `--min-app <current app version> --remote`:
     ```bash
     K=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
     pnpm -C apps/api publish:model panel-detector 2026.10.1 ../desktop/resources/models/best.onnx --min-app 1.0.0 --remote
     pnpm -C apps/api publish:model face-detector 2026.10.1 ../desktop/resources/models/anime-face-detector.onnx --min-app 1.0.0 --remote
     pnpm -C apps/api publish:model face-embed 2026.10.1 ../desktop/resources/models/vision_model.onnx --min-app 1.0.0 --remote
     pnpm -C apps/api publish:model kokoro 1.0 ../desktop/resources/models/kokoro-v1.0.onnx --url $K/kokoro-v1.0.onnx --min-app 1.0.0 --remote
     pnpm -C apps/api publish:model kokoro-voices 1.0 ../desktop/resources/models/voices-v1.0.bin --url $K/voices-v1.0.bin --min-app 1.0.0 --remote
     ```
- **A new model version:**
  1. Publish it with `--min-app` set to the first app version that should get it.
  2. That's all. Those apps download it at their next launch. Until it finishes, only stages using that
     model wait: the old file can't be decrypted, because the server hands out the newest key only.
- **Versions** are numbers only (`2026.10.1`). A `name@version` is published once; the unique index
  refuses a repeat, so bump the version instead.
- **A bad model:** publish a fixed version. In an emergency, `--deactivate <name>@<version> --remote`
  withdraws it: no key, no download.
- **Retiring old versions:** raise `MIN_APP_VERSION` in `wrangler.toml` and deploy. Optionally delete old
  R2 objects in the dashboard, but only for versions that no app at or above the floor can receive.
- **Watching for abuse** (`wrangler d1 execute narator --remote --env production`):
  - `SELECT * FROM audit_log WHERE kind IN ('model_download_flag','models_rate_limited') ORDER BY at DESC;`
  - Revoke the device or ban the user. The ban kills their tokens.

## Rollback

- **Worker**: `pnpm -C apps/api exec wrangler rollback --env production`, or
  re-run `deploy-api.yml` from an earlier commit via `workflow_dispatch`.
- **D1 migration**: expand-only means there is nothing to revert — the old
  code already tolerated the new schema. A bad migration is fixed forward.
- **Infra**: revert the `infra/` commit and let HCP apply the revert; don't
  hand-edit state.
