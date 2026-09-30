# Production-readiness audit (2026-09-30)

Four read-only audits, each using the matching engineering skills, checked against the code. This page ranks what
they found. The full findings, with evidence, file paths and fixes, are in:

| Report | Scope | Critical | High | Medium | Low |
|---|---|---|---|---|---|
| [operations.md](operations.md) | Release, rollback, CI/CD, observability, backups, dependencies, legal, tests; a verdict per service | 2 | 7 | 11 | 6 |
| [security.md](security.md) | Authz, OAuth, Electron hardening, CI supply chain, `pnpm audit` | 0 | 0 | 3 | 5 |
| [api-web-code-quality.md](api-web-code-quality.md) | `apps/api` + `apps/web`: correctness, data access, errors, tests, Next practices | 0 | 4 | 13 | 24 |
| [desktop-code-quality.md](desktop-code-quality.md) | `apps/desktop`: architecture rules, errors, cancellation, leaks, types, tests | 0 | 2 | 6 | 5 |

## Verdicts

| Service | Verdict | Why |
|---|---|---|
| Web (`narrator.dineshwar.me`) | **GO with risks** | Works; gaps are SEO/metadata, error states and no monitoring |
| API (`narrator-api.dineshwar.me`) | **GO with risks, for the closed beta** | Auth and authz are sound. Telemetry batches break D1's limit, nothing is monitored, and deploys ignore CI |
| Desktop | **NO-GO** | Licensing (AGPL models), no distribution or update channel, Electron is end-of-life, installers are unsigned |

## Ship blockers, in the order to tackle them

Each was re-checked against the code before this page was written. The ids link to the full entry in the source report.

1. **AGPL-licensed detector models (O-1, Critical, legal).**
   - The problem: `best.onnx` and `anime-face-detector.onnx` both carry `AGPL-3.0 License (https://ultralytics…)` in their ONNX metadata (verified). Shipping them in a closed-source paid app, even encrypted, needs an Ultralytics Enterprise licence.
   - The fix: buy that licence, or retrain on a permissively licensed detector.
   - Decide this before any desktop release.
2. **No way to get the desktop app to users (O-2, Critical).**
   - The problem: installers exist only as 14-day CI artifacts in a private repo. There are no Releases, no auto-update, and `BETA_DOWNLOAD_URL` is empty. Raising `MIN_APP_VERSION` would lock users out with nothing to update to.
   - The fix: GitHub Releases or R2 plus `electron-updater`, and a download link on `/beta`.
3. **Telemetry batches break D1's parameter limit (O-4 = A-1, High).**
   - The problem: the desktop sends up to 200 events per batch (`apps/desktop/main/features/account/telemetry.ts`), and `apps/api/src/routes/events.ts` inserts them in one statement. D1 allows 100 bound parameters per query, so any batch over 14 events fails, and telemetry sync stalls after the first real pipeline run.
   - The fix: chunk the insert (14 rows per statement) inside a `db.batch`.
   - Small fix; do it first.
4. **Electron 35 is end-of-life (O-3, High).** `pnpm audit` reports 28 high advisories, mostly Electron, plus `sharp` 0.35.3 (0.35.4 fits the existing pin). Upgrade Electron (re-test the native rebuilds: better-sqlite3, sharp, onnxruntime-node) and bump sharp.
5. **API deploys ignore CI (O-5, High).**
   - The problem: `deploy-api.yml` runs on every push to `main` even when CI failed (0f20ccd deployed on red CI), and never typechecks.
   - The fix: trigger deploy from a `workflow_run` of CI with `conclusion == success`, or make it depend on the same jobs. Also restrict the `production` environment to `main`.
6. **Nothing watches production (O-6 = A-2, High).** There's no alerting, uptime check, error tracking or retained Worker logs, and `/health` doesn't touch D1. The desktop can't run without the API.
   - Minimum: Workers Logs or Logpush on, a `/health` that queries D1, a free uptime monitor, and Sentry (or similar) in the Worker and the desktop main process.
