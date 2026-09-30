# Operations and ship-readiness audit

Date: 2026-09-30. Scope: release process, rollback, CI, deploy safety, observability, backups, incident readiness,
capacity, desktop distribution, legal/compliance, dependencies, and test strategy for `apps/web`, `apps/api` and
`apps/desktop`. The audit was read-only: local files, read-only `gh api` calls, `curl` GETs against the live URLs,
`pnpm audit --prod`, `pnpm outdated` and `pnpm licenses list`. It deployed nothing and did not read `.env`.

Method: ship-gate categories (SEC/DB/DEPLOY/CODE/DEP/OBS), observability golden signals and alert coverage,
dependency-auditor (vulnerabilities, licences, upgrade risk), and a senior-QA review of the test pyramid.

## Verdicts

| Service | Verdict | Blocking / must-fix items |
|---|---|---|
| **Web** (`narrator.dineshwar.me`) | **GO-WITH-RISKS** | Nothing blocks. Fix soon: O-6 (no monitoring), O-16 (Vercel ignore step can skip builds), O-14 (privacy page gaps), O-21 (no security headers) |
| **API** (`narrator-api.dineshwar.me`) | **GO-WITH-RISKS** (closed beta) | Fix before widening the beta: O-4 (a `/v1/events` batch of 15 or more fails on D1), O-5 (deploys are not gated on CI), O-6 (no alerting or uptime check even though every desktop run depends on the API), O-9 (no tested backup/DR, and prod D1 has no `prevent_destroy`) |
| **Desktop** (not shipped) | **NO-GO** | O-1 (both detection models carry Ultralytics AGPL-3.0 licences), O-2 (no way to deliver or update the app), O-3 (Electron 35 is end-of-life, with 28 high advisories), O-7 (unsigned, and the Mac build is arm64 only), O-8 (the packaged app is never booted in CI). Also confirm the models are published to production (NC-3) |

---

## Findings

### Critical

#### O-1: Both object-detection models are Ultralytics YOLO, and their metadata says AGPL-3.0
- **Evidence:** The ONNX metadata strings in `apps/desktop/resources/models/`:
  - `best.onnx`: "Ultralytics YOLO11m model trained on /content/dataset/panels/data.yaml", `license: AGPL-3.0 License (https://ultralytics.com/license)`.
  - `anime-face-detector.onnx`: "Ultralytics YOLOv8x6 model …", author `Ultralytics`, same AGPL-3.0 licence.
  - `docs/LICENSING.md` §5.1 lists `best.onnx` as "Yes (trained)" and ours, and plans to encrypt and distribute both from R2 (`narator-models`) to a closed-source app.
- **What's wrong:** Ultralytics licenses weights trained with its framework under AGPL-3.0 unless you hold an Ultralytics Enterprise licence. Shipping them inside a proprietary app, encrypted and behind DRM, with no source offer does not fit AGPL terms. Serving them to users over the network (the API does this) is a distribution too.
- **Consequence:** Licence violation on the product's core pipeline (the chunk and cast stages). It also undercuts the licensing and monetisation plan, since the "our trained model" asset is not ours to lock.
- **Recommendation:** Confirm whether an Ultralytics Enterprise licence exists. If it doesn't, either buy one before shipping or retrain on a permissively licensed detector (RT-DETR from a non-Ultralytics codebase, YOLOX Apache-2.0, or a D-FINE/DETR-family model) and re-export. Record the provenance and licence of every model in `docs/LICENSING.md` §5.1.
- **Effort:** S to confirm or buy. L to retrain.

#### O-2: The desktop app has no distribution or update channel
- **Evidence:**
  - `.github/workflows/build.yml` uploads installers only as run artifacts, with `retention-days: 14`, in a private repo (`gh repo view` returned `isPrivate: true`).
  - `electron-builder.yml` has `publish: null`.
  - There is no `electron-updater` in `apps/desktop/package.json`.
  - `BETA_DOWNLOAD_URL = ""` in `apps/api/wrangler.toml` `[env.production.vars]`.
  - `gh api …/releases` and `…/tags` are both empty.
  - `docs/BUILD.md`: "no signing, no auto-update, and no Releases integration."
