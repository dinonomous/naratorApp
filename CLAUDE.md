# CLAUDE.md

Guidance for working in this repo. This is a **Nextron** desktop app: Next.js + Electron,
with a Node backend that lives in the **Electron main process** (intended to host agents /
LangChain and other logic). SQLite persistence via better-sqlite3 + Drizzle ORM.

## Stack

| Layer      | Tech                                        |
| ---------- | ------------------------------------------- |
| Shell      | Electron 35 (via Nextron 9)                 |
| Renderer   | Next.js 14 (Pages Router) + React 18        |
| Language   | TypeScript                                  |
| Styling    | Tailwind CSS v4 (CSS-first) + shadcn/ui     |
| DB         | better-sqlite3 + Drizzle ORM                |
| IPC        | **tRPC** (electron-trpc) — end-to-end typed |
| Logging    | electron-log + electron-unhandled           |
| Package mgr| **pnpm** (do not use npm/yarn here)         |

## Commands

```bash
pnpm dev          # start renderer (:8888) + Electron with hot reload
pnpm build        # package the app with electron-builder (output in dist/)
pnpm typecheck    # tsc for BOTH main and renderer — run this, see note below
pnpm db:generate  # generate a Drizzle SQL migration from main/db/schema.ts
```

## Layout

```
main/                 # Electron main process = the backend (bundled by Nextron -> app/)
  background.ts       # lifecycle: whenReady -> init db/storage/media -> window -> createIPCHandler
  preload.ts          # exposeElectronTRPC() bridge + window.native (getPathForFile)
  config.ts           # env-backed tuning knobs (model ids, batch sizes, worker counts)
  logger.ts           # electron-log setup (file + console); import in main modules
  trpc/
    trpc.ts           # initTRPC (router, publicProcedure)
    router.ts         # appRouter (root) + `export type AppRouter` (the typed contract)
    routers/          # one sub-router per backend module: chapters, panels, pipeline, ...
  db/
    schema.ts         # Drizzle tables (source of truth)
    index.ts          # opens userData/app.db, wires Drizzle, runs migrations on startup
    repository/       # one module per table; the only place queries are written
  llm/                # everything that talks to a language model
    llmService.ts     # Gemini client (generate / generateParsed / generateWithContent)
    imageEncoding.ts  # image -> downscaled base64 data URL for vision calls
    narrationGuard.ts # output validation/normalization (emotion enum, ...)
    pacing.ts         # narration -> voice speed/tension/pause
    characterRef.ts   # pick a reference panel + describe a character's look
    prompts/          # prompt text only, no I/O: narration, panelVision, continuity, thumbnail
      personality/    # narrator voice presets (ghost, herald, witness, descent, ...)
  media/              # byte-level media work; no stage/orchestration knowledge
    ffmpeg.ts         # spawn wrapper
    wav.ts            # PCM16 WAV encoding
    ttsText.ts        # prosody/title expansion for Kokoro (text for TTS, not for an LLM)
    panelImage.ts     # live panel crop from the chapter raw image (buffer or scratch file)
    panelGeometry.ts  # pure panel-detection geometry (letterbox, NMS, gap split)
    kenBurnsGeometry.ts / kenBurnsRender.ts   # pan/zoom math + frame compositing
    videoRender.ts    # per-panel clip render + concat
    thumbnailOverlay.ts  # text overlay compositing
    pollinationsClient.ts # thumbnail image-generation HTTP client
  pipeline/           # orchestration only
    run.ts            # runChapterPipeline: STAGE_ORDER, resume, progress events
    jobRunner.ts      # job lifecycle + cancellation
    types.ts          # StageRunContext, STAGE_ORDER
    chapterMaintenance.ts / narrationRefresh.ts / storyMemory.ts
    ttsSynth.ts       # synthesizePanelAudio + ensurePanelAudio (scratch wav, see File storage)
    stages/           # one file per stage: chunk, vision, narration, tts, video, thumbnail
  ml/                 # local ONNX inference
    workerPool.ts     # lazy piscina pools (yolo / kokoro / ocr)
    workers/          # separate webpack entries — see nextron.config.js, do not move
  scrapers/           # source adapters (webtoons, mangadex) + puppeteer/shared helpers
  storage/
    paths.ts          # storage-root layout (userData/storage): media/ cache/ tmp/; id-sharded paths
    index.ts          # StorageService: importFile / resolvePath / listAssets / deleteAsset / tmpFile
    server.ts         # localhost http server: /media/<assetId>, /panel/<id>, /audio/<panelId>
    lifecycle.ts      # replaceAsset + startup orphan sweep
  helpers/create-window.ts  # BrowserWindow factory with persisted window state
renderer/             # Next.js UI
  pages/              # _app, _document (dark by default), home, next
  components/ui/      # shadcn/ui components
  lib/utils.ts        # cn() helper
  styles/globals.css  # Tailwind v4 + shadcn theme tokens
  components.json      # shadcn config (run shadcn from INSIDE renderer/)
  lib/trpc.ts         # getTrpc() — lazy typed tRPC client (see IPC gotcha)
  preload.d.ts        # types for window.native
drizzle/              # generated migrations (committed; shipped via extraResources)
drizzle.config.ts     # drizzle-kit config
tsconfig.json         # main-process TS config; renderer has its own
```

