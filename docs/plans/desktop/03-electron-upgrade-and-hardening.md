# Plan 03: Electron upgrade and renderer hardening

Fixes these audit findings:
- O-3: Electron 35 is end-of-life, with 28 high advisories;
- O-20: the remaining dependency advisories;
- O-22: Node drift between workflows;
- S-2: no CSP, `sandbox: false`, and `files.import` takes any path;
- S-4: the model URL check is a prefix match.

This plan must land **before** the first release (plan 02 R8) and **after** plan 02 R1. The packaged smoke test
is what proves an Electron major works on macOS and Windows.

## Status (2026-09-30)

| Stage | State |
|---|---|
| E1 | **Done**: findings at the end of this file |
| E2 | **Done**, and wider than planned (the user asked for nextron 10 and for deprecated APIs to go now, not later). Changes: Electron **44.5.1** (latest stable; 45 is alpha); nextron **10.3.0** (`main/background.ts` → `main/main.ts`, `startupDelay: 10000`, no `baseUrl`); `@babel/runtime-corejs3`, `@electron/rebuild` and the `electron-rebuild` postinstall removed (N-API prebuilds); Node 24 in every workflow plus `.nvmrc`; `will-navigate` reads `event.url`; dev passes `--ozone-platform=x11` |
| E3 | Open |
| E4 | Open. electron-serve is **already replaced** by `main/core/serve.ts` (`protocol.handle`), so a CSP can go in a response header as well as a `<meta>` |
| E5 | Open |
| E6 | **Done**: `sandbox: true`. Verified packaged and in dev: the renderer has no Node, and a raw electron-trpc query returns data |

Verified for E2 and E6:
- typecheck, check (35 scripts) and lint are green;
- a packaged Linux build boots from a throwaway userData: migrations apply, and `app://` serves pages, CSS and fonts;
- a missing asset gets 404, a missing page gets `404.html`, and a `..%2f` traversal gets 403;
- the built YOLO worker runs real inference through piscina in an Electron 44 main process;
- `pnpm dev` starts and IPC answers.