- **What's wrong:** Beta testers can't download a build, because artifacts in a private repo need repo access and expire after 14 days. Once the app is installed, there's no update path. Raising `MIN_APP_VERSION` makes `features/models/store.ts` throw "no longer supported — update at …", but nothing is published there to update to.
- **Consequence:** There's no delivery path at all. Security fixes (see O-3), bug fixes and model-format changes can't reach users, and the force-update lever becomes a kill switch.
- **Recommendation:**
  - Publish to GitHub Releases on a public releases repo, or to R2 behind the Worker, reusing the model-blob route pattern. Set `BETA_DOWNLOAD_URL`.
  - Add `electron-updater` with a `generic` or `github` provider. Differential updates via blockmap are already produced.
  - Tie `MIN_APP_VERSION` bumps to "a newer build is downloadable".
- **Effort:** M.

### High

#### O-3: Electron 35.7.5 is end-of-life, and `pnpm audit` reports 28 high advisories for the desktop
- **Evidence:**
  - `pnpm outdated`: `electron (dev) 35.7.5 → 44.5.1`.
  - `pnpm audit --prod`: electron advisories with patched ranges `>=38.8.6`, `>=39.8.x` and `>=41.10.6`, none of them for 35.x. Also `sharp 0.35.3` (fixed in `>=0.35.4`), `undici` via cheerio, `adm-zip` via onnxruntime-node, and `fast-uri` via electron-store/conf. Totals: 9 low, 30 moderate, 28 high, 0 critical.
  - CLAUDE.md pins "Electron 35 (via Nextron 9)".
- **What's wrong:** Electron supports only the latest three majors, so 35 gets no Chromium security patches. The app renders third-party content: scraped pages via puppeteer in a separate Chrome, and `<img>` tags from webtoons CDNs inside the Electron renderer.
- **Consequence:** Known-exploitable Chromium and V8 bugs ship to every user, and O-2 means there's no way to patch them afterwards.
- **Recommendation:** Upgrade to a supported Electron (42 or later). That likely means nextron 10, so re-verify the pins in CLAUDE.md: electron-trpc and tRPC v10, `@babel/runtime-corejs3` v7, electron-unhandled v4. Refresh the lockfile for `sharp@0.35.5`, which is already within the `^0.35.3` override.
- **Effort:** M/L for Electron. S for sharp.

#### O-4: `POST /v1/events` accepts batches of 200, but D1 allows only 100 bound parameters per query
- **Evidence:**
  - `apps/api/src/routes/events.ts`: `MAX_EVENTS_PER_BATCH = 200`, and a single `db.insert(schema.events).values(rows)` of 7 columns per row. At 200 rows that's 1,400 parameters.
  - `apps/desktop/main/features/account/telemetry.ts` sends `BATCH_SIZE = 200`.
  - Cloudflare D1 limits (docs): "Maximum bound parameters per query: 100".
  - The only API test (`test/me.test.ts` "POST /v1/events dedupe") sends one event. Local miniflare SQLite doesn't enforce D1's limit, so CI can't catch this.
- **What's wrong:** In production, any batch of more than 14 events should fail (500), since 15 × 7 = 105.
- **Consequence:** `flushLlmCalls` never advances its watermark, and `flushOutbox` never deletes. Telemetry from every active user stalls permanently after the first pipeline run: dozens of `llm_calls` rows go out in one batch. The same failing request is retried every 5 minutes, and the outbox grows without bound on the user's disk. Usage analytics, the main signal for a closed beta, is lost without anyone noticing.
- **Recommendation:** Chunk the insert server-side into groups of 14 rows (`floor(100/7)`), inside `db.batch([...])`. Also lower the desktop `BATCH_SIZE`. Add an API test that posts 50 events and asserts every row landed, and note the D1 limit in `docs/api/testing.md`.
- **Effort:** S.