## IPC — tRPC (end-to-end typed)

The renderer↔main contract is a single tRPC router (`main/trpc/router.ts`, `export type AppRouter`).
Renderer calls it via the typed client `getTrpc()` in `renderer/lib/trpc.ts`.

- **query** — request/response: `await getTrpc().notes.list.query()`.
- **mutation** — writes: `await getTrpc().files.import.mutate(path)`.
- **subscription** — main→renderer streaming (LLM tokens, agent steps, ffmpeg/model progress):
  `getTrpc().system.demoStream.subscribe(input, { onData })`. In main, return an `observable`.

To add a backend module: create `main/trpc/routers/<name>.ts`, add it to `appRouter`. Types flow
to the renderer automatically — a bad call fails at **compile time**. Add zod `.input(...)` on every
procedure. Keep API keys / model calls in main; the renderer is the browser context.

Binary bytes never go over tRPC — media is served by the http server (see File storage).
`getPathForFile` stays on `window.native` (it needs the real File object).

## Database

- Lives at `app.getPath('userData')/app.db` (writable, survives updates — never in the bundle).
- Edit `main/db/schema.ts`, then `pnpm db:generate`. Migrations auto-apply at startup via
  `migrate()` in `main/db/index.ts`. Never hand-edit files in `drizzle/`.
- **Dropping/altering a SQLite column ⇒ drizzle emits a create-copy-drop-rename table
  rebuild**, prefixed with `PRAGMA foreign_keys=OFF`. That pragma is a no-op inside a
  transaction and drizzle runs migrations in `BEGIN/COMMIT`, so the rebuild's `DROP TABLE`
  fails on child rows. `initDatabase()` therefore turns FKs off around `migrate()` and back
  on after — keep that ordering.
- Drizzle runs synchronously (better-sqlite3), so handlers return query results directly.
- `drizzle-kit studio`/`push` run under plain Node, but the compiled native binary targets
  Electron's ABI — they won't load it as-is. Use `db:generate` + runtime migrations.

## File storage (images / audio / video / temp)

Bytes live on disk; the DB stores only metadata + a relative path. The renderer
loads media by **URL, never over IPC** (no serializing big files).

- **Where:** `userData/storage/` with `media/` (originals), `cache/` (derived —
  thumbnails/transcodes), `tmp/` (scratch, cleared on startup). Root is in
  electron-store so it can be relocated later. Assets are sharded by id.
- **Import:** renderer passes a *path* (from a dialog or `window.native.getPathForFile(file)`)
  to `getTrpc().files.import.mutate(path)`; main copies it in atomically and records an
  `assets` row. Router: `files.pick | files.import | files.list | files.remove`.
- **Serve:** `main/storage/server.ts` runs a `127.0.0.1` http server with a
  per-launch token; `asset.url` (e.g. `http://127.0.0.1:<port>/media/<id>?t=…`) goes
  straight into `<img>/<audio>/<video>`. Supports HTTP range for seeking.
- **What is NOT stored — panel crops and panel audio.** Only inputs and final
  outputs are assets: raw chapter images, chapter/recap videos, thumbnails,
  character refs. Intermediates are derived on demand instead, because the
  video already contains them:
  - *Panel images*: `panels.bbox*` + the chapter raw image are the panel.
    `main/media/panelImage.ts` cuts it live — `panelCropBuffer()` for the
    http route (`/panel/<panelId>`, cached by bbox in the query string),
    `panelCropFile()` for consumers needing a real path (OCR worker, ffmpeg),
    which delete it right after. A bbox edit needs no re-crop or invalidation.
  - *Panel audio*: `audio_results` holds only metadata (duration/pause drive
    clip timing); the wav sits in `storage/tmp` at `panelAudioPath(panelId)`
    and `ensurePanelAudio()` re-synthesizes from `narration_results` whenever
    it's missing. So the video stage still works after a restart — it just
    re-runs Kokoro for that chapter first.
