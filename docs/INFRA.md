# Infrastructure

`narrator.dineshwar.me` (web, Vercel) and `narrator-api.dineshwar.me` (Worker, Cloudflare) live on
Dineshwar's personal domain, `dineshwar.me`, which also hosts other sites. Terraform and CI touch only
`narrator`-prefixed DNS names and resources. They never manage the zone itself or any zone-wide setting
(SSL mode, DNSSEC, and so on), because those apply to every site on the domain.

## What's live (bootstrapped 2026-09-30)

| Piece | Where | Deployed by |
|---|---|---|
| Web (`apps/web`) | https://narrator.dineshwar.me, Vercel project `narator-web` (root `apps/web`) | Vercel's git integration, on push to `main` when `apps/web` or the lockfile changed |
| API (`apps/api`) | https://narrator-api.dineshwar.me, Worker `narator-api` (`--env production`) | `.github/workflows/deploy-api.yml`, on push to `main` touching `apps/api/**` |
| Database | D1 `narator` (id `0dbd471c-c2c7-4ece-9524-14c7b3b32166`, in `wrangler.toml`) | migrations applied by `deploy-api.yml` |
| Model files | R2 bucket `narator-models` (private, served only through the Worker) | `pnpm -C apps/api publish:model --remote` |
| DNS | `narrator` CNAME → Vercel; `send.narrator` MX + SPF, `resend._domainkey.narrator`, `_dmarc.narrator` for Resend | Terraform |
| Turnstile, Vercel project + its env vars | Cloudflare account, Vercel account | Terraform |
| Terraform state | HCP Terraform org `narrator-infra`, workspace `narator-infra` | `terraform apply` from this machine |

**Still to do after bootstrap:**
- **Make yourself `admin`** in production D1 once you've signed in on the web; the beta gate (`BETA_CLOSED=true`) blocks the desktop otherwise:
  ```bash
  pnpm -C apps/api exec wrangler d1 execute narator --remote --env production \
    --command "UPDATE user SET role='admin' WHERE email='you@example.com'"
  ```
- **Click Verify** in Resend.
- **Publish the models** (below). This needs the R2 API token.

## Ownership split

- **Terraform (`infra/`) owns what exists:** the `narrator` DNS records, D1, the R2 bucket, the Turnstile widget,
  and the Vercel project with its env vars. It reads the `dineshwar.me` zone as a `data` source and never creates,
  deletes or reconfigures it.
- **Wrangler owns what runs:**
  - the Worker's code, custom domain and vars (`apps/api/wrangler.toml` `[env.production]`);
  - its secrets (`deploy-api.yml`);
  - migrations.
- **Vercel's git integration owns web builds.** No GitHub Actions workflow builds or deploys `apps/web`.

## Credentials: the root `.env` notebook

The root `.env` (git-ignored) holds every token and id. Nothing reads it automatically: values are copied to HCP
variables, GitHub `production` secrets or `wrangler.toml` from it.

- **Lines carry inline comments** (`KEY="value"   # note`).
  - **Never extract a value with `grep | cut`.** That keeps the quotes and the comment, which is how the first
    GitHub secrets went in broken.
  - Let bash parse the file instead:
    ```bash
    bash -c 'set -a; . ./.env; set +a; <command using $KEY>'
    ```
- **`TF_TOKEN_app_terraform_io` must be a USER token** (HCP → Account settings → Tokens). An organization token
  (`api-org-…`) can edit workspaces and variables, but can't queue plans or applies.
- **Two Cloudflare tokens:**
  - `CLOUDFLARE_TERRAFORM_TOKEN`: Zone:Read + DNS:Edit on `dineshwar.me`, and on the account D1:Edit,
    Turnstile:Edit and Workers R2 Storage:Edit;
  - `CLOUDFLARE_DEPLOY_TOKEN`: Workers Scripts:Edit + D1:Edit, and on the zone Workers Routes:Edit + DNS:Edit
    (used by CI and for `--remote` wrangler commands).
- **`MODEL_KEY_MASTER` and `BETTER_AUTH_SECRET` must never change once live.** Changing either breaks every stored
  model key, or every session.

