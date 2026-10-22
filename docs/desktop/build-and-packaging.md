# Build and packaging

How `pnpm build` produces an installable app (nextron, then electron-builder), what the packaging config does and why, and how to verify a packaged build actually boots. CI builds and their platform caveats are in [BUILD](../BUILD.md); this doc does not repeat them.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/package.json` | Scripts (`dev`, `build`, `typecheck`, `check`, `lint`, `db:generate`), `main: app/main.js`, dependencies |
| `apps/desktop/nextron.config.js` | Webpack tweak: adds the three ONNX worker files as entries |
| `apps/desktop/electron-builder.yml` | Packaging: files filter, asarUnpack, extraResources, fuses, per-OS targets |
| `apps/desktop/renderer/next.config.js` | Static export (`output: 'export'`), `distDir` switch, `externalDir` |
| `package.json` (repo root) | `pnpm.onlyBuiltDependencies` / `overrides`; root scripts delegating to `apps/desktop` |
| `.github/workflows/build.yml` | Unsigned macOS + Windows builds (manual or `v*` tag) |
| `.github/workflows/ci.yml` | typecheck, check and lint for desktop; api and web jobs |
| `apps/desktop/app/`, `apps/desktop/dist/`, `apps/desktop/renderer/.next/` | Generated; never commit or hand-edit |

## Pipeline

```
pnpm build  (= nextron build)
  ├─ next build renderer  ──► static export into apps/desktop/app/   (distDir '../app' when NODE_ENV=production)
  ├─ webpack main         ──► app/main.js, app/preload.js       (ts-loader transpileOnly: types stripped, NOT checked)
  │                           app/ml/workers/{yolo,clip,kokoro}.worker.js   (extra entries from nextron.config.js)
  └─ electron-builder     ──► apps/desktop/dist/  (installer + linux-unpacked / mac / win-unpacked)
```

- **`pnpm build` does not typecheck `main/`.** Nextron 10 compiles it with ts-loader in `transpileOnly` mode (its own TypeScript 6). Run `pnpm typecheck` (both main and renderer) and `pnpm check` before trusting a build; CI runs them before `pnpm build`.
- `package.json` `main` is `app/main.js`. `main/main.ts` and `main/preload.ts` are fixed nextron entry paths.
- The renderer is a static export: the packaged app loads it through `main/core/serve.ts` (`protocol.handle`, which replaced electron-serve) as `app://./home`. A missing page gets `404.html` with status 404, and any path outside `app/` is refused. `trailingSlash: true` and `images.unoptimized: true` follow from that.
- `experimental.externalDir: true` lets the renderer value-import main's pure, import-free modules (`kenBurnsGeometry`, `clipPlan`, `scene`, `slots`) so the editor previews with the render's own maths. Anything touching sharp/electron/DB would be dragged into the browser bundle, so only import-free modules may be reached this way.

## electron-builder config

| Setting | Effect and reason |
|---|---|
| `mac.files` / `win.files` / `linux.files` (no root `files`) | Each platform lists its whole set: `package.json`, `app`, minus `app/**/*.map`, minus better-sqlite3's C source, minus other OSes' onnxruntime and better-sqlite3 binaries. It is per platform because electron-builder merges platform string patterns into the app-file matcher, where exclusions alone mean "everything else" (a 10 GB AppImage with `resources/models`). Source maps stay in the local `app/` to decode a stack trace |
| `npmRebuild: false` | The native modules are N-API prebuilds that load in Electron as installed, so nothing is recompiled. electron-builder's `install-app-deps` would also hit a node-gyp `node_gyp_bins` symlink bug here |
| `asarUnpack`: `sharp/**`, `@img/**` | sharp `dlopen()`s libvips from `@img/sharp-libvips-*`, and dlopen cannot read inside an asar |
| `extraResources`: `drizzle` -> `drizzle` | Migrations must exist on disk at runtime (`process.resourcesPath/drizzle`) |
| `extraResources`: `resources/fonts` -> `fonts` | The watermark's text font (`Figtree-Bold.ttf` with its OFL licence), read by sharp/Pango from `process.resourcesPath/fonts` |
| **no `models`** | Deliberate: "the app downloads them after sign-in" ([ML and models](ml-and-models.md)). A packaged app's `resources/` holds `app.asar`, `app.asar.unpacked`, `drizzle` and `fonts` only |
| `publish: generic`, `https://narrator-dl.dineshwar.me/stable/` | Baked into the app as `resources/app-update.yml` for electron-updater (`main/features/updates`). CI builds with `--publish never` and a separate job uploads (`build.yml`); a `test` build rewrites `/stable/` to `/test/` |
| `artifactName: ${productName}-${version}-${os}-${arch}.${ext}` | Predictable, per-platform names; the publish job adds stable-name copies for the download page |
| `electronFuses` | See below |
| `mac.identity: null`, `win.target: nsis`, `linux.icon` | No signing or notarization (no Apple Developer account); left explicit so a stray CI keychain identity does not produce a half-signed app. Single-click NSIS installer. `icon.icns` has only legacy bitmaps that builder 26 cannot convert for Linux, so `icon.png` (the 256px frame of the `.ico`) is used |
| `appId: com.narator.app`, `productName: Narator` | Identity. The npm `name` stays `my-nextron-app` on purpose (it names the userData dir) |