#### O-5: API deploys are not gated on CI, and the deploy job never typechecks
- **Evidence:**
  - `deploy-api.yml` runs on its own `push` trigger, with no `needs:` or `workflow_run` dependency on `ci.yml`. It runs only `pnpm -C apps/api test` (vitest, which transpiles without typechecking).
  - Run history (`gh api …/actions/runs`):
    - commit `0f20ccd`: CI **failure** (the `web` e2e job), yet Deploy API **success**;
    - commit `a85fbb5`: CI failure, and the deploy failed separately;
    - commit `67ce1d0`, an API change: CI **cancelled** by the next push (`cancel-in-progress: true` on `main`), yet Deploy API **success**.
  - Branch protection and rulesets return HTTP 403 ("Upgrade to GitHub Pro or make this repository public").
  - The `production` environment has `protection_rules: []` and `deployment_branch_policy: null`.
- **What's wrong:** A commit that fails typecheck or the web↔API e2e contract still goes to production. There is no human gate, and none is possible on this plan. Any branch can run `workflow_dispatch` against `production` and receive every production secret.
- **Consequence:** A type error or broken auth contract reaches all users. The e2e suite, the only test of the web↔API↔desktop OAuth contract, is advisory at best.
- **Recommendation:**
  - Trigger the deploy with `workflow_run: { workflows: [CI], types: [completed] }` and `if: conclusion == 'success'`, or make deploy a job in `ci.yml` with `needs: [api, web]`.
  - Add `pnpm -C apps/api typecheck` to the deploy job.
  - Set the environment's deployment branch policy to `main` only. This works on free plans, unlike required reviewers.
- **Effort:** S.

#### O-6: No alerting, no uptime checks and no error tracking anywhere, while the desktop cannot run without the API
- **Evidence:**
  - `grep` for sentry, posthog, datadog, `@vercel/analytics`, logtail, axiom, betterstack and uptime across `apps/*/package.json`, `apps/web/app` and `apps/api/src` finds nothing.
  - `apps/api/wrangler.toml` has no `[observability]` block. `docs/api/operations.md` confirms logs are only visible live via `wrangler tail`.
  - Terraform (`infra/`) has no Cloudflare notification policies or health checks.
  - The desktop side:
    - `features/account/session.ts` `requireSignedIn` has "No offline grace" (offline since launch blocks runs);
    - model keys live in memory only and come from `/v1/models` (`features/models/store.ts`).
- **What's wrong:** The API is a hard runtime dependency for every desktop pipeline run and every encrypted-model load, and nothing watches it. `/health` returns a static `{ok:true}` and never touches D1 (`src/index.ts`).
- **Consequence:** An API, D1, Resend or DNS outage stops every user from working, and you hear about it from users. No history exists afterwards for diagnosis: Worker logs aren't persisted, and the Web and Worker have no error aggregation.
- **Recommendation (minimum viable):**
  1. `[observability] enabled = true` (Workers Logs) in `[env.production]`.
  2. A free external uptime check (Better Stack, UptimeRobot or Cloudflare Health Checks) on `/health` and on `https://narrator.dineshwar.me/`, alerting to email or phone.
  3. Make `/health` run `SELECT 1` against D1.
  4. Cloudflare notification policies for Worker error rate and D1, in Terraform.
  5. Sentry (free tier) for the Worker (`@sentry/cloudflare`) and the desktop main and renderer processes (`@sentry/electron`). Sentry must scrub paths to keep the telemetry promise.
- **Effort:** S for items 1 to 4. M for item 5.

#### O-7: Desktop installers are unsigned and un-notarized, and the Mac build is Apple-Silicon-only
- **Evidence:**
  - `electron-builder.yml` has `mac: identity: null`.
  - `build.yml` sets `CSC_IDENTITY_AUTO_DISCOVERY: false`, and its matrix is `macos-latest` (arm64) plus `windows-latest`.
  - `docs/BUILD.md` tells users to run `xattr -cr /Applications/Narator.app`, and to click through SmartScreen with "Run anyway".
- **What's wrong:** On current macOS, the app shows as "damaged" until the user runs a terminal command. On Windows it gets a SmartScreen block, and some AV products quarantine unsigned Electron apps. Intel Macs can't run the app at all. Unsigned builds also can't use `electron-updater` on macOS (Squirrel.Mac requires a signature), which compounds O-2.
- **Consequence:** High drop-off at install. Users learn to bypass OS security for this app, and there's no future path to auto-update on Mac.
- **Recommendation:** Get an Apple Developer ID ($99/yr) and set up notarization (`notarize: true` plus App Store Connect API key secrets). For Windows, use an OV/EV certificate or Azure Trusted Signing. Add `macos-13` or a universal target. For the closed beta only, documenting the `xattr` step is acceptable.
- **Effort:** M (mostly credentials).

