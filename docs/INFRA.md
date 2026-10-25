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
| Desktop installers + update feed | R2 bucket `narator-releases` (PUBLIC), https://narrator-dl.dineshwar.me/<channel>/ (`stable`, `test`) — **not applied yet** | `.github/workflows/build.yml` on a `v*` tag (stable) or dispatch (test) |
| DNS | `narrator` CNAME → Vercel; `send.narrator` + `rsend.narrator` CNAMEs (Resend's return path), `resend._domainkey.narrator` DKIM, `_dmarc.narrator` for Resend | Terraform |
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
- **Setting or rotating a secret:** edit the root `.env`, then run `scripts/sync-secrets.sh`. It pushes all seven
  to the GitHub `production` environment AND the live `narator-api-production` Worker, so the two can't drift
  (a deploy uploading a different `BETTER_AUTH_SECRET` makes the stored JWKS key undecryptable: every desktop
  sign-in 500s with "Failed to decrypt private key"). The Turnstile secret is read from Terraform, not `.env`.
- **Production is the Worker `narator-api-production`** (`[env.production]` in `wrangler.toml`). The top-level
  config is local dev/tests only. Every wrangler command against prod needs `--env production`, and
  wrangler-action needs `environment: production` — without it the secrets went to a stray `narator-api`
  Worker and production ran with none (2026-09-30). The deploy's last step fails if a secret is missing, and
  the Worker itself answers 503 `server_misconfigured` rather than serving without one (`src/config/secrets.ts`).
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
  `resend_dkim`. `domain` and `github_repo` default correctly.

```bash
bash -c 'set -a; . ./.env; set +a; export TF_TOKEN_app_terraform_io; cd infra && terraform plan'
bash -c 'set -a; . ./.env; set +a; export TF_TOKEN_app_terraform_io; cd infra && terraform apply'   # review the plan, type yes
```
- **Check every plan** touches only `narrator*` names and these resources.
- **CI** (`ci.yml` `terraform` job) runs `fmt -check` and a credential-free `validate` only.
- **Linking the workspace to GitHub later** (HCP → Settings → Version Control) keeps its state; set its working
  directory to `infra` at the same time.

### Desktop (`apps/desktop`)
Not released yet; the pipeline is ready (see "Releasing the desktop app" below). `.github/workflows/build.yml`
builds unsigned installers, boots each with `--smoke`, and publishes to R2 (docs/BUILD.md).
- **Packaged builds:** always use the production API and web, require sign-in, and download models.
- **Hardening:** electron-builder strips source maps and sets the Electron fuses: no `--inspect`, no `NODE_OPTIONS`,
  no run-as-node.

### Beta testers
Approve them at `/admin/beta` (your account needs role `admin`). At public launch, set `BETA_CLOSED = "false"` in
`apps/api/wrangler.toml` `[env.production.vars]` and push.

How it flows:
1. Someone signs in and the desktop app shows "You're on the list". That screen only means their role isn't
   `beta`/`admin`; it is not an application. They apply with the form at `/beta`.
2. Applying emails the answers to `BETA_NOTIFY_TO` (the owner's inbox) and a "You're on the list" note to the
   applicant. No application means no email: that is not a mail bug.
3. At `/admin/beta`, **Invite** sets the application to `invited` and the role to `beta`, and emails "You're in".
   The applicant clicks **Check again** in the app.

The owner's account is `admin` (see "Make yourself admin" above), which already passes the gate. Grant it with
`--env production`, or the command hits the placeholder local config. Sign out and in on the web afterwards if
`/admin/beta` still says forbidden.

**Mail lands in spam at first.** SPF, DKIM and DMARC for `narrator.dineshwar.me` are all published and align. The cause
is a new sending domain with no reputation. Every mail is multipart HTML + text from `apps/api/src/services/mail.ts`, carries a
"why you got this" footer, and the applicant-facing ones set Reply-To to `BETA_NOTIFY_TO`. Mark the first ones "Not
spam" and reply to one: both train the filter. In Resend, keep open/click tracking off for the domain (rewritten links
hurt reputation). Resend delegates its return path by CNAME: `send.narrator` → `send.forge.rmta.net` and `rsend.narrator` →
`rsend-apne1.forge.rmta.net` (Tokyo, the domain's region), exactly as the Resend dashboard lists them. Resend owns the
MX and SPF behind those names, so the zone must hold **no** MX or TXT at `send.narrator`: a CNAME can't share its name
with any other record. (Terraform first declared the older MX + SPF pair there, and the two setups collided until
2026-10-01.)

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
   pnpm -C apps/api publish:model panel-detector 2026.10.2 ../desktop/resources/models/panel_detector.onnx --min-app 1.0.1 --local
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
  $P panel-detector 2026.10.2 $M/panel_detector.onnx --min-app 1.0.1 --remote   # 2026.10.1 was best.onnx (AGPL), retired
  $P facebubble     2026.10.1 $M/facebubble.onnx --min-app 1.0.0 --remote   # only after counsel (plan 09)
  $P face-embed     2026.10.1 $M/vision_model.onnx --min-app 1.0.0 --remote
  $P kokoro         1.0 $M/kokoro-v1.0.onnx --url $K/kokoro-v1.0.onnx --min-app 1.0.0 --remote
  $P kokoro-voices  1.0 $M/voices-v1.0.bin  --url $K/voices-v1.0.bin  --min-app 1.0.0 --remote'
  ```
  File paths are relative to `apps/api`, the script's working directory.
- **A new model version:**
  1. Publish it with `--min-app` set to the first app version that should get it.
  2. That's all. Those apps download it at their next launch. Until it finishes, only stages using that
     model wait: the old file can't be decrypted, because the server hands out the newest key only.
- **Release gate:** `build.yml`'s first job, `models-online`, fails the build unless every model in
  `ml/workerPool.ts` `MODEL_FILES` has an active version for the `package.json` version (prod D1, the Worker's
  rule; external URLs get a HEAD). A new model in the app = publish it before tagging. Locally:
  `bash -c 'set -a; . ./.env; set +a; export CLOUDFLARE_API_TOKEN="$CLOUDFLARE_DEPLOY_TOKEN"; node apps/desktop/tools/scripts/models-online.mjs'`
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

## Releasing the desktop app

**One-time setup** (auto mode blocks these for agents; run them yourself):
1. `cd infra && terraform plan && terraform apply`. This creates the `narator-releases` bucket and its
   `narrator-dl` custom domain (one proxied DNS record, nothing zone-wide).
2. Cloudflare dashboard → R2 → **Manage API tokens** → create a token with **Object Read & Write** on
   **`narator-releases` only**. Put it in the root `.env` as `RELEASES_R2_ACCESS_KEY_ID` / `RELEASES_R2_SECRET_ACCESS_KEY`.
3. Create the `release` environment; only `v*` tags may deploy to it:
   ```bash
   gh api -X PUT repos/:owner/:repo/environments/release \
     -F "deployment_branch_policy[protected_branches]=false" -F "deployment_branch_policy[custom_branch_policies]=true"
   gh api -X POST repos/:owner/:repo/environments/release/deployment-branch-policies -f name='v*' -f type=tag
   ```
   A manual dispatch runs from a branch, so to publish to `test` from `main`, also allow it:
   `gh api -X POST repos/:owner/:repo/environments/release/deployment-branch-policies -f name=main -f type=branch`.
4. Secrets, in the environment:
   ```bash
   bash -c 'set -a; . ./.env; set +a; for k in RELEASES_R2_ACCESS_KEY_ID RELEASES_R2_SECRET_ACCESS_KEY CLOUDFLARE_ACCOUNT_ID; do gh secret set $k --env release --body "${!k}"; done'
   ```

**Channels:** `stable/` is what users get. `test/` is for trying a build on real machines first. The feed URL is
baked into the app at build time (`resources/app-update.yml`), so a test install only ever updates from `test/`.

**Each release:**
1. Bump `apps/desktop/package.json` `version`, and add an `apps/desktop/CHANGELOG.md` entry. Commit and push.
2. Optionally dispatch **Build desktop app** with `channel=test`, then install from
   `https://narrator-dl.dineshwar.me/test/Narator-mac-arm64.dmg` / `...-win-x64.exe` and check sign-in, the model
   download and a chunk run.
3. `git tag v<version> && git push origin v<version>`. build.yml then checks that the tag equals the version,
   typechecks, runs the checks, builds, smoke-tests on both OSes, and publishes to `stable/`.
4. Publish order is enforced: versioned files first, then the stable-name copies, then `latest*.yml` last with
   `no-cache`. So no app is told about a file that isn't there, and the Cloudflare cache never serves an old feed.

**Rules:**
- **The publish refuses a version that isn't newer** on `stable`. electron-updater never downgrades, so **a rollback
  is a new, higher patch** built from the good commit.
- **Raise `MIN_APP_VERSION` only to a version already in BOTH `stable/latest.yml` and `stable/latest-mac.yml`.**
  Otherwise the API locks users out with nothing to update to.
- **The releases token can push code to every installed app.** It lives only in the `release` environment. Rotate it
  if it's ever exposed.
- macOS builds are unsigned, so macOS users get a "new version, download it" card and update by hand. Windows
  downloads in the background and installs on restart, and refuses the restart while a chapter is running.

## Rollback

- **Worker**: `pnpm -C apps/api exec wrangler rollback --env production`, or
  re-run `deploy-api.yml` from an earlier commit via `workflow_dispatch`.
- **D1 migration**: expand-only means there is nothing to revert — the old
  code already tolerated the new schema. A bad migration is fixed forward.
- **Infra**: revert the `infra/` commit and run `terraform apply` from `infra/` (see Infra above); never hand-edit
  state.
- **Web**: promote an earlier deployment in the Vercel dashboard (Deployments → ⋯ → Promote to Production).
- **Desktop**: publish a higher patch version built from the last good commit (see "Releasing the desktop app").
  Never re-upload an older `latest.yml`: installed apps ignore a lower version.
