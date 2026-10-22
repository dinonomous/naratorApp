# IPC

How the renderer and main talk: one typed tRPC router over `electron-trpc`, plus a token-guarded localhost HTTP server for media bytes.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/trpc/trpc.ts` | `initTRPC.create()`; exports `router` and `publicProcedure` |
| `apps/desktop/main/trpc/router.ts` | Root `appRouter`, stitches sub-routers; `export type AppRouter` |
| `apps/desktop/main/trpc/system.ts` | `system.info` / `system.openPath` diagnostics |
| `apps/desktop/main/preload.ts` | `exposeElectronTRPC()` and `window.native.getPathForFile` |
| `apps/desktop/main/core/window.ts` | Window config (`sandbox: true`, `contextIsolation`, navigation lockdown) |
| `apps/desktop/main/main.ts` | `createIPCHandler({ router: appRouter, windows: [mainWindow] })` |
| `apps/desktop/renderer/lib/trpc.ts` | `getTrpc()`: the lazy typed client |
| `apps/desktop/renderer/lib/trpcTypes.ts` | `RouterOutputs` helper types |
| `apps/desktop/main/shared/storage/server.ts` | Localhost media server and URL builders |
| `apps/desktop/main/shared/storage/httpRange.ts` | Pure Range-header parsing |

## The contract

The whole renderer-to-main surface is `AppRouter` (`main/trpc/router.ts`). It is a **tRPC v10** router carried by `electron-trpc@0.7.1` (`ipcLink` in the renderer, `createIPCHandler` in main). Types flow to the renderer through a type-only import (`renderer/lib/trpc.ts` imports `AppRouter` from `../../main/trpc/router`), so a wrong call is a compile error.

Root sub-routers (namespace -> owner):

| Namespace | Owner |
|---|---|
| `system` | `main/trpc/system.ts` |
| `files`, `series`, `chapters`, `panels` | `main/features/library/routers/` |
| `scrapers` | `main/features/sources/router.ts` |
| `characters` | `main/features/cast/router.ts` |
| `narration`, `thumbnail`, `video`, `music` | the matching `features/<name>/router.ts` |
| `chapterRanges`, `pipeline`, `jobs` | `main/pipeline/routers/` (anything that starts/refuses a run is pipeline-owned) |
| `settings`, `usage`, `account`, `models` | `features/settings`, `features/usage`, `features/account`, `features/models` |

To add a module: create `features/<name>/router.ts` and add it to `appRouter`. Put a zod `.input(...)` on every procedure. Keep keys and model calls in main.

### Procedure kinds

| Kind | Use | Example |
|---|---|---|
| query | read | `getTrpc().models.status.query()` |
| mutation | write, or a long action that returns immediately | `getTrpc().pipeline.run.mutate({...})` returns `{ runId }` and the work continues in the background |
| subscription | main-to-renderer streaming, returns an `observable` | see below |

Subscriptions that exist today:

| Subscription | Emits | Notes |
|---|---|---|
| `pipeline.events` | `PipelineEvent` (`stage-start`, `stage-progress`, `stage-done`, `stage-failed`, `run-complete`, `run-cancelled`, `run-failed`) | Optional `runId` filter, otherwise every run. Within-stage counters are only in memory; a remounted page recovers via `pipeline.activeRuns` |
| `thumbnail.events` | `ThumbnailEvent` | Filtered by key (`range:<id>` or `series:<slug>`). Subscribe **before** calling the mutation; both ride one IPC channel in order, so no early step is missed |
| `account.events` | Status snapshot | Never a token |
| `models.events` | `ModelsStatus` | Emits the current status first, then each change. No key field exists on the type |

### Errors

Throw `TRPCError` for expected failures (`NOT_FOUND`, `CONFLICT`, `BAD_REQUEST`, `TOO_MANY_REQUESTS`). Plain `Error`s (for example `requireSignedIn()`'s "Sign in to Narator first.") reach the renderer as the procedure's error message.

## Gotchas

- **The client must be created lazily.** `ipcLink()` needs `window.electronTRPC` from the preload, which does not exist during Next's SSR/static export. `getTrpc()` creates the client on first call; call it inside effects and handlers, never at module top level. In non-production it also sets `window.trpc`, which the CDP verification recipe uses ([Testing](testing.md)).
- **The renderer is sandboxed** (`sandbox: true` in `core/window.ts`), isolated (`contextIsolation: true`) and has no Node (`nodeIntegration: false`). The preload works sandboxed because its bundle requires only `electron`; importing a Node builtin into `main/preload.ts` would break it.
- **The preload hands every page in the window the whole tRPC surface** (delete files, import any path, open folders). So `core/window.ts` denies popups (a child window would inherit the preload) and blocks `will-navigate` off the app's own protocol+host. The check compares protocol and host, not `.origin`, because `.origin` is the string `"null"` for custom schemes such as `app://`.
- **tRPC is pinned to v10** because `electron-trpc` 0.7.1 targets v10. Do not bump to v11 without replacing or re-verifying electron-trpc.
- Only `mainWindow` is passed to `createIPCHandler`. A second `BrowserWindow` would need adding there.
- Binary bytes never go over tRPC. `getPathForFile` lives on `window.native` because it needs the real `File` object, which is not serializable.
- Secrets never go back out: `settings.get` returns key status plus the last four characters; `account.events` and `models.events` carry no tokens or keys.