#### O-8: The packaged app is never launched in CI
- **Evidence:**
  - CLAUDE.md: "nextron sets `ELECTRON_BUILDER_ALLOW_UNRESOLVED_DEPENDENCIES`, so a missing dep doesn't fail the build; it ships and dies at launch … boot the packaged app (`dist/linux-unpacked/`), not just `pnpm build`."
  - `build.yml` runs typecheck, check, lint and build, then uploads. No step launches the output.
  - `ci.yml` never runs `pnpm build` for the desktop.
- **What's wrong:** The known failure mode (a `Cannot find module` at launch, a native module ABI mismatch, a missing asar-unpacked `sharp` or onnxruntime) is invisible until a user opens the app.
- **Consequence:** A broken installer reaches testers, and without O-2 and O-6 no one finds out quickly.
- **Recommendation:** After `pnpm build`, launch the unpacked app with `--smoke`, or use Playwright's `_electron.launch`. Wait for the main log line `[startup]` with no `backend initialization failed`, confirm `app.db` migrated, confirm one tRPC query answers, then quit. Run it on all three OSes, using `xvfb-run` on Linux.
- **Effort:** M.

#### O-9: No tested backup or disaster recovery, and the irreplaceable secrets live on one laptop
- **Evidence:**
  - `infra/cloudflare.tf`: `cloudflare_d1_database.narator` and `cloudflare_r2_bucket.models` have no `lifecycle { prevent_destroy = true }`.
  - The HCP workspace is CLI-driven from the laptop (`docs/INFRA.md`).
  - No scheduled `wrangler d1 export` exists, and INFRA.md "Rollback" never mentions D1 Time Travel (`wrangler d1 time-travel restore`).
  - INFRA.md: "`MODEL_KEY_MASTER` and `BETTER_AUTH_SECRET` must never change". Their only readable copy is the git-ignored root `.env`, because GitHub secrets are write-only.
  - `vision_model.onnx` and `anime-face-detector.onnx` are git-ignored ("copy them in by hand", `docs/BUILD.md`).
- **What's wrong:** Recovery depends on Time Travel alone: 7 days on Free, 30 on Paid (plan unknown, NC-2). Nobody has ever run a restore. A mistaken `terraform destroy`, or a rename of `name = "narator"`, deletes the production DB. Losing the laptop means losing the ability to publish model versions, since `MODEL_KEY_MASTER` is gone. It could also lose the only copy of two model source files.
- **Consequence:** Permanent loss of accounts, devices and audit data, or a forced key rotation that bricks every stored model key.
- **Recommendation:**
  - Add `prevent_destroy` on D1 and R2.
  - Run a nightly GitHub Action: `wrangler d1 export --remote` into a private, versioned R2 bucket (or an artifact).
  - Document a Time Travel restore in INFRA.md, and run it once against a scratch DB.
  - Put `.env` in a password manager (1Password or Bitwarden) and keep the model sources in LFS or offline storage.
- **Effort:** S.

### Medium

#### O-10: Email-OTP send failures are silent
- **Evidence:** `apps/api/src/auth.ts` `sendVerificationOTP` calls `await resend.emails.send(...)` and never inspects the returned `{ error }`. The Resend SDK returns API errors instead of throwing. `routes/beta.ts` does check `error`, which shows the pattern is known.
- **Consequence:** If Resend rejects the send (unverified domain, quota, bad key), the user is told a code was sent, no email arrives, and nothing is logged. Email sign-in breaks with no signal. INFRA.md still lists "Click Verify in Resend" as to-do (NC-4).
- **Recommendation:** `const { error } = await …; if (error) { console.error('[otp] resend', error.name); throw new Error('email_failed') }`. Pair it with O-6 logs.
- **Effort:** S.

