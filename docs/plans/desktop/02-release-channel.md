# Plan 02: Release channel and auto-update

Fixes audit O-2 (Critical: no way to deliver or update the app). It also fixes these on the way:
- O-8: the packaged app is never booted in CI;
- O-15: no versioning;
- O-17: installer size and missing system tools;
- O-26: licence notices;
- the `build.yml` half of S-7: no `permissions:` block.

O-7 (signing) is stage R7, deferred by the user's decision.

Today installers exist only as 14-day artifacts of a private repo, `publish: null`, there is no updater,
`BETA_DOWNLOAD_URL` is empty, and raising `MIN_APP_VERSION` would lock users out with nothing to update to.

## Decisions (user, 2026-09-30)

- **Hosting:** a public R2 bucket `narator-releases`, served on `narrator-dl.dineshwar.me` (one scoped DNS
  record, no zone-wide settings), with the electron-updater `generic` provider. Installers are public on purpose.
  The app is useless without sign-in and models, and both stay gated by the API.
- **Signing:** the beta ships unsigned.
  - **Windows:** auto-updates. Unsigned NSIS updates work in electron-updater.
  - **macOS:** can't auto-update unsigned, because Squirrel.Mac requires a signature. The app checks for
    updates and shows "Version X is out. Download", which opens the download page.
- **Platforms:** macOS arm64 (`macos-latest`) and Windows x64. Linux builds exist only for local testing and
  the CI smoke test; they are never published.

## Status (2026-10-01)