**Not verified: macOS and Windows.** That needs `build.yml` dispatched (and plan 02 R1's smoke, which doesn't exist yet).
**Measured:**
- the production main bundle went from 996 KB to 850 KB;
- each worker went from 66–83 KB to 5–7 KB (babel's core-js polyfills are gone);
- `app/` went from 8.3 MB to 6.4 MB;
- `pnpm install` no longer compiles anything;
- build time is unchanged (35.5 s → 38.8 s, `--no-pack`).

`safeStorage`'s sync API is deliberately kept: it is not deprecated in 44. Moving it to async ripples into
`LLMService`'s sync constructor, so it belongs with the Electron 45 bump.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/package.json` | `electron ^35.7.5`, `nextron ^9.5.0`, `electron-serve ^1.3.0`, `electron-store ^8.2.0`, `electron-trpc 0.7.1`, `electron-unhandled ^4` |
| `package.json` (root) | `pnpm.overrides` (`sharp ^0.35.3`), `onlyBuiltDependencies` |
| `apps/desktop/main/background.ts` | `serve({ directory: 'app' })`, the `webRequest` referer patch, window creation |
| `apps/desktop/main/core/window.ts` | `webPreferences` (`sandbox: false`), window-open and navigation guards |
| `apps/desktop/main/preload.ts` | `contextBridge` `native` API, `webUtils.getPathForFile`, electron-trpc's bridge |
| `apps/desktop/renderer/pages/_document.tsx` | The inline theme boot script (`dangerouslySetInnerHTML`), the only inline script |
| `apps/desktop/main/features/library/routers/files.ts` | `files.import` takes `z.string()` and imports any path |
| `apps/desktop/main/features/models/store.ts` | `entry.url.startsWith(API_URL)` decides whether the bearer token is attached |
| `.github/workflows/*.yml` | Node 22 in build.yml, Node 24 in ci.yml and deploy-api.yml |

## Verified facts (2026-09-30)

- **Supported Electron majors today: 42, 43, 44** (`npm view electron dist-tags`; 44.5.1 is latest, and 35.7.5 is
  the last 35).
- **nextron 10.3.0 exists and drops babel.** Its dependencies are `ts-loader`, `typescript6` and webpack 5.109;
  9.5 used `@babel/*` 7.26.
  - The `@babel/runtime-corejs3` v7 pin in CLAUDE.md exists only for nextron 9's babel output, so on nextron 10
    it may become removable.
  - Verify this, don't assume it.
  - nextron 10 still requires `output: 'export'` and `distDir: '../app'` for Next ≥ 14, which is our setup.
- **electron-serve 1.3.0 calls `session.protocol.registerFileProtocol`.** That API has been deprecated since
  Electron 25 in favour of `protocol.handle`. **electron-serve 2.x and 3.x are ESM-only** (`type: module`), the
  same trap as electron-unhandled v5.
- **electron-store 8.2.0** pulls `conf`, and so the `fast-uri` advisory. v9+ is ESM-only, so use an
  override, not an upgrade.
- `electron-trpc` 0.7.1 declares `electron >19` and `@trpc/* >10`, so the Electron bump doesn't force the tRPC v10 pin.
- The renderer's only `dangerouslySetInnerHTML` is the theme boot script in `_document.tsx`. No renderer data
  path renders HTML, so S-2 is defence in depth, not a live XSS.
- Media images are loaded straight from third-party CDNs (`webtoon-phinf.pstatic.net` via the referer patch,
  MangaDex and Asura covers) and from the `127.0.0.1` media server.

## Stages

| Stage | Scope | Done means |
|---|---|---|
| E1 | Research only: the upgrade map, written into this file | a "Findings" section below with every item resolved; no code changed. **May run in parallel with plan 01** (read-only) |
| E2 | Electron → latest 44.x (and nextron 10 only if E1 says so); native rebuilds; Node pin | typecheck, check and lint green; `pnpm smoke` green on Linux; build.yml dispatched and green (smoke included) on mac and win; one local chunk run and one video render work |
| E3 | Dependency advisories | the `pnpm audit --prod` high count before and after is reported; nothing high remains that has a fix in reach; smoke green |
| E4 | CSP (plus a replacement for electron-serve, only if E1 found it broken) | smoke green with **zero** CSP violations in dev and packaged; `csp.check.ts` pins the packaged policy |
| E5 | Path grants for every raw-path input; S-4 origin check | the new checks (fail-before) pass; the audit's exploit, re-run over CDP in dev, is refused |
| E6 | `sandbox: true` | smoke green, and every `window.native` and tRPC path still works; **or** a stop-and-report, if it needs more than bundling the preload's imports |

### E1: upgrade map (read-only)

Resolve each item against the real packages: install the candidates in a scratch dir outside the repo, and use
context7 for the Electron docs. Write the results into a "Findings" section at the end of this file.

1. The Electron breaking changes from 36 through 44, **filtered to the APIs this app uses**. To get that list,
   grep `main/` for `from 'electron'` and the members used: `app`, `BrowserWindow`, `session.webRequest`,
   `protocol` (via electron-serve), `safeStorage`, `webUtils`, `dialog`, `shell`, `screen`, `contextBridge`,
   `ipcMain`/`ipcRenderer` (via electron-trpc), `crashReporter` (plan 05), and every `webContents` event we listen to.
2. Is `protocol.registerFileProtocol` still present and working in 44? If it's gone or broken, E4 replaces
   electron-serve with about 20 lines of `protocol.handle` + `net.fetch(pathToFileURL(...))`. Not with the
   ESM-only v2/v3.
3. Does nextron 9.5 build and run Electron 44? It only spawns Electron and runs webpack, so try that first.
   Only if it fails, what does nextron 10 change? Cover config, the webpack hook in `nextron.config.js`, the
   `tsconfig-paths` plugin, and the `@babel/runtime-corejs3` need.
4. Native modules on Electron 44's ABI:
   - does `better-sqlite3` ^13 compile under `electron-rebuild`? New V8 majors have broken it before; check
     its issues and release notes;
   - `sharp` and `onnxruntime-node` are N-API. Confirm they need no rebuild;
   - does `@electron/rebuild` ^4 support 44?
5. The Node version embedded in Electron 44 (`process.versions.node`). It decides the Node pin for CI (O-22).
6. The minimum macOS and Windows versions for 44, for the plan 02 `/download` page.
7. Whether electron-trpc 0.7.1's preload works in a **sandboxed** preload (for E6). Check what it `require`s at
   runtime, and whether nextron bundles or externalises preload dependencies (read nextron's webpack config).

### E2: Electron upgrade

- **Scope:**
  - `electron` → `^44`;
  - nextron 10 only if E1 item 3 requires it;
  - `@electron/rebuild` if needed;
  - fix every E1 breaking-change hit;
  - pin Node everywhere to E1 item 5's major: `actions/setup-node` in all three workflows, plus `.nvmrc` at the root;
  - update the CLAUDE.md stack table and pins (Electron version, and the `@babel/runtime-corejs3` note if E1
    showed nextron 10 no longer needs it; remove the pin only then).
- **The user's dev app must be stopped** (dependency install plus a native rebuild). The agent checks with
  `pgrep` and stops if it's running.
- **After install:**
  - `pnpm exec electron-rebuild -f -o better-sqlite3,sharp` output clean;
  - `pnpm -C apps/desktop typecheck && check && lint`;
  - `pnpm -C apps/desktop smoke`;
  - **one local chunk run and one video render** on an existing chapter. Both are local models and ffmpeg, no
    paid call. This covers the onnxruntime workers and sharp inside a real run, which the smoke only loads.
- **CI:** the user (or the agent, if allowed) dispatches `build.yml`. It must pass the smoke on macOS and
  Windows. Report the run URL.
- **Not in scope:** Next or React upgrades, tRPC v11, electron-store v9+.

### E3: dependency advisories

- **Scope:**
  - refresh the lockfile for `sharp` ≥ 0.35.4 (within the root override; raise the override floor to `^0.35.4`);
  - `pnpm update cheerio` for `undici`;
  - a root `pnpm.overrides` entry for `fast-uri` ≥ 3.1.7;
  - add root `"packageManager": "pnpm@<the installed 10.x>"`.
  - Accept `adm-zip` (install-time only, via onnxruntime-node's postinstall) and record why in the report.
- **Report:**
  - `pnpm audit --prod` totals before and after, per app;
  - every remaining high advisory, with its path and why it stays.
- **Verify:**
  - smoke green;
  - `pnpm -C apps/web typecheck` and `pnpm -C apps/api test` still pass. Root overrides reach every app: web
    uses sharp through Next.

### E4: Content Security Policy

- **The lazy path first:** a `<meta http-equiv="Content-Security-Policy">` in `_document.tsx`. It works in dev
  and packaged with no protocol change.
- **Move the theme boot script** into a static file (`renderer/public/theme-boot.js`, loaded with a plain
  `<script src>`, still first in `<head>`). Then `script-src 'self'` needs no hash. Its paint-before-hydration
  behaviour must not change: check a dark OS theme shows no light flash.
- **Packaged policy:**
  ```
  default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline';
  img-src 'self' data: blob: http://127.0.0.1:* https:; media-src 'self' blob: http://127.0.0.1:*;
  connect-src 'self' http://127.0.0.1:*; font-src 'self' data:; worker-src 'self' blob:;
  object-src 'none'; base-uri 'none'; form-action 'none'
  ```
  - `img-src https:` because covers come from several CDNs. Images can't run code; the real fix for S-2 is E5.
  - `connect-src` has no `https:`. The renderer never calls a remote API (main does), so a script can't `fetch`
    data out.
  - Resolve against the code: does the editor's canvas compositor draw `127.0.0.1` media (it needs no CORS taint)?
    Does anything use `blob:` workers?
- **Dev policy:** the same plus `'unsafe-eval'` and `ws://localhost:*` for Next HMR, branching on
  `process.env.NODE_ENV` at build time. Dev has a CSP too, so violations show while developing.
- **If E1 found electron-serve broken:**
  - replace it with `main/core/protocol.ts` (`protocol.handle('app', …)` serving `app/` with path-traversal
    protection: resolve, then check the path is still under the root);
  - register it as privileged, as electron-serve does today;
  - the CSP may then also go in a response header.
- **Test:**
  - `tools/checks/csp.check.ts` imports the policy string from an import-free module (`renderer/lib/csp.ts`,
    value-imported by `_document`);
  - it asserts the packaged policy has no `unsafe-eval` and no `https:` in `connect-src`/`script-src`.
- **Verify:**
  - smoke green with zero console CSP violations. This needs the plan 02 R1 smoke to fail on CSP violations;
  - then click through every page in dev over CDP and collect violations: home, browse, library, a series' tabs,
    a chapter editor, activity, usage, settings, assets. See the memory note on CDP (pick the target by url,
    `unset ELECTRON_RUN_AS_NODE`). **Zero** violations.

### E5: path grants and model origin

- **Path grants:**
  - `main/shared/storage/pathGrants.ts`: `grantPath(p)` and `assertGranted(p)`. `shared/` because three
    features' routers take raw paths;
  - main grants every path returned by a dialog (`files.pick`, `files.pickPath`, and any other `showOpenDialog`);
  - a dropped file is granted by the preload: `getPathForFile(file)` returns the path AND tells main with
    `ipcRenderer.sendSync('grant-path', path)`. `sendSync`, so the grant is there before the renderer's next
    tRPC call. A page script can't forge a `File` with a disk path (`webUtils` returns `''` for constructed
    files), and it can't reach `ipcRenderer` (context isolation);
  - **every procedure that takes a filesystem path** calls `assertGranted`. Grep all routers for path-shaped
    `z.string()` inputs. At the time of writing that includes `files.import`, `characters.create`
    `referenceImagePath` and `chapters.register` `rawImagePath`. List them all in the report;
  - main-internal callers of `storage.importFile` (scrapers and renders writing tmp files) are **not** gated.
    The gate sits at the tRPC boundary, not in `importFile`;
  - grants live for the process lifetime.
- **S-4:** in `models/store.ts`, change `isOurs` to `new URL(entry.url).origin === new URL(API_URL).origin`. In
  a packaged build, refuse a non-`https:` foreign URL, and never send `Authorization` to another origin.
- **Tests:**
  - `tools/checks/pathGrants.check.ts`: grant, deny, a normalised path (`a/../b`), and a symlink or `..`
    escape attempt;
  - the origin helper, extracted pure and tested, in `models.check.ts`. It must fail against the old
    `startsWith` with `https://narrator-api.dineshwar.me.evil.example/x`.
- **Verify:** in dev over CDP, `window.trpc.files.import.mutate('/etc/hostname')` is refused. A real
  drag-and-drop and a real dialog pick still import. Ask the user to do the drag-and-drop by hand if CDP can't
  synthesise it.

### E6: sandboxed renderer

- **Scope:**
  - `sandbox: true` in `core/window.ts`;
  - a sandboxed preload can only `require` Electron's renderer subset, so electron-trpc's preload half must be
    **bundled into `preload.js`**, not left as a runtime external. Adjust `nextron.config.js` for the preload
    entry only.
- **Stop and report** if it needs more than that: electron-trpc internals needing Node, or `webUtils`
  unavailable. The CSP and path grants already close the audit's exploit, so E6 is optional hardening.
- **Verify:** smoke green; a drag-and-drop import, a dialog pick, a subscription (pipeline events) and a query
  all work in the packaged build.

## Traps

- **A dependency or native-module change kills the user's dev app** and can leave a half-built binary. Stop dev
  first.
- **sindresorhus and ESM-only packages** (electron-serve 2+, electron-store 9+, electron-unhandled 5+) can't be
  `require`d from the CJS main bundle. Use an override or a few lines of code instead.
- **`@langchain/*` resolves at runtime** (webpack externals). An Electron bump doesn't touch it, but `pnpm
  update` in E3 must not move `@langchain/core` (see CLAUDE.md Gotchas).
- **Fuses stay as they are.** They are Electron-version-agnostic, but check that `onlyLoadAppFromAsar` still
  holds with a custom protocol if E4 replaces electron-serve.

## Docs to update

- `CLAUDE.md`: stack table, pins, Gotchas (electron-serve, CSP).
- `docs/desktop/build-and-packaging.md`: native modules, pins, the preload bundling.
- `docs/desktop/ipc.md`: the path grant rule for any new path-taking procedure.
- `docs/audit/security.md`: mark S-2 and S-4 fixed, with the commit.

## Findings (E1 fills this in)

Run 2026-09-30 by E1. Nothing in the repo was changed except this section. Scratch work (packed packages, an
Electron 44.5.1 binary, the test apps) is outside the repo in the session scratchpad `.../scratchpad/e1/`.
Verdict key: OK, change needed, blocker. **No blockers.** Electron 44.5.1 boots, the sandboxed preload works, and every
native module loads on it.

Sources, abbreviated below:
- **BC** = https://github.com/electron/electron/blob/main/docs/breaking-changes.md (read from raw `main`, so it also has
  the 45 and 46 sections);
- **d.ts** = `electron.d.ts` in the `electron@44.5.1` npm tarball;
- **headers** = https://electronjs.org/headers/index.json.

#### 1. Breaking changes 36 to 44, filtered to what this app uses: OK, 4 small changes plus 2 forward risks

I grepped `from 'electron'` in `main/` and `renderer/`. Files with imports: `core/window.ts`, `core/config.ts`, `preload.ts`,
`background.ts`, `shared/settings/secrets.ts`, `shared/storage/paths.ts`, `ml/onnx.ts`, `library/routers/files.ts`,
`account/router.ts`, `video/subtitles.ts`, `trpc/system.ts`, `account/session.ts`, `shared/db/index.ts`, `models/store.ts`,
`models/router.ts`. There is no direct `ipcMain`/`ipcRenderer`, `crashReporter`, `clipboard`, `Menu`, `Tray`,
`session.setPreloads` or `app.commandLine` use. The renderer has no electron import.

Hits that matter:
- **`main/background.ts:30` `serve({directory:'app'})`**: electron-serve 1.3.0 calls `session.protocol.registerFileProtocol`.
  That is deprecated since 25 but still present in 44 (see item 2). OK.
- **`main/core/window.ts:104` `will-navigate` handler `(event, url)`**: the positional `url` is marked `@deprecated`
  in the 44 d.ts (line ~17795); the current form is `event.url`. Still works. Change needed (optional, one line):
  use `event.url`. Source: d.ts `WebContentsWillNavigateEventParams`.
- **`main/shared/settings/secrets.ts:21,22,27,32` `safeStorage.isEncryptionAvailable/encryptString/decryptString`
  (`getSelectedStorageBackend` too)**: fine in 44. **Deprecated in 45 and removed in 46**, replaced by
  `isAsyncEncryptionAvailable/encryptStringAsync/decryptStringAsync`, same key store, so existing ciphertext still
  decrypts (BC 45 and 46 sections). Not needed for E2. It **is a forward risk**: it makes 45 a rewrite of `secrets.ts`
  and its callers, which are sync today, so **stay on 44 for this plan** and add a follow-up before 45.
- **`main/features/library/routers/files.ts:18,33,57`, `main/features/video/subtitles.ts:30` `dialog.showOpenDialog`
  and `showSaveDialog`**: Electron 43 sets the default `defaultPath` to Downloads when none is passed, and the OS no
  longer remembers the last-used folder (BC "Dialog methods default to Downloads directory"). Behaviour only, no
  code break. Optional: track the last folder and pass it as `defaultPath`. We don't use `showHiddenFiles` (removed on
  Linux in 43).
- **Linux, `pnpm dev` on this machine (Wayland GNOME)**: since Electron 38 the default `--ozone-platform` is
  `auto`, which means native Wayland when `XDG_SESSION_TYPE=wayland` (BC 38, "ELECTRON_OZONE_PLATFORM_HINT removed").
  **Measured: Electron 44.5.1 segfaults (exit 139) as soon as any `BrowserWindow` is created under native Wayland here
  (Ubuntu GNOME, `DISPLAY=:0`, `WAYLAND_DISPLAY=wayland-0`).** A trivial app with no window runs.
  `--ozone-platform=x11` works, and 35.7.5 works with no flag. `--disable-gpu` and `--gtk-version=3` don't help.
  **change needed for E2 on Linux dev:** pass `--electron-options="--ozone-platform=x11"` (nextron's option) in the dev
  script, or `app.commandLine.appendSwitch('ozone-platform','x11')` before ready. This is a machine-specific dev risk,
  not a macOS/Windows one. Note it in `docs/desktop/build-and-packaging.md`.
- **The `electron` npm package no longer downloads its binary in `postinstall` (42, BC "electron no longer downloads
  itself")**: the binary is fetched the first time `electron` runs (or via `npx install-electron --no`).
  `ELECTRON_SKIP_BINARY_DOWNLOAD` is gone. Consequences for E2: `pnpm install` leaves no `dist/`; `pnpm dev`, `pnpm smoke`
  and the CI smoke download on first launch; `onlyBuiltDependencies` no longer needs `electron` for that reason.
  I reproduced this: `npm i electron@44.5.1 --ignore-scripts` then `install-electron` gave a working binary.
- electron-log 5.4.4 `initialize()` (`main/core/logger.ts:10`) uses `session.registerPreloadScript` when it exists and
  `setPreloads` only as a fallback (`electron-log/src/main/ElectronExternalApi.js:167-174`). OK against the 35
  deprecation of `setPreloads`.

Unaffected surface (checked against BC 36 to 44): `app` (`isPackaged`, `getPath`, `setPath`, `getVersion`, `whenReady`,
`window-all-closed`, `before-quit`), `BrowserWindow` (ctor, `getPosition/getSize/isMinimized/isMaximized`, `close`,
`getAllWindows`), `screen.getPrimaryDisplay/getAllDisplays`, `setWindowOpenHandler`,
`session.defaultSession.webRequest.onBeforeSendHeaders` (the 35 `urls` filter change is already in force on our current
35; the `*://webtoon-phinf.pstatic.net/*` pattern is valid), `shell.openExternal/openPath/showItemInFolder`,
`webUtils.getPathForFile` (already migrated off `File.path`, removed in 32), `contextBridge`, `protocol.registerSchemesAsPrivileged`.
electron-trpc 0.7.1 uses `webContents` `did-start-navigation` with the details-object form and `destroyed`, and reads
`event.senderFrame` synchronously in the IPC handler, which is the safe pattern from BC 33. Nothing else is removed or
changed that we touch. The 44-only items (macOS 12 dropped, `clipboard` removed from the renderer, 32-bit dropped, ANGLE
static, Unity `app.isUnityRunning`, login-item attributes, `select-client-certificate`, `net.request` frame
destinations) are not used: grep found no `clipboard` in `main/` or `renderer/`.

#### 2. `protocol.registerFileProtocol` in 44: OK (present, deprecated), electron-serve 1.3.0 does not have to be replaced

- The 44.5.1 d.ts still declares `registerFileProtocol(...)` marked `@deprecated` (line 11726), and the docs page
  `docs/api/protocol.md` at tag v44.5.1 lists it as _Deprecated_ (not removed). The native binding still registers it
  (`shell/browser/api/electron_api_protocol.cc` at v44.5.1, `SetMethod("registerFileProtocol"...)`). The 45 and 46
  sections of BC (main branch) list no removal of it.
- **Measured on 44.5.1:** I ran the repo's own `apps/desktop/node_modules/electron-serve/index.js` in a scratch app
  with `sandbox:true`. `serve({directory:'site'})`, then `loadURL('app://./home')` and `app://-/`, both loaded
  and executed page JS. `registerFileProtocol` returned `true` in a second test.
- It is deprecated, so a later major may remove it. Verdict for E4: **keep electron-serve for now.** The CSP goes in
  a `<meta>` tag (the plan's lazy path). Replace it with `protocol.handle` only if a response-header CSP is wanted or a
  future Electron drops the API. Do not move to electron-serve 2 or 3: the latest is 3.0.1 and it is ESM-only (`type: module`).

#### 3. nextron: 9 drives Electron 44 as is; 10.3.0 works but is a real migration. Recommendation: stay on nextron 9 for E2.

**Nextron 9.6.0 (installed; `package.json` says ^9.5.0)**, read in `apps/desktop/node_modules/nextron/bin/*.js`:
- It has no `electron` peer dependency and no version check anywhere. Dev runs `execa("electron", [".", port,
  "--remote-debugging-port=5858", "--inspect=9292"])`, and build runs `next build`, then webpack, then `electron-builder`. OK.
- Preload: `bin/webpack.config.js` builds `background` and `preload` as entries of ONE webpack config (`target:
  "electron-main"`). `externals` is `Object.keys(package.json#dependencies)`. Webpack string externals match the
  exact request only, so `electron-trpc/main` is **not** external and is bundled into the preload. Confirmed in the
  built `apps/desktop/app/preload.js` (56 KB): its only `require` is `require("electron")`.
- Babel: it compiles main with `babel-loader` and its own `babel.js` (`preset-env`, `plugin-transform-runtime` with
  `corejs: 3`). The built `app/background.js` inlines 952 references to `@babel/runtime-corejs3/core-js-stable/...`.
  That is the source of the "keep `@babel/runtime-corejs3` on v7" pin.
- The `webpack(config)` hook in `nextron.config.js` (adds the three worker entries) is called on the merged config, so
  the preload entry is reachable from it in 9. E6 could edit it there.

**Nextron 10.3.0** (`npm pack nextron@10.3.0`, read `bin/nextron.cjs` and `bin/webpack.config.cjs`; changelog
https://github.com/saltyshiomix/nextron/blob/main/CHANGELOG.md; README migration guide):
- **Main entry renamed**: `main/background.ts` becomes `main/main.ts`, `package.json#main` becomes `app/main.js`.
  README: "Rename `main/background.ts` to `main/main.ts`. Rename `package.json#main` field to `app/main.js`". Every
  reference to `background.ts`/`background.js` (CLAUDE.md, docs, checks, electron-builder) must follow.
- **Config hook**: same `nextron.config.js` shape `webpack(config, mode)`, but it now only receives the **main**
  config. The preload is a second config (`target: "electron-preload"`, entry `main/preload.ts`) that the hook never sees.
  Our worker-entry hook keeps working (entries under `main/` with `[name].js` output). E6's "adjust the config for
  the preload only" would no longer be possible through the hook. It is also not needed: the preload already bundles
  `electron-trpc/main`, and the externals rule is the same (dependencies only, exact match).
- **Babel is gone**: `ts-loader` (`transpileOnly: true`, `compiler: 'typescript6'`) replaces `babel-loader`. The rule
  is `include: <main dir>` only. Nothing references `@babel/runtime-corejs3` any more (repo source has no direct
  import: grep of `main/`, `renderer/`, `tools/` finds only Next's generated `.next` chunks). **So on nextron 10 the
  v7 pin and the `@babel/runtime-corejs3` dependency can be removed; on nextron 9 they must stay.**
- **tsconfig-paths plugin**: unchanged (`tsconfig-paths-webpack-plugin` 4.2.0), so the `~/*` alias still resolves from
  `tsconfig.json`. `tsconfig-paths@4.2.0` handles a missing `baseUrl` (`config-loader.js` lines 42-44).
- **typescript6 implication**: `ts-loader` reads our `tsconfig.json` with TS 6.0.3. I ran `tsc6 -p apps/desktop/tsconfig.json --noEmit
  --incremental false` with `@typescript/typescript6@6.0.3` from the scratch dir. Its only config-level error is `TS5101: Option
  'baseUrl' is deprecated` (line 14 of `tsconfig.json`). The fix is to drop `baseUrl` (the `paths` are already
  `./`-relative). `ignoreDeprecations: "6.0"` is not usable because our TS 5.9 rejects the value. Whether `transpileOnly`
  suppresses that error was not tested. The main-process typecheck stays on our own TS 5.9 (`pnpm typecheck`), so
  main is no longer checked by the same compiler that emits it. Transpile is now plain TS emit with `target: ESNext`, so
  class fields, top-level syntax and so on go to Node 24 unlowered.
- **Dev startup trap**: nextron 10 defaults `startupDelay` to `0` (`i=r.startupDelay||e.startupDelay||0`, then
  `waitForPort(..., {retries: i/500})`), where 9 defaulted to 10000 ms. Set `startupDelay: 10000` in `nextron.config.js` or `pnpm dev`
  may abort with "Failed to start renderer process".
- **Node floor**: its dependencies `commander@15` and `chalk@6` are ESM-only with `engines.node >=22.12`, loaded through
  `require(esm)`. Node 22.12+ or 24 is required for `pnpm dev`/`build`. CI's Node 22 (build.yml) is fine only if it
  resolves to 22.12 or newer.
- **Next 14 static export**: supported in practice. `bin/nextron.cjs` only checks `next.config.*` has `output: 'export'`
  and, in production, `distDir === '../app'` (both true for us), and it no longer runs `next export` (correct for
  Next 14). It has no Next-version check. The README's version table pairs nextron 10 with Next 16 and nextron 9 with
  Next 14 to 16, so 10 with Next 14 is undocumented. Not tested end to end.
- Other: it removes `renderer/<distDir>` before building; new dev commander options match the old ones.

Verdict: **nextron 9 builds and runs Electron 44 with zero changes; nextron 10 is optional, costs a rename plus
config work, and gains only a smaller/cleaner main build and the removable babel pin.** E2 should stay on 9. If wanted,
nextron 10 is its own later stage. Not tested: a full `nextron build` and `pnpm dev` of the app on Electron 44
(forbidden here: they would touch the repo's `app/` and `.next`). The Electron-side checks above were run against the
repo's own built `app/preload.js` and its `electron-serve`.

#### 4. Native modules on Electron 44 (ABI 149, Node-API 10): OK, and the rebuild step looks unnecessary

- headers index: Electron 44.5.1 = Node 24.21.0, `modules` (NODE_MODULE_VERSION) 149, V8 15.2. 35.7.5 = ABI 133.
  `process.versions.napi` on 44.5.1 = `10` (measured).
- **better-sqlite3 13.0.1 is N-API, not V8/ABI-bound**: `binding.gyp` sets `NAPI_VERSION=10` and `node-addon-api`
  is its only dependency, so a new V8 major cannot break it. The package also **ships prebuilt binaries**
  (`prebuilds/{linux,darwin,win32}-{x64,arm64}.node`, plus musl) and `lib/binding.js` loads
  `prebuilds/<platform>-<arch>.node` **first** and only falls back to `build/Release`. The local `build/` folder has
  no `.node` file at all, so the postinstall `electron-rebuild` output is not even used today. Measured: running
  Electron 44.5.1 as plain node (`ELECTRON_RUN_AS_NODE=1`), `require('better-sqlite3')` from the repo opened `:memory:`
  and ran `select sqlite_version()` (3.53.3). `engines.node >=22` is met (24.21).
- **sharp 0.35.3** (`sharp@0.35.3/.../package.json` uses `@emnapi/runtime`, engines node >=20.9; the binaries
  are in `@img/sharp-*` packages): N-API with prebuilt binaries, no compile. Loaded and reported `0.35.3` on 44.5.1. It
  prints the standing `SharpElectronLinux` warning, which is unconditional for Electron on Linux
  (`sharp/dist/sharp.mjs:92-96`) and appears on 35 too.
- **onnxruntime-node 1.27.0**: `package.json#binary.napi_versions`, prebuilt `bin/napi-v6/<os>/<arch>/onnxruntime_binding.node`,
  postinstall is only a download script (`script/install`). Loaded on 44.5.1 (`InferenceSession` present). N-API v6 <= 10.
- **@electron/rebuild 4.2.0** is the latest release (`npm view`), engines node >=22.12, node-abi ^4.2.0. The repo's
  lockfile has node-abi 4.33.0, whose registry includes `abi 149` for Electron `44.0.0-alpha.1`, and
  `node-api-version@0.2.1` maps Electron 44.5.1 to Node-API 10. So it supports 44. It is ESM (`lib/*.js` uses `import`)
  and needs Node >=22.12 at install time. OK.
- Verdict: nothing needs recompiling for 44. **E2 can try dropping `postinstall: electron-rebuild -f -o better-sqlite3,sharp`**
  (and the `npmRebuild: false` comment in `electron-builder.yml` that leans on it), then prove it with the packaged smoke
  on all three OSes. If the smoke fails, keep the script: it is harmless. This also removes the C++20 toolchain need
  (BC 33 "native modules now require C++20") from every install. Not tested: a real macOS/Windows load. The prebuild
  list covers `darwin-{x64,arm64}` and `win32-{x64,arm64}`.

#### 5. Node embedded in Electron 44: 24.21.0 (44.5.1), Node 24 line. Pin CI and `.nvmrc` to major 24.

headers index: 44.0.0 = 24.18.1, 44.5.1 = 24.21.0 (43.7.7 = 24.21.0; 42.11.10 = 24.19.0; 35.7.5 = 22.16.0). Measured
`process.versions.node` = `24.21.0` on 44.5.1. So `actions/setup-node` in all three workflows and `.nvmrc` can be `24`
(ci.yml and deploy-api.yml already use 24; only `build.yml:42` uses 22). Node 22.12+ is the floor of the tooling
(`@electron/rebuild` 4.2, nextron 10).

#### 6. Minimum OS for Electron 44

- **macOS 13 (Ventura) or later.** BC 44: "Removed: macOS 12 support ... macOS 13 (Ventura) or later will be required to run
  Electron v44.0.0 and higher."
- **Windows 10 or later** (x64/arm64). BC "Removed: Windows 7 / 8 / 8.1 support" (23.0): "Windows 10 or later will be required
  to run Electron v23.0.0 and higher". No later Windows removal is listed through 46.
- Also 44: **no 32-bit builds** (Windows ia32, Linux armv7l), and Unity is unsupported (BC 44). Linux needs a recent glibc.
  I did not measure the exact glibc floor.
- For the plan 02 `/download` page: "macOS 13+, Windows 10+ (64-bit)".

#### 7. electron-trpc 0.7.1 in a sandboxed preload: OK, works with no bundling change

- `electron-trpc/main` (`dist/main.cjs`, single file) has one runtime `require`: `require("electron")`. Its
  `exposeElectronTRPC()` only uses `ipcRenderer.send/on` and `contextBridge.exposeInMainWorld("electronTRPC", {sendMessage, onMessage})`.
  `ipcMain` appears only inside `createIPCHandler`, which the preload never calls. Its bundled `debug` helper
  touches `process.env`, `window`, `localStorage` only behind `typeof` guards. It needs no `fs`, `path`, `Buffer`, `events`
  or `url`.
- The repo's own build (`apps/desktop/app/preload.js`) already bundles all of that; the only `require` in it is `require("electron")`.
- **Measured on 44.5.1 with `webPreferences: {sandbox: true, contextIsolation: true, nodeIntegration: false}`
  and `preload:` set to a copy of that built `app/preload.js`, both with and without `--no-sandbox`**: the page saw
  `window.electronTRPC = {sendMessage, onMessage}` and `window.native = {getPathForFile}`. Electron's sandbox doc
  (https://www.electronjs.org/docs/latest/tutorial/sandbox, and `docs/api/web-utils.md`) lists `webUtils` among the modules
  available to a sandboxed preload.
- **Forward check for 45**: BC 45 removes the `events`, `timers`, `url` shims and the `Buffer`, `setImmediate` globals
  from sandboxed preloads; `require` then loads only `electron`. Our built preload uses none of them, so it is already 45-safe.
- Consequence for E6: the risk in the plan ("electron-trpc internals needing Node, or `webUtils` unavailable") does not
  materialise. **E6 reduces to `sandbox: true` in `core/window.ts:92`** plus the smoke. The remaining thing to check
  there is that `main/preload.ts` never gains an import of a Node builtin (`path`, `fs`), because nextron 9 externalises
  builtins as `require(...)` and a sandbox cannot load them. The dev-only `--no-sandbox` need is unrelated: this Linux box ran with the real
  sandbox fine.

#### Other ESM-only traps for this upgrade

Latest on npm today: `electron-serve` 3.0.1, `electron-store` 11.0.2 and `electron-unhandled` 6.0.0 are all `type: module`,
so the pins (serve ^1.3, store ^8.2, unhandled ^4) stay. Nextron 10's own bin is CJS but requires ESM-only `commander@15`,
`chalk@6`, `execa@9`, so it needs Node >=22.12 (`require(esm)`). `@electron/rebuild` 4.x is ESM and needs Node >=22.12. Nothing
else in the Electron upgrade path is ESM-affected. `@langchain/*` is untouched by an Electron bump (see Traps).

#### Recommended E2 path

1. **Stay on nextron 9.x.** Bump only `electron` to `^44.5.1` (latest 44.x); keep `@electron/rebuild` ^4.2 (already
   latest, supports 44). No `background.ts` rename, no `nextron.config.js` change, and the `@babel/runtime-corejs3` pin stays
   (CLAUDE.md note unchanged).
2. **Keep electron-serve 1.3.0.** `registerFileProtocol` is deprecated but present and measured working on 44.5.1. Do not
   pull ESM electron-serve 2 or 3. E4 keeps the `<meta>` CSP; write `protocol.handle` only if a header CSP or a
   future Electron requires it.
3. Fix on the way: `window.ts:104` use `event.url`; Linux dev script gets `--ozone-platform=x11` (Electron 44 crashes at window
   creation under native Wayland on this machine); pin Node to 24 in all three workflows plus `.nvmrc` (`build.yml:42` is 22);
   note the 42 change that the electron binary downloads on first run (smoke and CI included).
4. Try removing the `postinstall` `electron-rebuild` (all three native modules are N-API prebuilt) and let the smoke on
   macOS/Windows/Linux decide; keep it if anything fails.
5. Defer: nextron 10 (own stage, if the babel pin or TS 6 ever matters); `safeStorage` async migration (needed before
   Electron 45); dialog `defaultPath` polish.