#### O-11: Worker logging and error handling are minimal
- **Evidence:** 4 `console.*` calls in all of `apps/api/src`. No `app.onError` in `src/index.ts`, no request or correlation id, no structured logs. `/health` is static (see O-6).
- **Consequence:** A 500 is indistinguishable from a 401 storm, and there's no latency or error-rate view beyond the Cloudflare dashboard defaults.
- **Recommendation:** Add `app.onError` logging `{route, status, cfRay, err.name}` as JSON. Enable Workers Logs. Put `cf-ray` in error bodies so users can quote it.
- **Effort:** S.

#### O-12: Desktop crash handling stays local
- **Evidence:**
  - `main/background.ts`: `electron-unhandled` logs JS exceptions and shows a dialog.
  - There's no `crashReporter.start`, and no `render-process-gone` or `child-process-gone` handler.
  - onnxruntime, sharp and better-sqlite3 are native, so a native crash leaves no trace.
  - `main/trpc/system.ts` can reveal the log file, which is good, but there's no "copy diagnostics / send report" path.
  - A startup failure is logged, and then the window opens anyway into a broken backend.
- **Consequence:** Beta bug reports arrive without logs, and native crashes can't be diagnosed.
- **Recommendation:**
  - Start `crashReporter` locally at minimum, or send to Sentry as in O-6.
  - Reload or show an error page on `render-process-gone`.
  - Surface the `backend initialization failed` error in the UI.
  - Add a "Copy diagnostics" action: app version, OS, last 200 log lines with paths redacted.
- **Effort:** M.

#### O-13: No data retention for production D1 tables
- **Evidence:** `events`, `audit_log` (a model-download row per blob fetch), `verification`, `rate_limit` (Better Auth `storage: "database"`) and expired `oauth_access_token` rows are never pruned. No `scheduled` handler or cron trigger exists in `src/` or `wrangler.toml`. D1 Free allows 500 MB per DB (NC-2).
- **Consequence:** Growth without bound, eventually write failures at the size cap. The privacy page also promises nothing about retention (O-14).
- **Recommendation:** Add a daily `scheduled()` cron that deletes `events` older than N days (after aggregation), `audit_log` older than 12 months, and expired verification, rate-limit and token rows. Publish those periods on the privacy page.
- **Effort:** S.

#### O-14: The privacy page falls short of the actual processing and of basic GDPR/CCPA content
- **Evidence:** `apps/web/app/privacy/page.tsx`.
- **What's wrong:**
  - Missing entirely: controller identity and contact; processors (Cloudflare, Vercel, Resend, Google OAuth); legal basis; retention periods; data-subject rights (access and export); international transfers.
  - It omits data actually stored: name and avatar from Google (`user.name`/`image`), and the audit log, which records country and IP-derived `country_jump`.
  - It claims `app_started` includes a "GPU provider". The code sends `appVersion`, `platform` and `arch` (`main/background.ts`), so the page is wrong in the other direction.
  - Analytics are on by default with opt-out.
  - No Terms of Service page exists, although the product scrapes third-party sites and produces derivative videos.
  - There's no data-export endpoint (deletion does exist: `DELETE /v1/me`, cascade-tested).
- **Consequence:** Regulatory exposure once EU/UK/California users join the beta. The page's inaccuracies undermine its own credibility.
- **Recommendation:** Rewrite the privacy page against the actual schema. Add a contact address, a processors list and retention periods. Add a ToS. Consider opt-in analytics for the EU, and a `GET /v1/me/export`.
- **Effort:** S/M.

#### O-15: No release versioning, changelog or tags
- **Evidence:**
  - `apps/desktop/package.json` `version: 1.0.0` (never released); api and web are `0.1.0`.
  - No CHANGELOG anywhere, and no git tags.
  - `build.yml` triggers on `v*` tags but never derives the app version from the tag.
  - Model selection and `MIN_APP_VERSION` compare against `app.getVersion()`.
- **Consequence:** Tag `v1.1.0` produces an app that reports `1.0.0`, which breaks `--min-app` model targeting and the update floor. Nobody can tell which build a tester is running.
- **Recommendation:** In `build.yml`, fail if `github.ref_name != v${package.version}`, or set the version from the tag. Keep a `CHANGELOG.md` (the changelog-generator skill fits). Tag API deploys too.
- **Effort:** S.

