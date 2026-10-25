# Architecture

How the desktop app is put together: its processes and threads, what happens at startup, how `apps/desktop/main/` is laid out, and the import rules that keep it that way.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/main.ts` | Electron main entry (nextron webpack entry, path is fixed). Startup sequence, quit handling |
| `apps/desktop/main/preload.ts` | Preload entry (path fixed). Exposes `window.electronTRPC` and `window.native.getPathForFile` |
| `apps/desktop/main/core/window.ts` | `BrowserWindow` factory: persisted window state, navigation lockdown |
| `apps/desktop/main/core/config.ts` | Env-backed tuning knobs and the packaged-vs-dev switches ([Configuration](configuration.md)) |
| `apps/desktop/main/core/logger.ts` | electron-log setup; routes `console.*` into the log file |
| `apps/desktop/main/trpc/router.ts` | Root `appRouter` and `AppRouter` type ([IPC](ipc.md)) |
| `apps/desktop/main/pipeline/run.ts` | Orchestrator: `STAGE_ORDER`, resume, progress events ([Pipeline](pipeline.md)) |
| `apps/desktop/main/ml/workerPool.ts` | Lazy piscina pools for ONNX inference ([ML and models](ml-and-models.md)) |
| `apps/desktop/nextron.config.js` | Adds the four worker files as extra webpack entries |
| `apps/desktop/tsconfig.json` | `~/*` -> `main/*`, `@/*` -> `renderer/*` |

## Process model

| Runs in | What | Notes |
|---|---|---|
| **Electron main process** (Node) | All backend logic: DB, storage, tRPC handlers, LLM calls, pipeline orchestration, account session, model store, the localhost media server, LangGraph flows | One process, one event loop. A synchronous or CPU-heavy call here freezes IPC and the UI, which is why inference and rendering are pushed out |
| **Renderer** (Chromium, `contextIsolation: true`, `nodeIntegration: false`) | The Next.js static export. No Node, no keys, no model calls | Reaches main only through the preload bridge (tRPC) and loads media by URL |
| **piscina worker threads** (inside the main process) | ONNX inference: YOLOX panel and frame models, the facebubble detector, CLIP vision tower, Kokoro TTS, the text models (PP-OCR + LaMa) | Worker files are separate webpack entries under `app/ml/workers/`. Workers cannot import `core/config.ts` (it imports electron); settings reach them through `workerData` |
| **ffmpeg / ffprobe child processes** | Clip render, concat, audio mix, probing | `child_process.spawn` from `shared/media/ffmpeg.ts`. Taken from `PATH` (or `FFMPEG_PATH`/`FFPROBE_PATH`); not bundled |
| **Puppeteer Chrome** (child) | Generic scraper fallback in `features/sources/puppeteer/` | Uses system Chrome; `PUPPETEER_EXECUTABLE_PATH` overrides |
| **Remote services** | `apps/api` (auth, devices, events, model blobs), LLM providers | Only main talks to them |

`session.run()` in onnxruntime-node holds whichever thread calls it for the whole forward pass, so every ONNX call belongs on a worker thread, not the main thread ([ML and models](ml-and-models.md)).

```
                          ┌──────────────────────── Electron main process ────────────────────────┐
 ┌───────────────┐  IPC   │  trpc/router (appRouter)                                               │
 │   Renderer    │◄──────►│    ├─ features/*/router.ts  (library, cast, settings, account, ...)    │
 │ Next.js export│ tRPC   │    └─ pipeline/routers/*    (run, chapterRanges, jobs)                 │
 │ (no Node)     │        │                                                                         │
 │               │  HTTP  │  pipeline/run ──► features/{chunking,cast,vision,narration,tts,...}     │
 │ <img>/<audio> │◄──────►│        │                 │                    │                        │
 │ <video> src=  │127.0.0.1│        ▼                 ▼                    ▼                        │
 └───────────────┘ +token │  shared/db (SQLite)  shared/storage      shared/llm ──► Gemini /       │
                          │  (better-sqlite3)    (+ media server)    shared/settings  OpenRouter / │
                          │                                                            Sarvam       │
                          │  ml/workerPool ───► piscina worker threads ── yolo / clip / kokoro      │
                          │  shared/media/ffmpeg ──► ffmpeg, ffprobe child processes                │
                          │  features/account + models ──► apps/api  (OAuth, /v1/*, model blobs)    │
                          └─────────────────────────────────────────────────────────────────────────┘
```

## Startup sequence

`main/main.ts` runs this after `app.whenReady()`. The order matters; each step's reason is in the code comments.

1. **Module load** (before ready): `unhandled()` installs a crash handler (shows a dialog only when packaged). Packaged: `core/serve.ts` registers the privileged `app://` scheme and serves `app/` on it. Dev: `userData` is moved to `<userData> (development)`, so dev and packaged data never mix. `core/config.ts` has already loaded `.env` at import time (see [Configuration](configuration.md)).
2. `patchWebtoonsCdnReferer()`: a session-level header rewrite so `<img>` tags pointing at webtoons' hotlink-protected CDN load.
3. `initDatabase()`: opens `userData/app.db`, WAL mode, FKs off, runs Drizzle migrations, FKs on ([Data and storage](data-and-storage.md)).
4. `reclaimOrphanedRunningJobs()`: marks jobs left `running` by a dead process so they do not look live forever. Must come after migrations.
5. `initStorage()`: creates `media/ cache/ tmp/`, wipes `tmp/`, reconciles the derived cache, sweeps orphaned generated assets (each non-fatal on failure).
6. `startMediaServer({ panelAudio, panelClean })`: binds `127.0.0.1:<random port>` with a per-launch token. The `ensurePanelAudio` and `cleanedPanelCachedFile` resolvers are passed in because `shared/` may not import `features/`.
7. Dependency injection of feature logic into lower layers: `setChapterImageImportGate` (a re-import is refused while a run is active on that chapter), `setAccountGate(requireAccountForPaidCall)` (so every `getApiKey()` enforces sign-in) and `setModelSource(resolveModelSource)` (so worker pools get model paths/keys from the model store). `initModelStore()` subscribes the store to account changes.
8. `track('app_started', ...)` and a telemetry flush on every sign-in plus every 5 minutes (`setInterval(...).unref()`).
9. `restoreSession()` is fired **without await**: the window must not wait on the network. Failure leaves the account `signed_out` or `offline`, which the UI already renders.
10. Steps 3-9 sit in one `try/catch`. A failure is logged and the window **still opens**, so the failure is visible instead of a silent crash.
11. `createWindow('main', ...)` then `createIPCHandler({ router: appRouter, windows: [mainWindow] })`. Only this window is attached to the tRPC transport.
12. Load the UI: packaged `app://./home`; dev `http://localhost:<argv[2]>/home` plus DevTools.

**Quit**: `window-all-closed` calls `app.quit()`. `before-quit` runs once (guarded by a flag, because the final `app.quit()` re-fires it): it prevents default, races a telemetry flush against a 3 s cap, tears down the worker pools (`shutdownWorkerPools`), then quits.

## `main/` layout

`main/` is feature-first: a feature is a pipeline stage or domain plus everything it owns (prompts, byte helpers, router).

| Dir | Contents | Rule |
|---|---|---|
| `core/` | Runs once at startup: `config.ts`, `logger.ts`, `window.ts` | No domain logic |
| `shared/` | `db/` (schema, connection, repositories), `storage/` (paths, StorageService, lifecycle, media server), `llm/` (LLMService, usage tracker, call trace, routing), `remote/` (the HTTP transport for online vendors), `settings/` (slots, secrets, keys), `language/` (the language registry and the one text splitter; English only), `media/` (ffmpeg, wav, chapter image strips and regions, panel crops, geometry, raw image, the text-only rule) | Used by 3+ features; knows nothing of any of them; never imports `features/` or `pipeline/` |
| `features/` | `chunking cast vision narration tts subtitles music cleaning video thumbnail usage account models updates settings library sources` | One folder per stage/domain, each owning its tRPC router |
| `pipeline/` | `run.ts` (stage order/resume), `jobRunner.ts` (run lifecycle, cancellation, event bus), `stageQueue.ts` (serializes cross-chapter stages), `types.ts` (import-free stage list), `routers/` | Orchestration only. Knows every feature; no feature knows it (except the `StageRunContext` type) |
| `ml/` | `workerPool.ts`, `session.ts`, `inferenceQueue.ts`, `modelFormat.ts`, `modelSource.ts`, `onnx.ts`, `npz.ts`, `facebubble.ts`, `panelDetect.ts`, `ppocr.ts`, `ocrDecode.ts`, `lamaInpaint.ts`, `workers/` | Local ONNX. Deliberately not under `features/` |
| `trpc/` | `trpc.ts` (init), `router.ts` (root), `system.ts` (diagnostics) | Only stitches routers together |

Per-feature detail is in the stage docs ([Pipeline](pipeline.md), [Library and sources](library-and-sources.md)).

## Import rules

- `~/` is an alias for `main/`; the renderer uses `@/` for itself. Relative imports inside a module, `~/` across modules, so a `~/` in a file signals "reaches outside its own feature". `main/` importing `@/` is a bug (`apps/desktop/tools/checks/noStrayJs.check.ts` guards this).
- Direction: `features/*` -> `shared/*`, `core/*`. `pipeline/` imports features. `shared/` and `core/` never import `features/` or `pipeline/`. When lower code needs feature logic it takes it by **injection**: `setAccountGate`, `setModelSource`, `setChapterImageImportGate`, and the `panelAudio` / `panelClean` arguments of `startMediaServer`. `library` also takes the stage list as an argument instead of importing `STAGE_ORDER`.
- Anything that starts, resets or refuses a chapter *run* is a `pipeline/` procedure, even if the data belongs to a feature.
- Only put something in `shared/` once three features need it.
- Import-free modules exist so both `apps/desktop/tools/checks/` (plain node) and the renderer can load them: `pipeline/types.ts`, `shared/settings/slots.ts`, `features/video/scene.ts`, `ml/inferenceQueue.ts`, `features/account/oauth.ts`, `features/account/telemetryEvents.ts`, `features/models/layout.ts`, `ml/modelFormat.ts`, `features/tts/voiceProfile.ts`, `features/video/{watermark,introScript}.ts`, `features/narration/tags.ts`, `features/cleaning/textMask.ts`, `shared/remote/call.ts`. Anything the renderer value-imports must not touch electron, sharp or the DB.

### Known feature -> feature edges

Each is deliberate. Add new ones deliberately or not at all; a helper gaining its third consumer moves to `shared/`.

| Edge | Why |
|---|---|
| narration helpers (`cleanNarrationText`, `applyChunkPacing`, `EMOTIONS`, `resolveChapterGroups`, `VisionPanelFacts`) -> tts, music, video, vision, cast | Shared narration vocabulary |
| tts <-> narration | `synthesizePanelAudio` for narration refresh |
| tts -> subtitles | `alignerFor`, `WordTiming`: timing a panel's words as it is voiced |
| video -> subtitles | `panelCues`: the cues of the SRT export |
| video -> tts | `ensurePanelAudio`; the series' voice profile for the range intro |
| vision -> narration | `groupLabels`: the `#N` drawn on an unnamed face |
| cast -> narration | `renderChapterNarration`: naming a face group re-renders its chapter's name tag |
| music -> video | `planClips` |
| video -> cleaning | `cleanedPanelRaw`: the video's pixels |
| video -> thumbnail | `narrowRange`, `spread`, `panelRef`, `storySummaries`: the range intro narrows a range the way the thumbnail does |
| library -> video, sources, tts | Recap rebuild, scraping, a wav path |
| library -> cleaning | `cleanKey` / `cleanMode` for the monitor URL |
| library -> chunking | `frameChapter`: a resized box is re-framed by the frame model |
| chunking -> library | `clearPanelResults` |
| models -> account | `apiFetch`, `onAccountChange` (downloads need a signed-in session) |

## Gotchas

- `main/main.ts` and `main/preload.ts` cannot move; nextron hard-codes them as webpack entries. Everything else they need lives in `core/`.
- nextron compiles `main/` with ts-loader (`transpileOnly`), so **`pnpm build` does not typecheck** main. Run `pnpm typecheck` ([Testing](testing.md)).
- Nextron marks every dependency as a webpack external, so packages resolve from `node_modules` at *runtime*. A dependency missing from `apps/desktop/package.json` builds fine and dies at launch. See [Build and packaging](build-and-packaging.md).
- A stray compiled `.js` beside a `.ts` in `main/` wins module resolution over the `.ts`; `noStrayJs.check.ts` fails on it.
- Saving any file in `main/` while `pnpm dev` runs restarts Electron and kills an in-flight stage; `cleanupTmp()` then wipes scratch on the new process.
- The package name stays `my-nextron-app`: Electron derives the userData dir from it, so renaming orphans existing data.