7. **The desktop can't cancel its heavy work (D-1, D-2, High).**
   - `apps/desktop/main/shared/media/ffmpeg.ts` spawns ffmpeg with no kill, abort signal or timeout: Cancel and quit leave it running, and a hung ffmpeg hangs the stage.
   - `apps/desktop/main/shared/llm/llmService.ts` never passes the abort signal into `llm.invoke`, so Cancel doesn't stop an in-flight (billed) call.
   - Both confirmed.
8. **No tested backups, and the secrets live in one place (O-9, High).**
   - D1 and R2 have no `prevent_destroy`, there's no D1 export schedule, and no restore has been tried.
   - `MODEL_KEY_MASTER` and `BETTER_AUTH_SECRET` exist only in the laptop's `.env` and in GitHub secrets, where they can't be read back. Keep a copy in a password manager.
9. **Unsigned installers, and the packaged build is never booted in CI (O-7, O-8, High).** macOS reports "damaged" and Windows shows SmartScreen. A missing runtime dependency ships silently, as CLAUDE.md itself warns.
10. **Sign-in email failures are invisible (A-3, High).**
    - `apps/api/src/auth.ts` logs the OTP to the console when `RESEND_API_KEY` is empty. That's latent in production, but a lost secret would print sign-in codes into the logs.
    - A Resend error is swallowed, so the user just never gets a code.
    - Fail loudly in production instead.
11. **A D1 table-rebuild migration would cascade-delete child rows on deploy (A-4, High, latent).** See the report for the guard. It matters the first time a column is altered or dropped.

## Next, once the blockers are done (Medium)

- **Abuse and hardening:**
  - `/v1/events` accepts cookie sessions without the device check or beta gate (S-1);
  - beta-update emails have no cooldown (S-3);
  - the desktop renderer has no CSP and `sandbox: false`, with `files.import` taking any path (S-2).
- **Correctness:**
  - the device-limit check-then-insert race;
  - `inserted` returns the wrong count;
  - one corrupt `wrapped_key` fails the whole manifest;
  - a banned user's token works for up to 15 minutes.
- **Desktop maintainability:**
  - cancellation is the string `'cancelled'` matched in 37 places (D-3);
  - orchestration has no `tools/checks` coverage (D-4);
  - swallowed errors (D-5, D-6);
  - oversized files, starting with `RawImageBboxCanvas.tsx` at 888 lines (D-7);
  - `exhaustive-deps` disables (D-8).
- **Web:** SEO and metadata; private pages should be `noindex` (W-1); API error states on the account page.
- **Already found by the docs pass:**
  - `NARRATION_WORDS_PER_PANEL` has no effect;
  - Sarvam TTS spend is missing from the usage ledger;
  - the reset dialog says faces are kept but deletes them;
  - `openrouterImage` throws "undefined";
  - Google sign-in during the desktop OAuth resume is untested.

## What's solid

- **Auth and authorization are sound:** 0 critical or high security findings.
  - OAuth 2.1 + PKCE with a loopback redirect.
  - EdDSA JWTs verified against a cached JWKS.
  - Refresh-token rotation with replay revocation.
  - An Origin check on cookie writes.
  - A per-user rate limit.
- **The architecture rules in `CLAUDE.md` hold:** no `shared/`/`core/` imports of features, and no feature-to-feature edge outside the documented list.
- **Model keys never leave the main-process memory map,** and the renderer status type has no key field.
- **Checks are green:** typecheck, lint and tests pass on all apps, and CI runs every app on each push.

## Suggested fix order

1. **This week, small and high value:** O-4/A-1 (telemetry chunking), O-5 (deploy after CI), A-3 (fail loudly on email), D-1/D-2 (cancellation), the D1 health check plus an uptime monitor, and a password-manager copy of the two master secrets.
2. **Before the first desktop release:** decide the licence (O-1), release channel and auto-update (O-2), the Electron upgrade (O-3), signing (O-7), a packaged-boot CI step (O-8), and backups (O-9).
3. **Then:** the Medium list above.
