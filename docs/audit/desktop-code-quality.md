# Desktop code quality and maintainability audit

Scope: `apps/desktop` (main + renderer). Read-only audit, 2026-09-30; status updated 2026-10-01 after D-1 to D-8 were worked. `pnpm typecheck`, `pnpm lint` and `pnpm check` (45 checks, was 34) pass, and `pnpm smoke` boots the packaged app. Not repeated from `docs/audit/operations.md` (O-1..O-23).

**Left to do:** D-4's last gap (the `account/session.ts` state machine and `tts.ts` have no check), D-9 (one relative import), D-10 (zod for MangaDex), D-12 (`aria-label` on icon-only buttons) and D-13 (raw `console.*`, low value). Everything else below is done.

## Status (re-checked 2026-10-01 against the working tree)

| ID | Status | Note |
|---|---|---|
| D-1 | **Done** | `ffmpeg.ts` `exec()` takes `{ signal, timeoutMs }`, SIGKILLs on abort or timeout, tracks children; `killAllFfmpeg()` runs in `before-quit`; `ctx.signal` is threaded through `video.ts`/`videoRender.ts`. `tools/checks/ffmpeg.check.ts`. Not covered: `chapterRanges.render` has no cancel path, so it only gets the timeout and the quit kill |
| D-2 | **Done** | all 5 `invoke` calls pass `{ signal: this.signal }`; `callWithRetry` rethrows the cancel instead of retrying an AbortError. Verified by reading `@langchain/openai` and `google-genai` (both pass `options.signal` to the request); no offline test, since the fake model ignores signals |
| D-3 | **Done** | `main/shared/cancel.ts` (`CancelledError`, `isCancelled`, abortable sleep) + `tools/checks/cancel.check.ts`; no `message === 'cancelled'` matches remain. The leftover `'cancelled'` strings are run/job status values and `OAuthError` codes, not the sentinel |
| D-4 | **Mostly done** | new: `runStages.check` (resume, review stop, failure, Stop, on the real jobs table), `storage.check` (sweep, `deleteAsset`, `detachAsset`, `replaceAsset` with real files), `modelDownload.check` (resume, checksum, stale part, ignored Range, against a local http server), `llmRetry.check` (retry loop + structured fallbacks with a stub model). Needed small refactors to make each electron-free: `pipeline/runStages.ts`, injected storage root, `models/download.ts`, `llm/{providers,retry,structured}.ts`. Still untested: the `account/session.ts` state machine and `tts.ts` |
| D-5 | **Done** | warn logs added at `castMaintenance.ts`, `cast/router.ts` (asset delete), the ffprobe failure and `aliasesOf`. `narration.ts:263` stays: it only observes a rejection that is already propagating. Also found and logged: panel crop/audio 404s in `storage/server.ts`, the schema-repair fallback in `llmService.ts` |
| D-6 | **Done** | via `renderer/lib/report.ts` (`reportError`: logged to main.log and toasted) rather than `useQuery`, since these hooks are event streams. `useQuery` reports too. `useActiveRuns` now toasts `run-failed` app-wide, so a failure on another page is no longer silent |
| D-7 | **Done** (see note) | sizes: `llmService` 608 -> 235 (+ providers/retry/structured); `cast/router` 601 -> 146 (+ castFaces/castView/groupsRouter); `RawImageBboxCanvas` 888 -> 587 (+ `useBboxDrag`, `BboxToolbar`, `BboxOverlays`, drag math in `bboxGeometry.ts`); `ChapterRangesSection` 597 -> 58 (+ `NewRangeCard`, `RangeCard`); `videoRender` 466 -> 224 (+ `videoConcat`); `FramingEditor` 505 -> 445 (geometry -> `framingGeometry.ts`). Left on purpose: `schema.ts`, `thumbnail/*`. `RangeCard` is still 472 lines (one card's thumbnail and outro panels share state), so the thumbnail panel is the next cut if it grows |
| D-8 | **Done** | 3 disables were unnecessary and are deleted; the other 7 each carry a reason. Two were hiding real stale closures and are fixed: `FramingEditor` keydown (`natSize`) and `RawImageBboxCanvas` Ctrl+S (`saving`) |
| D-9 | Open (cosmetic) | One relative `../../shared/` import left in `catalogParse.ts:3` |
| D-10 | Open | 12 `any` in `sources/`; zod is not used there |
| D-11 | n/a | Keep the dependency |
| D-12 | Partial | `FaceTagMenu` handles Escape and outside-click itself (no gap). `aria-label` on icon-only buttons is not done (0 in `FaceGroupCard`; 46 `aria-label`s exist elsewhere in the renderer) |
| D-13 | Open | 71 raw `console.*` calls in main (was ~52). The rise is deliberate: new logging in `shared/` code that checks run under plain node uses `console.*`, which `core/logger.ts` routes to the file, because `core/logger` would pull electron into the check |

## Beta logging and error surfacing (added 2026-10-01)

The log file is `userData/logs/main.log` (Settings → open log file), 20 MB x current + one old. Every line is greppable by its tag:
- `[ipc]` every renderer call: type, path, ms, redacted input (`main/core/logSummary.ts`, `main/trpc/trpc.ts`). Internal errors log with stack, rejections as `REJECTED <code>`, a Stop as `CANCELLED`.
- `[run xxxxxxxx]` / `[pipeline]` run start, each stage start/done/failed with seconds, final status, cancel; `[chunk]`, `[ffmpeg]` (exit code, ms, output file, stderr tail on failure), `[llm-usage]` (every model call, existing), `[models]`, `[account]` (state changes, never the email or a token), `[startup]` banner (version, platform, paths), `[shutdown]`, `[window]`/`[process]` crashes and hangs.
- `[renderer]` and `[renderer console]`: errors the page reports, its `console.error/warn`, `[toast ...]` (what the user was told) and `[nav]` (which page).

Rule for the page (`renderer/lib/report.ts`): a failure of something the user asked for, or that leaves the screen stale, is `reportError` (logged and toasted, deduped); a failure of something they never see (cover, prefetch, status stream) is `reportError(..., { toast: false })`; unhandled errors and rejections are caught globally and toasted. Cleanup `rm` calls in main are the only intentional empty catches. A packaged build whose backend fails to start now shows an error dialog with the log path.

## Verdict
Structurally healthy: the layering rules hold and types are tight. The three gaps the audit found are closed: **cancellation now reaches ffmpeg and in-flight model calls** (D-1, D-2), **the orchestration, storage-sweep, model-download and LLM-retry layers have checks** (D-4), and the oversized files are split (D-7). What remains is cosmetic or low value (see the list at the top), apart from the two untested modules named under D-4.

## Known, confirmed (not re-derived)
- `NARRATION_WORDS_PER_PANEL` is unused.
- Sarvam TTS is not recorded in `llm_calls`.
- Reset text says faces are kept.
- `openrouterImage` throws "undefined".
- The music stage is disabled.

## Findings

### High
#### D-1: Cancel and quit never stop ffmpeg — DONE
- Path: `main/shared/media/ffmpeg.ts` (`runFfmpeg`, `runFfmpegCapture`, `probe*`), callers in `main/features/video/videoRender.ts`, `main/features/music/analysis.ts`.
- Issue: every `spawn()` takes no `AbortSignal`, keeps no handle, has no timeout, and is never killed. Cancellation is checked only *between* clips (`ctx.signal.aborted`). `before-quit` in `main/main.ts` (was `background.ts`) tears down worker pools and telemetry, not children.
- Consequence: Cancel on a long concat or encode runs to completion, burning CPU and blocking the job slot. A hung ffmpeg hangs the stage forever. On quit, orphaned ffmpeg keeps writing into `storage/tmp`.
- Fix: add `opts.signal` to `runFfmpeg`/`runFfmpegCapture`; on abort call `proc.kill('SIGKILL')` and reject with `'cancelled'`; add a timeout. Pass `ctx.signal` from `video.ts`, `videoRender.ts`, `chapterRanges.ts`. Track live children in a Set and kill them in `before-quit`.
- Effort: S-M
- Resolved 2026-10-01: see the status table. `ffmpeg.check.ts` kills a `sleep` standing in for ffmpeg on abort, timeout and `killAllFfmpeg()`.

#### D-2: Cancel does not abort an in-flight LLM call — DONE
- Path: `main/shared/llm/llmService.ts` (`invoke` calls at lines 389, 405, 485, 548, 602).
- Issue: `this.signal` is only used in `checkCancelled` and `interruptibleSleep` between attempts. `llm.invoke([...])` is never given `{ signal }`. Only Sarvam has a timeout.
- Consequence: after Cancel, a vision or narration call keeps running (and being billed) until the provider answers. A stalled provider (the "82 minutes" note in the code) blocks cancel.
- Fix: pass `{ signal: this.signal }` to every `invoke` (LangChain supports `RunnableConfig.signal`) and map `AbortError` to the `'cancelled'` error.
- Effort: S
- Resolved 2026-10-01: the loop now lives in `llm/retry.ts` (`callWithRetry`), which rethrows a cancel and also checks after a successful call, because the providers' stream path ends quietly on abort. `llmRetry.check.ts` pins it.

### Medium
#### D-3: The "cancelled" sentinel is a magic string — DONE
- Resolved: `main/shared/cancel.ts` exports `CancelledError` and `isCancelled()` (`instanceof`); `jobRunner` aborts with `new CancelledError()`; checked in `tools/checks/cancel.check.ts`. The original finding below is kept for the record.
- Path: 37 `'cancelled'` occurrences, e.g. `main/features/tts/ttsSynth.ts:211`, `main/features/narration/graph.ts:160`, `main/pipeline/run.ts`, `main/shared/llm/llmService.ts:109`.
- Issue: cancellation is `new Error('cancelled')` matched by `message ===`.
- Consequence: any wrapper that rewraps or rewords the message (or a provider error containing it) turns a cancel into a stage failure, or hides a real failure as a cancel. Silent breakage from a refactor.
- Fix: one `CancelledError` class in `shared/`, tested with `instanceof`. Effort: S

#### D-4: The orchestration and side-effect layer has no check coverage — MOSTLY DONE
- Path: `main/pipeline/{run,jobRunner}.ts`, `main/features/video/{video,videoRender,clipPlan}.ts`, `main/features/account/session.ts`, `main/features/models/store.ts` (download/resume/sha256), `main/shared/llm/llmService.ts` (retry, structured fallback), `main/features/tts/tts.ts`, `main/features/library/*`, `main/shared/storage/lifecycle.ts`.
- Issue: the 34 `tools/checks` cover pure helpers (planning, parsing, graphs, layout, db repos). Resume-from-stage, cancel semantics, review-stop (`pausedAfter`), the session state machine, the `.part` resume and hash-mismatch path, and orphan sweep are exercised only by hand. `stageQueue.check.ts` and `models.check.ts` (pure half only) are the only neighbours.
- Consequence: the code that decides what gets deleted, resumed or billed can regress unnoticed. This matches the "testing upgrade" already deferred by the owner.
- Fix: add checks that inject fakes: `run.ts` with stub stages (resume, cancel, pausedAfter); `sweepOrphanedAssets` against the in-memory DB; `store.ts` download with a local http server. Effort: M
- Resolved 2026-10-01 except `session.ts` and `tts.ts`: `runStages.check`, `storage.check`, `modelDownload.check` and `llmRetry.check`; see the status table for the refactors each needed.

#### D-5 (DONE): 66 `catch` blocks and ~30 `.catch(() => {})` swallow errors, mostly benign but unaudited
- Path: cleanup `fsp.rm(...).catch(() => {})` (`video.ts`, `chapterRanges.ts`, `vision.ts`, `thumbnail*.ts`) is fine. Worth review: `main/features/cast/castMaintenance.ts:119` (`deleteAsset(...).catch(() => {})`: a failed asset delete is invisible and leaves a stray file until the sweep), `main/features/narration/narration.ts:263` (`pending.promise.catch(() => {})`), `main/shared/media/ffmpeg.ts:61` (probe failure becomes `null`, so a missing ffprobe looks like "no audio stream"), `main/shared/db/repository/castMembers.ts:44` (returns `[]` on error, so a DB error looks like "no cast").
- Consequence: real faults are reported as empty data. `probeStreams` null pushes callers onto the re-encode fallback with no log line.
- Fix: log at `warn` in those four places; keep the `rm` ones. Effort: S

#### D-6 (DONE): `usePipelineRun`, `useActiveRuns` and `useModelStatus` swallow query errors
- Path: `renderer/hooks/usePipelineRun.ts:89,184`, `useActiveRuns.ts:51,64`, `useModelStatus.ts:12`.
- Issue: `.catch(() => {})`/`undefined` on IPC queries.
- Consequence: if main is wedged or the router throws, the run panel or model status just stays stale with no error state or retry. Only `assets.tsx` and toasts show errors.
- Fix: keep the last error in state and render it; a shared `useQuery` already exists (`renderer/hooks/useQuery.ts`), so move these onto it. Effort: S
- Resolved 2026-10-01 with `reportError` instead of `useQuery` (these are event streams); see the status table.

#### D-7 (DONE): Oversized files mixing responsibilities
Sizes before the split (re-measured 2026-10-01): `llmService.ts` 608, `cast/router.ts` 601 (was 483), `ChapterRangesSection.tsx` 597 (was 493), `RawImageBboxCanvas.tsx` 888, `FramingEditor.tsx` 505, `videoRender.ts` 466. After: see the status table. `bboxGeometry.ts` (47 lines) predates the audit; the geometry/hit-testing and `useBboxDrag` extraction from the canvas has not happened.

| Lines | File | Why split |
|---|---|---|
| 888 | `renderer/components/chapter/RawImageBboxCanvas.tsx` | 2 `exhaustive-deps` disables; canvas math, pointer state machine and UI in one component. Extract geometry/hit-testing (pure, testable) and a `useBboxDrag` hook. |
| 867 | `main/shared/db/schema.ts` | Acceptable: one table list is the source of truth. Leave it. |
| 601 | `main/shared/llm/llmService.ts` | Provider wiring, retry/cooldown, structured output, fallback prompt path. Split into `providers.ts`, `retry.ts`, `structured.ts`. Needed anyway for D-2 and D-4. |
| 505 | `renderer/components/chapter/FramingEditor.tsx` | 2 `exhaustive-deps` disables (lines 127, 317). |
| 493 | `renderer/components/series/ChapterRangesSection.tsx` | List, form, and render-progress in one file. |
| 483 | `main/features/cast/router.ts` | 20+ procedures with inline logic. CLAUDE.md says a router only stitches; move logic to `castMaintenance.ts`, keep procedures thin. |
| 466 | `main/features/video/videoRender.ts` | Clip render, concat, mix and outro; splitting per concern helps testing (D-4). |
| 456 / 426 | `thumbnail/prompts.ts`, `thumbnail/graph.ts` | Prompts are data, graph is control flow; acceptable, low priority. |
- Effort: M each

#### D-8 (DONE): 9 → 10 `eslint-disable react-hooks/exhaustive-deps` in the renderer
- Path: `NarrationView.tsx:180`, `FramingEditor.tsx:127,317`, `AccountCard.tsx:30`, `EffectsDialog.tsx:205`, `RawImageBboxCanvas.tsx:264,566`, `hooks/useQuery.ts:49`, `useAccountStatus.ts:18` (this one carries a reason; the rest do not).
- Consequence: each is a possible stale-closure bug, and `useQuery.ts`, the shared data hook, is one of them. Only the last has a reason comment.
- Fix: add a one-line reason to each or restructure with refs or `useEffectEvent`-style callbacks. Needs confirmation per site whether the stale closure is real. Effort: S-M
- Resolved 2026-10-01: removing each disable showed which still lint; see the status table. 7 remain, all with reasons.

### Low
#### D-9: Architecture rules hold (no violations) — cosmetic item open
- Verdict: no undocumented edge found. Every `~/features/` cross import matches the known list: cast→narration, chunking→library, library→sources/tts/video, music→narration/video, narration→tts, tts→narration, video→narration/tts. `shared/` and `core/` import nothing from `features/` or `pipeline/`; `features/` never imports `pipeline/`. `narration`↔`tts` is a true cycle (documented). Two remaining lines in `catalogParse.ts` reach `../../shared/...` by relative path where `~/` is the rule (cosmetic).
- Effort: S (cosmetic)

#### D-10 (OPEN): `any` concentrated in scrapers
- Path: `main/features/sources/mangadex/api.ts` (about 10), `webtoons/api.ts:64`.
- Counts (`: any`/`as any`): features 12, shared 0, pipeline 0, core 0, ml 0, renderer 1. `as unknown as`: features 1, shared 1, renderer 2. Non-null `!` (rough grep): features 15, shared 5, pipeline 3, ml 2, renderer 10.
- Consequence: the risk is only at the external-JSON boundary; a MangaDex schema change would surface as `undefined` access at runtime.
- Fix: a zod schema for the MangaDex payload (zod is already a dependency). Effort: S

#### D-11: Unused dependency
- `@babel/runtime-corejs3` has no import in `main/`, `renderer/` or `tools/`; CLAUDE.md pins it deliberately because nextron's main bundle requires the v7 layout, so it is used by the build, not by source. Do NOT remove. Other dependencies were each matched at least once by name; not a full unused-export analysis (no knip run).
- Effort: none

#### D-12 (PARTIAL): Accessibility gaps in the renderer
- Update (2026-10-01): the `FaceTagMenu` Escape concern is resolved, so the `FaceTagMenu.tsx:109` note below is obsolete. It owns Escape and outside-click dismissal itself (`FaceTagMenu.tsx:84-90`). Only the `aria-label` item remains.
- Path: `renderer/components/series/ChaptersSection.tsx:158` (a `div onClick` used only for `stopPropagation`; fine), `renderer/components/chapter/FaceTagMenu.tsx:109` (full-screen `div` as a click-away layer with no keyboard/Escape path; needs confirmation whether the menu handles `Escape` elsewhere).
- Verified OK: all 4 `<img>` checked have `alt`; sampled icon buttons carry `title` (`FaceGroupCard.tsx`). `title` is a weaker accessible name than `aria-label`; 26 raw `<button>`s exist outside `components/ui`, and icon-only ones should use `aria-label`.
- Fix: `aria-label` on icon-only buttons; Escape handler on the tag menu. Effort: S

#### D-13 (OPEN): 54 raw `console.*` calls in main
- Path: e.g. `main/shared/llm/llmService.ts:447,510`.
- Issue: `core/logger.ts` routes console to the log file (comment says "~60 calls"), so nothing is lost, but level and scope are lost too, making the file hard to filter.
- Fix: use a scoped `log` in `shared/`. Effort: S (low value)

## Resource checks that passed
- Worker pools: `shutdownWorkerPools()` runs in `before-quit` with a re-entry guard.
- Tmp files: `initStorage` wipes `tmp/` on start; most stages `rm` their scratch in `finally`.
- Renderer subscriptions: 14 `subscribe(` sites vs 12 `unsubscribe` references. Needs confirmation on the remaining 2 (may be one-shot or handled in a shared hook).
- `void promise` is used in only 2 places, both with `.catch` or a safe tail (`stageQueue.ts:52`, `main.ts` startup; `background.ts` was renamed).

## Done well
- Import direction is clean: zero `shared/`/`core/` to `features/`/`pipeline/` imports, and every feature-to-feature edge is on the documented list.
- Queries live in `repository/` (no drizzle or `getDb` in features or pipeline), and `db.check.ts` runs the real SQL in memory.
- Lint (hooks rules) and both typechecks are green; `any` is near zero outside the scrapers; only 2 `as unknown as` in main.
- Shutdown is careful: guarded `before-quit`, telemetry flush with a cap, pool teardown, `unhandled` dialog in packaged builds.
- Pure halves are kept import-free and asserted (`scene`, `audioMix`, `srt`, `musicPlan`, `httpRange`, `modelFormat`, `stageQueue`, `cooldown`); comments record measured reasons.

## Top 10 refactors by value (status 2026-10-01: all ten done)
1. ~~D-1: abortable, killable, time-limited ffmpeg plus kill-on-quit (S-M).~~ Done.
2. ~~D-2: pass `signal` to every `llm.invoke` (S).~~ Done.
3. ~~D-3: `CancelledError` class instead of a magic string (S).~~ Done.
4. ~~D-4: checks for `run.ts` (resume/cancel/pausedAfter) with stub stages (M).~~ Done (`runStages.check`).
5. ~~D-4: check for `sweepOrphanedAssets` and `deleteAsset` on the in-memory DB (S-M).~~ Done (`storage.check`).
6. ~~D-4: `store.ts` download/resume/hash check against a local http server (M).~~ Done (`modelDownload.check`).
7. ~~D-6: give the run and model-status hooks visible error states via `useQuery` (S).~~ Done (via `reportError`).
8. ~~D-5: log the four swallow sites that turn faults into empty data (S).~~ Done.
9. ~~D-7: split `llmService.ts` (D-2 and D-4 get easier) and thin `cast/router.ts` (M).~~ Done.
10. ~~D-7/D-8: extract bbox geometry and drag hook from `RawImageBboxCanvas`, and justify or remove the 9 hook-dep disables (M).~~ Done.