- **Why an http server, not a `media://` custom protocol:** a custom scheme is
  rejected with `net::ERR_UNKNOWN_URL_SCHEME` when loaded cross-origin from the
  Next dev server's http origin. `127.0.0.1` is trustworthy (no mixed-content
  block) and works in dev and packaged builds. Don't re-attempt the custom protocol.
- The main process reads/writes files directly via `fs` for processing (agents,
  ffmpeg, hashing) — it never needs the http server or IPC for its own access.

## Gotchas (these cost real time — read before changing deps/build)

- **pnpm blocks dependency build scripts.** Anything needing a postinstall/native build must be
  listed in `pnpm.onlyBuiltDependencies` in `package.json` (that's why Electron installs).
- **Native modules (better-sqlite3) rebuild via `@electron/rebuild`, not electron-builder.**
  `postinstall` runs `electron-rebuild`; `electron-builder.yml` sets `npmRebuild: false`.
  The default `electron-builder install-app-deps` hits a node-gyp `node_gyp_bins` symlink bug
  on this machine. If better-sqlite3 ever errors with an ABI/`NODE_MODULE_VERSION` mismatch,
  run `pnpm exec electron-rebuild -f -o better-sqlite3`.
- **`@babel/runtime-corejs3` is pinned to v7 on purpose.** Nextron's main bundle requires the
  v7 subpath layout; v8 restructured its exports and breaks the build. Do not bump to v8.
- **Stale `renderer/.next` cache** can make `next dev` serve an old page and hide your changes.
  If the running UI doesn't match the code, `rm -rf renderer/.next` and restart.
- **`pnpm build` does NOT typecheck main.** Nextron compiles the main process with esbuild
  (types stripped, not checked). Run `pnpm typecheck` to catch main-process type errors.
- **tRPC is pinned to v10** (`@trpc/*@10`) because electron-trpc 0.7.1 targets v10. Don't bump
  to v11 without replacing/verifying electron-trpc.
- **The tRPC client must be created lazily** (`getTrpc()`), never at renderer module top-level:
  `ipcLink()` needs `window.electronTRPC`, which is absent during Next SSR/export and would crash
  the page. And the window needs `sandbox: false` (set in create-window.ts) for the preload bridge.
- **electron-unhandled is pinned to v4** — v5 is ESM-only and can't be `require`d in nextron's
  CommonJS main bundle. Same trap applies to any sindresorhus dep; check for a CJS build first.
- **Don't run `pnpm dev` while installing deps / editing main files.** Nextron restarts the main
  process on every save, and a native rebuild mid-run can leave a half-built binary → hard crash.
  Two more consequences worth knowing: a save mid-pipeline **kills the running stage** (an
  in-flight ffmpeg/TTS run dies with it, and `cleanupTmp()` then wipes scratch on the new
  process's startup), and the restart races the old process for `--remote-debugging-port`/
  `--inspect` — if the log says `Cannot start http server for devtools` / `address already in
  use`, the app is running but has no CDP. Stop it fully and start again rather than trusting
  that instance.
- Generated/ignored dirs: `app/`, `dist/`, `renderer/.next/`. Don't commit or hand-edit them.

## Conventions

- TypeScript throughout; keep `pnpm typecheck` green.
- Add shadcn components from inside `renderer/`: `cd renderer && pnpm dlx shadcn@latest add <name>`.
- Style with theme tokens (`bg-background`, `text-muted-foreground`, …), not hardcoded colors.
- Keep the backend surface in `main/trpc/routers/`; put DB/agent/media logic in `main/` modules
  (db, storage, future workers), not in the renderer.
- **Where new code goes:** prompt text → `llm/prompts/`; anything calling a model → `llm/`;
  anything transforming bytes (image/audio/video) → `media/`; a new pipeline stage →
  `pipeline/stages/` + `STAGE_ORDER`. `media/` must not import from `pipeline/`; that
  direction is what kept the old flat `pipeline/` folder tangled.
- ffmpeg → `child_process.spawn` (not worker_threads). CPU-bound JS → piscina pool (planned).
  Heavy Python-only ML models → likely a Python sidecar, decided per-component.