### Fuses (packaged binary only)

`runAsNode: false`, `enableNodeOptionsEnvironmentVariable: false`, `enableNodeCliInspectArguments: false`, `enableEmbeddedAsarIntegrityValidation: true`, `onlyLoadAppFromAsar: true`, `enableCookieEncryption: true`.

They stop anyone attaching a debugger, using `ELECTRON_RUN_AS_NODE`, or swapping the asar to read model keys from process memory ([LICENSING](../LICENSING.md) §8.2). Safe only because nothing in `main/` launches the app as a separate Node process (piscina uses worker threads). The asar-integrity check is not available on Linux and only really protects a signed macOS app. `pnpm dev` keeps `--inspect` and CDP because fuses only affect the packaged binary.

## Native modules and dependencies

- `better-sqlite3`, `sharp` and `onnxruntime-node` are **N-API prebuilds**: ABI-stable, so the same files load under Node and Electron, and there is no rebuild step (verified on Electron 44; better-sqlite3 loads `prebuilds/` first). A future native dependency that is not N-API would need `@electron/rebuild` back.
- `pnpm.onlyBuiltDependencies` and `overrides` live in the **root** `package.json`; pnpm ignores them in a workspace package. There is one lockfile at the root. The default pnpm layout (no hoisting) means an app can import only what its own `package.json` declares.
- **A missing dependency ships and dies at launch.** Nextron marks every dependency as a webpack external (resolved from `node_modules` at *runtime*) and sets `ELECTRON_BUILDER_ALLOW_UNRESOLVED_DEPENDENCIES`, so a dependency absent from `apps/desktop/package.json` does not fail the build; the app installs and then crashes with `Cannot find module ...`. electron-builder is v26+ because v24 could not collect dependencies from pnpm's store.
- Pinned on purpose: `@trpc/*` v10, `electron-unhandled` v4 and `electron-store` v8 (their next majors are ESM-only and cannot be `require`d in the CJS main bundle; check sindresorhus deps for a CJS build first), `@langchain/core` (see [LLM and settings](llm-and-settings.md)). Nextron 10 has no babel, so the old `@babel/runtime-corejs3` pin is gone.
- **ffmpeg is not bundled.** `main/shared/media/ffmpeg.ts` spawns `ffmpeg`/`ffprobe` from `PATH` (or `FFMPEG_PATH`/`FFPROBE_PATH`), so on a clean machine the video and music stages fail until ffmpeg is installed. Puppeteer likewise uses a system Chrome.

## Verifying a packaged build

**`pnpm -C apps/desktop smoke` automates steps 2 to 4**: it builds the unpacked app, boots it with `--smoke`, and exits 0 or 1 (see [BUILD](../BUILD.md)). The manual steps below are for what it can't see.

After touching dependencies, the builder config, or workers, **boot the packaged app**, not just `pnpm build`. Nextron's unresolved-dependency setting means a green build can still be a dead app.

1. Stop `pnpm dev` (a running dev instance holds the ports and restarts on file changes, and the build overwrites the `renderer/.next` it serves from).
2. `pnpm build`, then run the unpacked output, for example `apps/desktop/dist/linux-unpacked/my-nextron-app` (Linux; the executable is named after the npm `name`, not `productName`), or the `.dmg`/`.exe` on macOS/Windows.
3. Check startup: the window opens and lands on the sign-in gate (packaged always requires auth). `main.log` (path shown in Settings, `system.info` `paths.logFile`) must have no `[startup] backend initialization failed`. A native-module or migration failure is logged there and the window still opens.
4. Check the pieces a bundle can silently lose: DB opens (migrations applied from `resources/drizzle`), the media server serves an image, and the model download dialog appears after sign-in (models are fetched, not shipped).
5. Check hardening: `--inspect=9999` passed to the executable must **not** open a debugger port, and the executable with `ELECTRON_RUN_AS_NODE=1` must not behave as plain Node.
6. Confirm no `*.map` in the installed `app.asar` (`npx asar list resources/app.asar | grep '\.map'` should print nothing).
7. Run one chapter end to end if the change touched inference or workers (models must be downloaded; ffmpeg must be on `PATH`).

## Gotchas

- Stale `renderer/.next` makes `next dev` serve an old page or 404s. **Running `next build renderer` by hand is a reliable way to cause this**: `next.config.js` picks `distDir` from `NODE_ENV`, and a build writes production artefacts into `.next` anyway. Use `pnpm typecheck` instead; if you must build, stop dev first and `rm -rf renderer/.next` afterwards.
- Do not run `pnpm dev` while installing dependencies or editing `main/` files; nextron restarts the main process on every save and on any `package.json` change (even a renderer-only font package), killing a running stage. A native rebuild mid-run can leave a half-built binary and a hard crash.
- Do not add a `resolve.alias` for `~/` in `nextron.config.js`; nextron already installs `tsconfig-paths-webpack-plugin`, so `tsconfig.json` `paths` is the single source of truth.
- `.github/workflows/build.yml` checks out with `lfs: true` and `ci.yml` with `lfs: false`; neither is needed for the shipped app anymore, only for a local dev checkout that reads `resources/models`.
- Linux targets exist locally (`dist/` holds an AppImage and a snap from local builds), but CI builds only macOS (Apple Silicon) and Windows, unsigned.