## Why media does not cross IPC

Serializing a 90 MB webtoon strip or a video over IPC would copy and block. Instead the DB stores metadata and a relative path, the renderer receives a **URL**, and Chromium streams it itself (with Range support for seeking). Imports go the other way by *path*: the renderer passes a filesystem path (from `files.pick`/`files.pickPath` dialogs or `window.native.getPathForFile(file)`) to `files.import`, and main copies the file in.

## The media server

`main/shared/storage/server.ts`, started in `main.ts` via `startMediaServer({ panelAudio, panelClean })`.

**Why HTTP rather than a `media://` protocol:** a custom scheme is rejected with `net::ERR_UNKNOWN_URL_SCHEME` when loaded cross-origin from the Next dev server's http origin. `127.0.0.1` is treated as trustworthy by Chromium (no mixed-content block), works from both the dev origin and the packaged `app://` origin, and http gives range requests for free. Do not re-attempt the custom protocol.

**Access control:** it binds `127.0.0.1` on a random port; every request must carry `?t=<token>`, a 24-byte random token generated per launch. A wrong or missing token gets `403`. CORS is `Access-Control-Allow-Origin: *` (so `fetch()` from the renderer works); the token, not the origin, is the gate. URLs are built only in main (`mediaUrl`, `panelUrl`, ...) and handed to the renderer in query results, so the token never needs to be requested separately.

| Route | Builder | Serves | Cache |
|---|---|---|---|
| `/media/<assetId>` | `mediaUrl(id)`, `mediaUrlOrNull` | The stored file, streamed with Range (`206`/`416`). MIME from the `assets` row | None set |
| `/panel/<panelId>` | `panelUrl(panel, { framed, clean })` | JPEG crop of the panel from the chapter image, via `panelCropCachedFile` (on-disk cache under `storage/cache/panels/`). `f=1` is the video frame; `c=<cleanKey>` asks for the text-removed frame through the injected `panelClean` resolver (the editor's monitor only; every other picture keeps the lettering). `v=` must equal the chapter image's current revision or it is `404` | `immutable`, 1 year; revision, bbox and frame are in the query string, so an edit or a re-import is a new URL |
| `/preview/<chapterId>?v=&y=` | `chapterPreviewUrl(chapterId, revision, top)` | One preview band (≤ 4,000 rows, ≤ 600 px wide JPEG) of the chapter for the bbox canvas (`storage/cache/preview-bands/`). Wrong revision or a `y` that is not a band top: `404` | `immutable`, 1 year |
| `/region/<chapterId>?v=&x=&y=&w=&h=` | `chapterRegionUrl(chapterId, revision, rect)` | A PNG of any chapter rectangle (the face menu's preview). The rect is clamped to the chapter first; a clamped result over 64 MiB RGB is `413`, a malformed rect `400` | `immutable`, 1 year |
| `/audio/<panelId>` | `panelAudioUrl(panelId, version)` | Panel narration wav. Calls the injected `panelAudio` resolver, which re-synthesizes when the scratch wav is missing or stale | `v=` busts it after a re-synth |
| `/tmpaudio/<name>` | `tmpAudioUrl(name)` | A voice-editor preview, `storage/tmp/tts-preview-<uuid>.wav` only (the name is matched against that shape, so it cannot reach any other file) | none |
| `/thumb/<assetId>` | `assetThumbUrl(id)` | 96px square JPEG of an image asset (`storage/cache/thumbs/`). Exists because the Assets page listed full-resolution strips (one was 91 MB) into 48px `<img>` tags | `immutable`, 1 year |

Notes:

- The panel route reads a **disk cache**, not a live per-request crop. (The live-crop functions `panelCropBuffer`/`panelCropFile` still exist for other consumers such as vision and ffmpeg.) The panel, preview and region routes re-check the revision after their work, so an image replaced mid-request is never served under the old URL.
- Cached files served here are booked in the derived cache (`noteCacheFile`).
- Any throw in a route is caught at one net: logged, `500`, and the request ended, so it never becomes an unhandled rejection (a crash dialog when packaged).
- File streams get an `error` listener: `pipe()` does not forward errors, and a file deleted mid-stream (a re-synth replacing a wav, the orphan sweep) must end the response, not the main process.
- `panelAudio` and `panelClean` are injected rather than imported because `shared/` must not import `features/` ([Architecture](architecture.md)).
- Thumb and panel-cache writes go to a `.part` file then `rename`, so a concurrent request never reads a half-written image.