| Stage | State |
|---|---|
| R1 | **Done.** 0.1.0 plus real `author`/`description`/`copyright`; `--smoke` (`core/smokeMode.ts` + `core/smoke.ts`); `pnpm smoke` and `tools/scripts/smoke.mjs`; the tag-equals-version check; `permissions: contents: read`; `desktop-smoke.yml` (Linux, xvfb). Proven to fail on a missing native module and on a missing migrations folder |
| R2 | **Code done, not applied.** `narator-releases` bucket (`prevent_destroy`) plus the `narrator-dl` custom domain, validated against provider 5.26.0. The user runs apply, the token, the environment and the secrets (docs/INFRA.md) |
| R3 | **Partly done.** Per-platform file sets drop other OSes' onnxruntime and better-sqlite3 binaries and the SQLite C source: better-sqlite3 went from 27 to 8.8 MB, and each mac/win installer loses roughly 300 MB of Linux libraries (Linux itself keeps its CUDA provider). ffmpeg/Chrome detection and the notices file are still open |
| R4 | **Done.** Generic publish config, `build.yml` publish job (`release` environment, aws CLI to R2, files, then stable names, then the feed last, refusing any version that isn't newer). actionlint clean. Not yet run for real (it needs R2 applied) |
| R5 | **Done.** `features/updates` plus `UpdateBanner`, and `updates.check.ts`. **Verified end to end on Linux:** 0.1.0 found, downloaded and installed 0.1.1 from a local feed. A differential download needs HTTP ranges (R2 has them; the test server didn't) |
| R6 | **Page done** (`apps/web/app/download`, account link, `download.spec.ts` green). `BETA_DOWNLOAD_URL` is deliberately still empty: set it at R8, once a build exists, or invites link to 404s |
| R7 | Later (certificates) |
| R8 | User |

**Unverified: the mac and win CI runs** (smoke on those OSes, and the publish job). They need R2 applied, then a
`channel=test` dispatch. **Last Linux packaged smoke with the final file sets:** it was blocked because `pnpm dev`
was running, and dev overwrites `app/main.js`. Rerun `pnpm -C apps/desktop smoke` once dev is stopped.

## Key files

| Path | Role |
|---|---|
| `.github/workflows/build.yml` | Unsigned mac + win builds on `v*` tags or dispatch; artifacts only |
| `.github/workflows/ci.yml` | desktop typecheck, check and lint; never builds or boots the app |
| `apps/desktop/electron-builder.yml` | `publish: null`, fuses, `mac.identity: null`, `win.target: nsis` |
| `apps/desktop/package.json` | `version: 1.0.0`, template `author` / `description`; `name` must stay `my-nextron-app` |
| `apps/desktop/main/main.ts` | Startup and quit; where the smoke mode and updater hook in |
| `apps/desktop/main/features/models/store.ts` | `update_required` → "no longer supported — update at WEB_URL" |
| `apps/desktop/main/features/sources/puppeteer/genericScraper.ts` | Chrome lookup covers Linux paths only |
| `apps/desktop/main/shared/media/ffmpeg.ts` | ffmpeg from `PATH`; not bundled |
| `apps/api/wrangler.toml` | `BETA_DOWNLOAD_URL = ""`, `MIN_APP_VERSION = "0.0.0"` |
| `apps/api/src/routes/beta.ts` | Invite email uses `BETA_DOWNLOAD_URL` |
| `infra/cloudflare.tf` | R2 `narator-models` (private); the new bucket goes next to it |
| `docs/BUILD.md`, `docs/desktop/build-and-packaging.md`, `docs/INFRA.md` | Rewritten as the stages land |

## Verified facts (2026-09-30, re-check anything version-bound)

- `nextron build` passes only these flags to electron-builder: `--mac --win --linux --x64 --arm64 --universal
  --ia32 --armv7l --config <file> --publish <x> --no-pack`. There is **no `--dir`**. For an unpacked build, run
  `nextron build --no-pack` and then `electron-builder --dir` yourself.
- nextron sets `ELECTRON_BUILDER_ALLOW_UNRESOLVED_DEPENDENCIES=true` before packaging. Running electron-builder
  directly does not, which may turn a missing dependency into a build failure. R1 reports which happens.
- `enableNodeCliInspectArguments: false` is a fuse, so Playwright's `_electron.launch` cannot drive the packaged
  app (it needs the Node inspector). The smoke test has to be built into the app.
- Latest versions: `electron-updater` 6.8.9, `electron-builder` 26.15.3 (the installed one).
- Terraform: cloudflare provider 5.26.0 is locked in `infra/.terraform.lock.hcl`.
- The local Linux AppImage is 391 MB, and 373 MB of it is `onnxruntime-node` shipping **every** platform's
  binaries, including the 251 MB CUDA provider (O-17). Whether the mac and win installers do the same is
  unconfirmed (NC-5).

## Stages

| Stage | Scope | Runs in | Done means |
|---|---|---|---|
| R1 | Version rule, app metadata, **packaged smoke test** (local + CI), `permissions:` on build.yml | desktop lane, before plan 03 | `pnpm -C apps/desktop smoke` exits 0 locally; build.yml runs the smoke on mac and win; a Linux smoke workflow runs on dependency and build changes; a deliberately broken dep makes the smoke fail (proven once, then reverted) |
| R2 | Infra: bucket, custom domain, token, `release` environment | parallel (infra only) | `terraform validate` is green; the user applied it; `curl -I https://narrator-dl.dineshwar.me/` answers from R2 |
| R3 | Installer size, clean-machine prerequisites, third-party notices | desktop lane, after plan 03 | the installer size for each OS is reported before and after; ffmpeg and Chrome are detected on mac and win paths with a user-facing message; `THIRD_PARTY_NOTICES.txt` ships in `resources/` |
| R4 | Publish workflow to R2 (`test` and `stable` channels) | desktop lane | a dispatch to `test` uploads a complete, installable channel; `latest*.yml` is uploaded last with `no-cache`; the publish refuses a version that isn't newer |
| R5 | In-app updater (`features/updates`) and its UI | desktop lane | the local AppImage update test passes (0.0.1 → 0.0.2 through a localhost feed); Windows restart is refused during a run; macOS shows the manual banner |
| R6 | Web `/download` page, `BETA_DOWNLOAD_URL`, account link | parallel (apps/web) | web typecheck, lint and e2e are green, with a `/download` test |
| R7 | Signing and notarization (**later**, needs the user's certificates) | desktop lane | `codesign --verify --deep --strict` and `spctl -a -vv` pass on mac; the Windows signature is verified; mac auto-update is on |
| R8 | First release (user-driven checklist) | user | a `test` channel install works on a real Mac and a real Windows machine, then the `v*` tag goes to `stable` |

### R1: versioning and packaged smoke test

- **Version rule:**
  - `apps/desktop/package.json` `version` is the one source of truth.
  - On a tag build, `build.yml` fails unless `${GITHUB_REF_NAME#v} == version`.
  - A human bumps the version and adds an `apps/desktop/CHANGELOG.md` entry in the same commit.
  - The first beta version is **0.1.0** unless the user says otherwise. This is safe because no model is in
    production yet, so no `min_app_version` can be above it (check with the read-only query in audit NC-3).
- **Metadata:**
  - replace the template `author` (it names the nextron template's author) and `description`. The NSIS
    installer shows the author as the publisher;
  - add `copyright` to `electron-builder.yml`;
  - **leave `name` alone** (it names the userData dir).
- **Smoke mode:** `--smoke` on the command line, handled in a new `main/core/smoke.ts` that `main.ts`
  calls. It must:
  1. **Use a throwaway userData** (`app.setPath('userData', <tmp dir>)`) before anything opens `app.db`. It must
     never touch a real user's data, and it runs on the developer's machine too.
  2. Run the normal startup, and capture the `backend initialization failed` error, which today is only logged.
  3. Open the window hidden (`show: false`), wait for `did-finish-load`, and collect
     `console-message` errors and CSP violations. Plan 03 adds a CSP, so this is where a violation gets caught.
  4. Assert the following, each as a named result:
     - migrations applied: the `__drizzle_migrations` row count equals the number of `resources/drizzle` migrations;
     - the media server answers 404, not connection refused, for a bogus asset id;
     - `sharp` and `onnxruntime-node` load in main;
     - the three worker files exist next to `main.js`;
     - the renderer root has children;
     - there are no console errors.
  5. Print one JSON line and `app.exit(0 | 1)`. A hard 60 s ceiling exits 1.
  - It stays in shipped builds. It only exits, and it is useful for support ("run with `--smoke` and send the
    output").
- **Local script:** `pnpm -C apps/desktop smoke` runs `nextron build --no-pack`, then `electron-builder --dir`,
  then the unpacked binary with `--smoke`.
  - The Linux executable is named after the npm `name` (`my-nextron-app`); mac and win use `productName`.
    Resolve all three paths.
  - On this machine `DISPLAY=:0` is a real screen and `xvfb-run` is not installed, so a hidden window matters.
- **CI:**
  - `build.yml`: run the smoke on each OS after `pnpm build`, against the unpacked output, then upload;
  - add `permissions: contents: read`;
  - new `.github/workflows/desktop-smoke.yml`: ubuntu, `xvfb-run`, on push and PR touching
    `apps/desktop/package.json`, `pnpm-lock.yaml`, `apps/desktop/electron-builder.yml`, `apps/desktop/nextron.config.js`,
    `apps/desktop/main/main.ts`, `apps/desktop/main/core/**` or `apps/desktop/main/ml/**`;
  - pin Node to one version across workflows (O-22). After plan 03 that is Electron's embedded major; until
    then, 22 in `build.yml`, as today.
- **Prove it catches the real failure once:** temporarily remove a runtime dependency from
  `apps/desktop/package.json` (e.g. `mime-types`), build, and show the smoke failing with `Cannot find module`.
  Then revert. Put the output in the report.
- **Not in scope:** Playwright, a sign-in flow, or running a pipeline stage.

### R2: infra (parallel-safe; infra/ only)

- **Terraform** in `infra/cloudflare.tf`:
  - `cloudflare_r2_bucket.releases` (`narator-releases`);
  - `cloudflare_r2_custom_domain` on `narrator-dl.${var.domain}`, using the existing zone data source;
  - `lifecycle { prevent_destroy = true }` on the new bucket.
  - Resolve the resource's attribute names against provider 5.26.0 (`terraform -chdir=infra init -backend=false`,
    then `terraform -chdir=infra providers schema -json`). Report them; don't guess.
  - **Only the one `narrator-dl` record.** Nothing zone-wide.
  - No CORS: the updater is Node and the web page uses plain links.
- **Outputs:** the public base URL, for docs.
- **User runs** (auto mode blocks these). Give them exactly:
  1. `cd infra && terraform plan && terraform apply`.
  2. Cloudflare dashboard → R2 → Manage API tokens → create a token with **Object Read & Write, only
     `narator-releases`**. Put it in the root `.env` as `RELEASES_R2_ACCESS_KEY_ID` / `RELEASES_R2_SECRET_ACCESS_KEY`.
  3. Create the environment with tag-only deploys:
     `gh api -X PUT repos/:owner/:repo/environments/release -F "deployment_branch_policy[protected_branches]=false" -F "deployment_branch_policy[custom_branch_policies]=true"`
     then `gh api -X POST repos/:owner/:repo/environments/release/deployment-branch-policies -f name='v*' -f type=tag`.
  4. Secrets, in the bash-parse form:
     `bash -c 'set -a; . ./.env; set +a; for k in RELEASES_R2_ACCESS_KEY_ID RELEASES_R2_SECRET_ACCESS_KEY CLOUDFLARE_ACCOUNT_ID; do gh secret set $k --env release --body "${!k}"; done'`.
     Check first that `CLOUDFLARE_ACCOUNT_ID` is the key name `.env` actually uses.
- **Verify:**
  - `curl -sI https://narrator-dl.dineshwar.me/<a test object>` after the user uploads one test file;
  - `gh api repos/:owner/:repo/environments/release` shows the tag policy.
- **Not in scope:** O-9's `prevent_destroy` on D1 and the models bucket. Mention it to the user; it is a
  one-line follow-up.

### R3: installer size, prerequisites, notices (after plan 03, on the final Electron)

- **onnxruntime binaries:**
  - exclude other platforms' and the GPU providers' binaries with per-platform `files` filters in
    `electron-builder.yml` (under `mac:` and `win:`);
  - **first list what the CPU execution path actually loads** on each OS. Don't remove a DLL that
    `onnxruntime.dll` depends on; DirectML is a separate provider;
  - report the installer size before and after for mac and win, from CI artifacts, and the `app.asar.unpacked`
    listing (this also settles NC-5);
  - the smoke must still pass, and so must one local chunk run on Linux (a local model, no paid call).
- **Chrome for the generic scraper:**
  - add the macOS path (`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`);
  - add the Windows paths (`%ProgramFiles%`, `%ProgramFiles(x86)%` and `%LocalAppData%` for
    `Google\Chrome\Application\chrome.exe`, then Edge `Microsoft\Edge\Application\msedge.exe`);
  - replace the developer-facing error ("npx puppeteer browsers install chrome") with one telling the user to
    install Chrome, with the link.
- **ffmpeg:** use the default (detect and link) unless the user chose to bundle it.
  - add a `system.prerequisites` query that reports whether ffmpeg, ffprobe and Chrome were found, with their versions;
  - show it as a row in Settings;
  - make the video stage's "ffmpeg not found" error name the download page (ffmpeg.org, plus `winget install ffmpeg`
    on Windows and `brew install ffmpeg` on mac).
  - If the user picks bundling instead: `ffmpeg-static`-style builds are usually **GPL** (libx264). Shipping one
    next to a closed-source app is normally aggregation (it runs as a separate process), but it carries
    notice and source-offer duties. Raise that with the user before adding it.
- **Notices:**
  - a script `apps/desktop/tools/scripts/notices.mjs` turns `pnpm licenses list --prod --json` (from
    `apps/desktop`) into `THIRD_PARTY_NOTICES.txt`;
  - add a hand-kept section for the models (CLIP MIT, Kokoro Apache-2.0, and the plan 04 detectors) and the fonts (OFL);
  - it runs in `build.yml` and in `smoke` before packaging, and the output ships through `extraResources`;
  - it is generated, not committed (add it to `.gitignore`);
  - add a "Licences" link in Settings that opens it (an enum-based open, like `system.openPath`; never a
    renderer-supplied path).
- **Not in scope:** a first-run wizard. The Settings rows are enough for the beta.

### R4: publish workflow

- **`electron-builder.yml`:**
  - `publish: { provider: generic, url: https://narrator-dl.dineshwar.me/stable/ }`, which bakes `app-update.yml`
    into the app;
  - `artifactName: ${productName}-${version}-${os}-${arch}.${ext}`, so names are predictable and distinct.
- **Channels:**
  - a `workflow_dispatch` input `channel: test | stable`;
  - a `v*` tag always means `stable`;
  - `test` builds point at `/test/`. Prefer `--config electron-builder.test.yml` (nextron forwards `--config`)
    with `extends: ./electron-builder.yml`, if the installed electron-builder supports `extends` (verify).
    Otherwise use one CI step that rewrites the URL;
  - a test build must never be able to update from `stable`, and a stable build never from `test`.
- **Build jobs** (mac, win) build with `--publish never` and upload the installers, `.zip` (mac: Squirrel needs
  it), `.blockmap` and `latest*.yml` as artifacts. The build jobs never see an R2 secret.
- **New `publish` job:**
  - `needs: build`, `runs-on: ubuntu-latest`, `environment: release`, `permissions: contents: read`;
  - it downloads both artifacts and uploads with the preinstalled `aws` CLI
    (`--endpoint-url https://$CLOUDFLARE_ACCOUNT_ID.r2.cloudflarestorage.com`, `AWS_REGION=auto`).
  - **R2 trap:** newer aws CLI v2 sends checksum headers R2 has rejected. Set
    `AWS_REQUEST_CHECKSUM_CALCULATION=when_required` and `AWS_RESPONSE_CHECKSUM_VALIDATION=when_required`, and
    verify with a real upload to `test/`.
  - **Order:**
    1. versioned installers, zips and blockmaps;
    2. stable-name copies (`<channel>/Narator-mac-arm64.dmg`, `<channel>/Narator-win-x64.exe`) with
       `Cache-Control: no-cache`;
    3. `latest.yml` and `latest-mac.yml` **last**, also `no-cache`. The custom domain goes through the
       Cloudflare cache, and a cached yml means users never see an update.
  - **Refuse to go backwards:** read the current `<channel>/latest.yml` `version:` and fail unless the new
    version is higher (`npx semver` or a 3-line compare). A rollback is a new, higher patch, because
    electron-updater does not downgrade.
- **Docs:** add a new `docs/INFRA.md` section "Releasing the desktop app". It covers:
  - the version bump and changelog;
  - test channel, then install, then tag;
  - rollback = ship a higher patch;
  - **the `MIN_APP_VERSION` rule:** raise it only to a version already in `stable/latest.yml` AND
    `stable/latest-mac.yml`;
  - the `release` environment and the fact that the R2 token lets whoever holds it push code to every user.
- **Verify:**
  - dispatch `channel=test`;
  - `curl` each uploaded object;
  - check the `latest.yml` sha512 against the downloaded installer;
  - check `cf-cache-status` on the yml after a second upload shows no stale body.

### R5: in-app updater

- **Dependency:** `electron-updater` ^6. Confirm the installed build is CommonJS: the main bundle is CJS, the
  same trap as electron-unhandled.
- **Feature `main/features/updates/`:**
  - `updater.ts` and `router.ts`, stitched into `appRouter`;
  - initialised from `main.ts` only when `app.isPackaged`;
  - `autoUpdater.logger = log`.
- **Behaviour:**
  - check 10 s after the window loads, then every 6 h, with `.unref()` timers;
  - **Windows:** `autoDownload = true`. `update-downloaded` → status `ready`. `updates.install` calls
    `quitAndInstall()` but **refuses while a pipeline run is active** (ask `jobRunner` for active runs) and
    returns a message.
  - **macOS (unsigned):** `autoDownload = false`. `update-available` → status `manual` with the version.
    `updates.openDownload` opens a URL built from config (`${WEB_URL}/download`). **Never call `downloadUpdate`
    on mac** until R7 sets the flag (`UPDATES_MAC_AUTO` in `core/config.ts`, default off).
  - Router: `updates.status` (query), `updates.events` (subscription, `observable`), `updates.install`,
    `updates.openDownload`, all zod-typed. **No URL or path from the renderer.**
- **`update_required`:** in `models/store.ts`, change the message to point at `${WEB_URL}/download`, and ask
  the updater to check now, so the banner appears with a "required" flag.
- **Quit path trap:**
  - `autoInstallOnAppQuit` (default true on Windows) installs during quit;
  - our `before-quit` calls `preventDefault()` and later re-quits under a guard;
  - verify the update still installs, and that the pools and ffmpeg children (plan 01) are torn down first;
  - this is exactly the "two handlers / re-quit" class of bug from the auth build.
- **UI:**
  - `renderer/components/UpdateBanner.tsx`, mounted once in the app shell;
  - states: none, downloading (progress), ready ("Restart to update", a `secondary` pill), manual ("Version X
    is out. Download"), required (the same, but it cannot be dismissed);
  - follow the design language (ink and paper; `brand` only for "something is happening"). Loading is a skeleton.
- **Tests:**
  - `tools/checks/updates.check.ts`: the pure event-to-status mapping, and the install guard (active run →
    refused). Keep the state logic in an import-free file so it runs under plain node.
  - **Local end-to-end (Linux AppImage, test-only):**
    1. build 0.0.1 and 0.0.2 with `publish.url=http://127.0.0.1:8765/`;
    2. serve 0.0.2's `dist/` with `python3 -m http.server 8765`;
    3. run 0.0.1 and see the banner, restart, and have `app.getVersion()` report 0.0.2.
    - Use a throwaway userData (`--smoke`'s trick, or `XDG_CONFIG_HOME`), so the user's real `app.db` is never opened.
    - Report it with the log lines.
- **Not in scope:**
  - staged rollouts (`stagingPercentage`);
  - release notes in the UI;
  - telemetry for updates. That would need an allowlist change in `telemetryEvents.ts` and a new API event
    kind; do it later if wanted.

### R6: download page and invite link (parallel-safe; apps/web + one wrangler.toml var)

- **`apps/web/app/download/page.tsx`:**
  - two buttons, macOS (Apple Silicon) and Windows, linking to the `stable/` stable-name files;
  - the version is read server-side from `stable/latest.yml` (`fetch` with `next: { revalidate: 300 }` and a
    one-line `version:` regex; no YAML dependency). If the fetch fails the page still renders, without the
    version;
  - the unsigned-install steps, copied from `docs/BUILD.md`: the macOS `xattr -cr`, and SmartScreen "More info →
    Run anyway";
  - the minimum OS versions of the Electron shipped by plan 03 (verify: recent Electron majors dropped
    macOS 11);
  - `robots: { index: false }` while the beta is closed.
- **Account page:** a "Download the app" link for `beta` and `admin` roles.
- **API:**
  - `BETA_DOWNLOAD_URL = "https://narrator.dineshwar.me/download"` in `[env.production.vars]`;
  - check `apps/api/README.md` "Facts the other apps depend on" and update it if it describes this var.
  - The deploy happens when the user pushes (`deploy-api.yml`); the agent does not deploy.
- **Tests:** a Playwright test that `/download` renders both links with the expected hrefs, run with the yml
  fetch unreachable (the fallback path).

### R7: signing (later; blocked on the user buying certificates)

- **macOS:**
  - the user gets an Apple Developer ID ($99/yr) and an App Store Connect API key;
  - secrets: `CSC_LINK` (base64 .p12), `CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`,
    in the `release` environment. The mac build job then needs that environment too;
  - config: drop `mac.identity: null` and set `hardenedRuntime: true`, `notarize: true`, and entitlements;
  - resolve the minimal entitlement set against a real notarization. V8 needs `com.apple.security.cs.allow-jit`.
    Check whether onnxruntime or sharp need `allow-unsigned-executable-memory` or `disable-library-validation`;
  - verify with `codesign --verify --deep --strict --verbose=2` and `spctl -a -vv -t install`;
  - then set `UPDATES_MAC_AUTO=true`. `enableEmbeddedAsarIntegrityValidation` only starts protecting anything
    once the app is signed.
- **Windows:**
  - Azure Trusted Signing (`win.azureSignOptions`, supported by electron-builder 26) or an OV certificate
    through a cloud HSM;
  - **check the user's eligibility for Trusted Signing first.** Individual-developer availability is
    region-limited;
  - once signed, set `win.publisherName`, so `NsisUpdater` refuses an update that isn't signed by us. That is a
    real security gain over R5.
- **Docs:** remove the unsigned steps from `/download` and `docs/BUILD.md`.

### R8: first release (user checklist)

1. Blockers done: plans 01, 03, 04 (new detectors published), and 07.B1. Also the API telemetry chunking (O-4,
   not in these plans), or beta telemetry stalls after the first run.
2. Bump the version and write the changelog. Commit.
3. Dispatch `build.yml` with `channel=test`. Install from `narrator-dl.dineshwar.me/test/` on a real Mac and a
   real Windows machine.
4. On each machine, check:
   - sign-in;
   - the model download dialog;
   - one chunk run;
   - a Windows update from the previous test build.
5. Push the tag `v<version>`. That builds, smoke-tests and publishes to `stable`.
6. Deploy `BETA_DOWNLOAD_URL` (R6), then send invites.

## Traps (from this repo's history)

- **A green `pnpm build` is not a working app** (nextron's unresolved-dependency flag). Every stage that
  touches deps or packaging runs `smoke`.
- **The yml files are cached by Cloudflare** unless `no-cache` is set at upload.
- **Local vs CI:** the executable name differs per OS, and `xvfb-run` exists on CI runners but not on this
  machine.
- **Tools run from another directory than you assume.** electron-builder resolves `electron-builder.yml`
  relative to its cwd (`apps/desktop`). Run the CI steps with `working-directory: apps/desktop`.
- **The R2 releases token is a code-push credential.** It lives only in the `release` environment, which only
  `v*` tags can use. Never put it in the build jobs.

## Docs to update

- `docs/BUILD.md`: rewrite; "What this build does not do" is obsolete after R4 and R5.
- `docs/desktop/build-and-packaging.md`: smoke, publish config, channels.
- `docs/INFRA.md`: "Releasing the desktop app", and the `narrator-dl` host in "What's live".
- `CLAUDE.md`:
  - `features/updates/` in the layout;
  - `narrator-dl` in the monorepo table;
  - the smoke command under Commands.