## Deploying

### Web (`apps/web`)
Push to `main`. Vercel builds only when `apps/web` or `pnpm-lock.yaml` changed.
- **The skip check runs INSIDE `apps/web`,** so its paths are relative: `git diff --quiet HEAD^ HEAD -- .
  ../../pnpm-lock.yaml`, set in `infra/vercel.tf`. Repo-root paths there match nothing, and every build gets
  skipped (the first production build was, for exactly this reason).
- **Forcing a build of `main`** without a web change:
  ```bash
  bash -c 'set -a; . ./.env; set +a; H="Authorization: Bearer $VERCEL_API_TOKEN"
  repo=$(curl -s -H "$H" https://api.vercel.com/v9/projects/narator-web | python3 -c "import json,sys; print(json.load(sys.stdin)[\"link\"][\"repoId\"])")
  curl -s -X POST -H "$H" -H "Content-Type: application/json" https://api.vercel.com/v13/deployments \
    -d "{\"name\":\"narator-web\",\"project\":\"narator-web\",\"target\":\"production\",\"gitSource\":{\"type\":\"github\",\"repoId\":$repo,\"ref\":\"main\"}}"'
  ```
- **Its env vars** (`NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`) are managed by Terraform, not the
  Vercel dashboard.

### API (`apps/api`)
Push to `main` touching `apps/api/**`. `deploy-api.yml` runs the tests, applies D1 migrations (`--remote`), then
deploys with wrangler, uploading the Worker secrets from the GitHub `production` environment:
`BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `RESEND_API_KEY`, `TURNSTILE_SECRET_KEY`,
`BETA_NOTIFY_TO` and `MODEL_KEY_MASTER`, plus `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` for wrangler.
- **Migrations must be expand-only.** They run before the new code is live, so the old code must keep working
  against the new schema. Drop or rename a column in a later release.
- **No approval gate.** GitHub's "required reviewers" needs a paid plan for private repos (the API returns 422), so
  a push to `main` deploys straight away.
- **Setting or rotating a secret** (reads `.env` safely):
  ```bash
  bash -c 'set -a; . ./.env; set +a; printf "%s" "$MODEL_KEY_MASTER" | gh secret set MODEL_KEY_MASTER --env production'
  ```
  The Turnstile secret comes from Terraform:
  `bash -c 'set -a; . ./.env; set +a; export TF_TOKEN_app_terraform_io; cd infra && terraform output -raw turnstile_secret' | gh secret set TURNSTILE_SECRET_KEY --env production`.
- **The desktop OAuth client** is seeded once per database (already done in production):
  ```bash
  bash -c 'set -a; . ./.env; set +a; CLOUDFLARE_API_TOKEN="$CLOUDFLARE_DEPLOY_TOKEN" API_ORIGIN=https://narrator-api.dineshwar.me pnpm -C apps/api seed:client --remote'
  ```
- **After changing a `[vars]` entry or a binding,** regenerate the Env types:
  `pnpm -C apps/api exec wrangler types --include-runtime=false`. Without the flag the file grows to 16k lines of
  runtime types that `@cloudflare/workers-types` already provides.

### Infra (`infra/`)
The HCP workspace is **CLI-driven**: the org has no GitHub connection, so runs start from this machine and execute
on HCP.
- **Its working directory is empty,** and you run from `infra/`. With `infra` set, the CLI uploads the whole repo
  (models, `node_modules`, `dist`) and gets OOM-killed.
- **Workspace variables:** `cloudflare_api_token` and `vercel_api_token` (sensitive), `cloudflare_account_id` and
  `resend_dkim`. `domain`, `resend_region_mx` and `github_repo` default correctly.

```bash
bash -c 'set -a; . ./.env; set +a; export TF_TOKEN_app_terraform_io; cd infra && terraform plan'
bash -c 'set -a; . ./.env; set +a; export TF_TOKEN_app_terraform_io; cd infra && terraform apply'   # review the plan, type yes
```
- **Check every plan** touches only `narrator*` names and these resources.
- **CI** (`ci.yml` `terraform` job) runs `fmt -check` and a credential-free `validate` only.
- **Linking the workspace to GitHub later** (HCP → Settings → Version Control) keeps its state; set its working
  directory to `infra` at the same time.

### Desktop (`apps/desktop`)
Not published yet. `.github/workflows/build.yml` builds unsigned installers on demand (docs/BUILD.md).
- **Packaged builds:** always use the production API and web, require sign-in, and download models.
- **Hardening:** electron-builder strips source maps and sets the Electron fuses: no `--inspect`, no `NODE_OPTIONS`,
  no run-as-node.

### Beta testers
Approve them at `/admin/beta` (your account needs role `admin`). At public launch, set `BETA_CLOSED = "false"` in
`apps/api/wrangler.toml` `[env.production.vars]` and push.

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
- **Needs,** from the root `.env` (the script reads them from the environment, so run it inside the bash-parse wrapper):
  - `MODEL_KEY_MASTER` (the same value as the GitHub secret);
  - `R2_ACCESS_KEY_ID` + `R2_SECRET_ACCESS_KEY` (an R2 API token with Object Read & Write on `narator-models` only);
  - `CLOUDFLARE_ACCOUNT_ID`, plus `CLOUDFLARE_API_TOKEN` set to the deploy token, for the D1 write.
- **Done already:** Terraform created the bucket, and the Worker is deployed with the `MODELS` binding and the secret.
- **First publish:** all five, with `--min-app` at the current app version (`apps/desktop/package.json`, 1.0.0):
  ```bash
  bash -c 'set -a; . ./.env; set +a; export CLOUDFLARE_API_TOKEN="$CLOUDFLARE_DEPLOY_TOKEN"
  M=../desktop/resources/models; K=https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0
  P="pnpm -C apps/api publish:model"
  $P panel-detector 2026.10.1 $M/best.onnx --min-app 1.0.0 --remote
  $P face-detector  2026.10.1 $M/anime-face-detector.onnx --min-app 1.0.0 --remote
  $P face-embed     2026.10.1 $M/vision_model.onnx --min-app 1.0.0 --remote
  $P kokoro         1.0 $M/kokoro-v1.0.onnx --url $K/kokoro-v1.0.onnx --min-app 1.0.0 --remote
  $P kokoro-voices  1.0 $M/voices-v1.0.bin  --url $K/voices-v1.0.bin  --min-app 1.0.0 --remote'
  ```
  File paths are relative to `apps/api`, the script's working directory.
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

## Rebuilding from scratch

If the production setup ever has to be recreated (a new account, domain or project), the order that works:
1. **Tokens** as in "Credentials" above.
2. **HCP:** a CLI-driven workspace with an empty working directory and the 4 variables.
3. **Resend:** add the domain `narrator.dineshwar.me`, and put its DKIM value in `resend_dkim` BEFORE the first
   apply.
4. **Vercel:** install the Vercel GitHub App on the repo. Terraform's `git_repository` link needs it.
5. **`terraform apply`,** then copy `d1_database_id` into `apps/api/wrangler.toml` `[[env.production.d1_databases]]`.
6. **Google Cloud Console:** create a "Web" OAuth client.
   - Redirect URIs: `https://narrator-api.dineshwar.me/api/auth/callback/google` and
     `http://localhost:8787/api/auth/callback/google`.
   - Consent scopes `email` + `profile` only (no Google review needed), and publish the consent screen.
7. **GitHub `production` secrets** (the list under "API"). Then push, which deploys the Worker.
8. **Seed the OAuth client, verify Resend, make yourself admin, publish the models.**

## Rollback

- **Worker**: `pnpm -C apps/api exec wrangler rollback --env production`, or
  re-run `deploy-api.yml` from an earlier commit via `workflow_dispatch`.
- **D1 migration**: expand-only means there is nothing to revert — the old
  code already tolerated the new schema. A bad migration is fixed forward.
- **Infra**: revert the `infra/` commit and run `terraform apply` from `infra/` (see Infra above); never hand-edit
  state.
- **Web**: promote an earlier deployment in the Vercel dashboard (Deployments → ⋯ → Promote to Production).
