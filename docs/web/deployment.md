# Deployment

How `apps/web` reaches https://narrator.dineshwar.me: the Vercel project defined in Terraform, its git integration, root directory, the Ignored Build Step, managed env vars, and forcing a production build.

## Key files

| Path | Role |
|---|---|
| `infra/vercel.tf` | Vercel project, domain and two env vars |
| `docs/INFRA.md` | Credentials notebook, deploy runbook, bootstrap steps |
| `.github/workflows/ci.yml` | Checks only; no workflow builds or deploys the web app |
| `apps/web/next.config.ts` | Empty; framework defaults |
| `apps/api/wrangler.toml` | Production `WEB_ORIGIN`, which must equal the deployed web origin |

Credentials, tokens and the bootstrap sequence are in [../INFRA.md](../INFRA.md); this doc does not repeat them.

## The Vercel project (`infra/vercel.tf`)

| Resource | Setting |
|---|---|
| `vercel_project.web` | name `narator-web`, `framework = "nextjs"`, `root_directory = "apps/web"`, GitHub `git_repository` (`var.github_repo`) |
| `vercel_project_domain.narrator_web` | domain `narrator.<var.domain>` (`narrator.dineshwar.me`) |
| `vercel_project_environment_variable.api_url` | `NEXT_PUBLIC_API_URL = https://narrator-api.<domain>`, targets `production` and `preview`, not sensitive |
| `vercel_project_environment_variable.turnstile_sitekey` | `NEXT_PUBLIC_TURNSTILE_SITE_KEY` = the `cloudflare_turnstile_widget.narrator` sitekey, same targets, not sensitive |

Terraform (HCP) manages only these, plus `narrator.*` DNS, D1 and Turnstile (see `../INFRA.md`); never zone-wide settings, because the zone hosts other sites.

- **Git integration owns builds.** Pushing to `main` triggers a Vercel build; there is no GitHub Actions deploy for the web app. The Vercel GitHub App must be installed on the repo (bootstrap step in `../INFRA.md`) for the `git_repository` link to work.
- **Root directory `apps/web`.** In a pnpm workspace Vercel installs from the workspace root's lockfile but builds in `apps/web`. There is one lockfile at the repo root.
- **Env vars are public and build-time.** Both are `NEXT_PUBLIC_*`, inlined in the client bundle. Changing one in Terraform needs a new deployment to take effect. Only `production` and `preview` targets exist. Preview deployments get the production API URL, but the API only allows its `WEB_ORIGIN`, so sign-in on a preview URL fails CORS and the CSRF Origin check (expected; test auth locally or on production).
- **Same-site requirement.** The web and API hosts share `dineshwar.me`, which is what lets `SameSite=Lax` host-only API cookies work from the web app ([architecture.md](architecture.md)). Moving either host to another registrable domain breaks sign-in.
- **API contract.** `WEB_ORIGIN` in `apps/api/wrangler.toml` (and, outside this repo's files, the Google OAuth client and Turnstile widget settings) assume `https://narrator.dineshwar.me`; a domain change is an API change too.

## The Ignored Build Step

```
ignore_command = "git diff --quiet HEAD^ HEAD -- . ../../pnpm-lock.yaml"
```

Vercel's convention: exit 0 means skip the build, non-zero means build. `git diff --quiet` exits 0 when nothing differs, so the build is skipped when neither `apps/web` nor the lockfile changed between the previous commit and this one.

**Why the paths are relative to `apps/web`:** Vercel runs the command inside the project's root directory, not the repo root. A repo-root path such as `apps/web` there resolves to `apps/web/apps/web`, matches nothing, and every build is skipped. That bug happened once (commit "Fix Vercel's skipped builds"). `.` means "the web app" and `../../pnpm-lock.yaml` is the root lockfile.

Limits of the check:
- It compares only `HEAD^` to `HEAD`, so a push of several commits where an early one touched `apps/web` and the last did not will skip. Use a forced build if that happens.
- API-only, desktop-only or docs-only pushes are skipped on purpose.
- `apps/web` depends on nothing outside itself except the lockfile (no workspace packages), which is why two paths suffice. If the web app ever imports from `packages/*`, add that path.

## Forcing a production build

When `main` needs a deploy without a web change (an env var change, a skipped build), create a deployment through the Vercel API from the git source. The command, which reads the token from the root `.env` through bash, is in [../INFRA.md](../INFRA.md) under "Web (`apps/web`)". Alternatives: "Redeploy" in the Vercel dashboard, or promote an earlier deployment (Deployments, then Promote to Production), which is also the rollback path.

After a deploy, check that the site loads and that sign-in works end to end: the browser talks to the API cross-origin, so a wrong `NEXT_PUBLIC_API_URL` shows up as failed calls, not a build error.

## Gotchas

- CI does not build the web app (`next build`); only typecheck, lint and e2e against `next dev`. A production-only build error (for example an SSR-time use of `window`) is first seen on Vercel.
- `pnpm -C apps/web build` is a plain `next build`; nothing else is generated.
- Never edit the project settings in the Vercel dashboard for things Terraform owns (`root_directory`, `ignore_command`, the two env vars); the next apply reverts them.