#### O-16: Vercel's ignore step compares only `HEAD^..HEAD`, and web deploys ignore CI
- **Evidence:** `infra/vercel.tf`: `ignore_command = "git diff --quiet HEAD^ HEAD -- . ../../pnpm-lock.yaml"`. Vercel's git integration deploys `main` whatever the CI result (INFRA.md "Vercel's git integration owns web builds").
- **Consequence:** If one push contains several commits and `apps/web` changed in any commit but the last, the build is skipped and production web goes stale without notice. A web commit that fails e2e still deploys.
- **Recommendation:** Diff against `$VERCEL_GIT_PREVIOUS_SHA` (falling back to `HEAD^`). Optionally enable Vercel's "wait for GitHub checks" or deploy via `vercel deploy --prebuilt` from CI.
- **Effort:** S.

#### O-17: First-run cost is high: a ~400 MB installer, ~1.2 GB of models, and missing system tools
- **Evidence:**
  - The local `dist/Narator-1.0.0.AppImage` is 391 MB. Its `app.asar.unpacked/node_modules/onnxruntime-node` is 373 MB and ships **every platform's** binaries: `darwin/arm64` 75 MB, and `linux/x64` 297 MB including the 251 MB `libonnxruntime_providers_cuda.so`.
  - `docs/LICENSING.md` §5.1 lists model sizes of 80 + 390 + 352 + 326 + 28 MB, about 1.18 GB, downloaded after sign-in.
  - ffmpeg is not bundled (`docs/BUILD.md`), so the video and music stages fail on a clean machine.
  - `main/features/sources/puppeteer/genericScraper.ts` looks for Chrome only in Linux paths (`/usr/bin/google-chrome…`) and skips puppeteer's download (`.puppeteerrc.cjs`), so the generic scraper always fails on macOS and Windows unless `PUPPETEER_EXECUTABLE_PATH` is set.
- **Consequence:** Slow installs and first runs, and stages that fail on the target OSes with developer-facing messages ("npx puppeteer browsers install chrome").
- **Recommendation:**
  - Exclude foreign-platform and CUDA/TensorRT binaries via electron-builder `files` filters (confirm with NC-5).
  - Bundle `ffmpeg-static`, or detect ffmpeg on first run and link to an installer.
  - Add macOS and Windows Chrome/Edge paths, or use Electron's own `BrowserWindow` for scraping.
  - Add a first-run checklist screen: keys, models, ffmpeg.
- **Effort:** M.

#### O-18: CI supply-chain hardening
- **Evidence:**
  - Every action is pinned by mutable tag (`actions/checkout@v4`, `pnpm/action-setup@v4`, `cloudflare/wrangler-action@v3`, `hashicorp/setup-terraform@v3`, …).
  - `gh api …/actions/permissions` shows `sha_pinning_required: false`.
  - `wrangler-action` receives all 9 production secrets.
  - There's no `.github/dependabot.yml` or Renovate config, and `pnpm audit` doesn't run in CI.
  - pnpm is pinned only as `version: 10`, with no root `packageManager` field.
- **Consequence:** A compromised action tag exfiltrates the Cloudflare deploy token and `MODEL_KEY_MASTER`. Vulnerable dependencies (O-3) accumulate without anyone noticing.
- **Recommendation:** Pin actions to commit SHAs, with Dependabot for `github-actions` to bump them. Enable Dependabot for npm. Run `pnpm audit --prod --audit-level=high` as a non-blocking CI job. Add `"packageManager": "pnpm@10.x.y"`.
- **Effort:** S.

#### O-19: Test strategy gaps
The unit and integration base is decent. The gaps sit at the production-fidelity end.
- **Web:** CI's e2e runs against `next dev` (`playwright.config.ts`), and no CI job runs `next build`. Build-only failures (static and dynamic boundaries, env inlining) surface first on Vercel. There are no unit tests. There's no post-deploy smoke test against the live URL.
- **API:** 52 vitest tests in workerd with real miniflare D1 and R2, which is good. But miniflare doesn't enforce D1's production limits (O-4). There's no test at batch or volume size, no load test of the OAuth token endpoint under the Worker CPU limit (NC-2), and no post-deploy smoke (`curl /health` plus `/api/auth/jwks` after `wrangler deploy`).
- **Desktop:**
  - 34 `tools/checks/*.check.ts` scripts cover pure logic and real SQL.
  - Nothing tests the renderer (lint runs only the react-hooks rules), and nothing tests the packaged app (O-8).
  - macOS and Windows run `check` only on tag builds.
  - The end-to-end pipeline has no test, deliberately, to avoid paid calls. A stubbed-LLM golden chapter would cover it offline.
- **Recommendation:** In priority order: O-8 smoke, O-4 regression test, `next build` in the web job, a post-deploy smoke step in `deploy-api.yml`, and a `windows-latest` job for `pnpm -C apps/desktop check` on PRs that touch `main/`.
- **Effort:** M.

#### O-20: Remaining dependency advisories that don't need an Electron upgrade
- **Evidence:** `pnpm audit --prod`:
  - `sharp 0.35.3`: high in both desktop and web (`next>sharp`). The fix is 0.35.4, inside the root override `^0.35.3`, so only a lockfile refresh is needed.
  - `undici <7.29.1` via `cheerio`.
  - `adm-zip <0.6.1` via `onnxruntime-node` (install-time only).
  - `fast-uri <3.1.7` via `electron-store>conf`.
  - api: `esbuild 0.18` (moderate, dev-time, via `drizzle-kit`).
- **Recommendation:** `pnpm update sharp cheerio` and add a `fast-uri` override. Accept adm-zip, since it's only a postinstall path. Re-run the audit.
- **Effort:** S.

### Low

#### O-21: The web app sends no security headers
- **Evidence:** `curl -D - https://narrator.dineshwar.me/` returns only HSTS. There's no CSP, `X-Frame-Options`/`frame-ancestors`, `X-Content-Type-Options` or `Referrer-Policy`, because `apps/web/next.config.ts` is empty. The API does send them (Hono `secureHeaders`, verified on `/health`). `app/error.tsx` and `app/not-found.tsx` are absent.
- **Consequence:** `/sign-in` and `/consent` can be framed, which is a clickjacking surface on OAuth consent once third-party clients exist.
- **Recommendation:** Add a `headers()` block in `next.config.ts`. Defer the details to the security audit.
- **Effort:** S.

#### O-22: Node and tool versions drift between workflows
`ci.yml` and `deploy-api.yml` use Node 24, while `build.yml` uses Node 22. There's no `.nvmrc`. Pin one version (Electron 35 embeds Node 22, but the build uses Node only for tooling). **Effort:** S.

#### O-23: `cancel-in-progress` on pushes to `main` drops CI verdicts
The concurrency group `ci-${workflow}-${ref}` cancels main-branch runs. For example, `67ce1d0`'s CI was cancelled, so that deployed commit never got a verdict. Use `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. **Effort:** S.

#### O-24: Kokoro depends on a third-party release URL
The TTS model is served from `github.com/thewh1teagle/kokoro-onnx/releases/...` (INFRA.md "First publish"). If that release moves or GitHub rate-limits it, TTS setup fails for new installs. The sha256 check protects integrity but not availability. Mirror the file into R2 as an unencrypted row. **Effort:** S.

#### O-25: Terraform runs only from the laptop
There's no plan in CI and no drift detection. `infra/versions.tf` says "HCP Terraform runs plan/apply from git", which contradicts INFRA.md ("CLI-driven … the org has no GitHub connection"). Fix the comment. Link the VCS when convenient, so there's a plan per PR. **Effort:** S.

#### O-26: Licence notices and email policy
- The desktop bundles LGPL-3.0 `@img/sharp-libvips-*` (dynamically loaded, which is fine) plus OFL fonts and MPL `lightningcss` (build-time). No aggregated third-party notices file ships. Generate one (`pnpm licenses list --prod --json` into `THIRD_PARTY_NOTICES`) and include it via `extraResources`.
- DMARC is `p=none` with no `rua=`, so there are no reports. Add `rua` and tighten it later.
- **Effort:** S.

---

## Needs confirmation

| Id | Question | Why it matters | How to confirm |
|---|---|---|---|
| NC-1 | Do you hold an Ultralytics Enterprise licence covering `best.onnx` and `anime-face-detector.onnx`? | Decides whether O-1 is resolved or a blocker | Check purchase records |
| NC-2 | Is the Cloudflare account on Workers Free or Paid? | Free means a 10 ms CPU limit per request (Better Auth token issuance and EdDSA signing may approach it), 50 D1 queries per invocation, 100k requests/day, 500 MB D1 and **7-day** Time Travel. Paid means 30 days and 10 GB | Cloudflare dashboard → Workers & Pages → Plans. Check CPU-time p99 in the Worker metrics |
| NC-3 | Are the five models published to production R2/D1? INFRA.md still lists "Publish the models" as to-do | A packaged app with no published models fails the chunk, cast and TTS stages | `wrangler d1 execute narator --remote --env production --command "SELECT name,version,active FROM model_versions"` (read-only) |
| NC-4 | Is the Resend domain verified? The DKIM, SPF, MX and DMARC records all resolve (`dig`) | With O-10, an unverified domain means email sign-in fails silently | Resend dashboard |
| NC-5 | Do the macOS and Windows artifacts also ship the foreign onnxruntime binaries, like the Linux build does (O-17)? | About 300 MB per installer | Download a `build.yml` artifact and list `app.asar.unpacked/node_modules/onnxruntime-node/bin` |
| NC-6 | Is the root `.env` backed up anywhere off the laptop? | O-9 | Owner |
| NC-7 | Does a `/v1/events` batch of 15 or more really fail on production D1 (O-4)? This is highly likely per the documented limit, but wasn't executed | Telemetry integrity | Post 20 synthetic events against a scratch D1 with `--remote`, not production |
| NC-8 | Do GDPR/UK-GDPR apply (EU/UK beta testers)? And what is the legal position on scraping and recapping third-party manhwa (Terms of use of webtoons.com and Asura)? | O-14 scope. Content-licensing risk is outside this audit | Counsel |

---

## What's done well

- **Migration discipline.** Migrations are expand-only and applied before code (`deploy-api.yml`), and the rule is written down in three places. The rollback per service is documented, including Worker rollback, Vercel promote, model deactivation and `MIN_APP_VERSION`.
- **Deploy hygiene.** One deploy runs at a time (`concurrency: deploy-api`, no cancel). Installs are `--frozen-lockfile` everywhere. The filtered install keeps the Electron native rebuild out of the API. Secrets flow from the GitHub `production` environment and never touch the repo. The `.env`-parsing guidance exists because a real incident happened.
- **Scoped infra.** Terraform touches only `narrator*` names and treats the shared zone as read-only data. Its provider lock file is committed.
- **Desktop hardening.** Electron fuses (no run-as-node, NODE_OPTIONS or inspect; asar integrity), no source maps shipped, and a note on the LFS-pointer trap in `build.yml`.
- **Privacy by construction in telemetry.** `toLlmCallEvent` is an explicit allowlist (with a check script). Error text is classified, never sent. Event ids are idempotent, so retries dedupe server-side.
- **Account deletion.** `DELETE /v1/me` cascades to devices, audit, events, beta application and OAuth tokens, and each cascade is tested.
- **Model delivery.** sha256 verification, `.part` plus Range resume, per-user rate limits, abuse flags in `audit_log`, and an emergency `--deactivate` switch.
- **Tests at the right fidelity for the API.** They run in workerd against real miniflare D1 and R2 through `SELF.fetch`. The web e2e imports the desktop's real `oauth.ts` and `telemetryEvents.ts`, which makes it a genuine cross-app contract test.
- **API edge security.** HSTS, `secureHeaders`, the CORS origin pinned to the web origin, a manual Origin check for cookie-authenticated JSON writes, and the Workers rate limiter.
- **Honest docs.** BUILD.md states plainly what isn't done (signing, auto-update, ffmpeg), and CLAUDE.md records each version pin with its reason.
