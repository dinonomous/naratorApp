# Desktop code quality and maintainability audit

Scope: `apps/desktop` (main + renderer). Read-only audit, 2026-09-30. `pnpm typecheck` and `pnpm lint` (hooks rules) both pass clean. Not repeated from `docs/audit/operations.md` (O-1..O-23).

## Verdict
Structurally healthy: the layering rules hold, errors are mostly logged, types are tight. The real gaps are **cancellation that does not reach child processes or in-flight model calls**, **no coverage of the orchestration layer**, and a few oversized renderer components.

## Known, confirmed (not re-derived)
- `NARRATION_WORDS_PER_PANEL` is unused.
- Sarvam TTS is not recorded in `llm_calls`.
- Reset text says faces are kept.
- `openrouterImage` throws "undefined".
- The music stage is disabled.

## Findings

### High
#### D-1: Cancel and quit never stop ffmpeg
- Path: `main/shared/media/ffmpeg.ts` (`runFfmpeg`, `runFfmpegCapture`, `probe*`), callers in `main/features/video/videoRender.ts`, `main/features/music/analysis.ts`.
- Issue: every `spawn()` takes no `AbortSignal`, keeps no handle, has no timeout, and is never killed. Cancellation is checked only *between* clips (`ctx.signal.aborted`). `before-quit` in `main/background.ts` tears down worker pools and telemetry, not children.
- Consequence: Cancel on a long concat or encode runs to completion, burning CPU and blocking the job slot. A hung ffmpeg hangs the stage forever. On quit, orphaned ffmpeg keeps writing into `storage/tmp`.
- Fix: add `opts.signal` to `runFfmpeg`/`runFfmpegCapture`; on abort call `proc.kill('SIGKILL')` and reject with `'cancelled'`; add a timeout. Pass `ctx.signal` from `video.ts`, `videoRender.ts`, `chapterRanges.ts`. Track live children in a Set and kill them in `before-quit`.
- Effort: S-M

#### D-2: Cancel does not abort an in-flight LLM call
- Path: `main/shared/llm/llmService.ts` (lines ~360-371, 382, 398, 478, 541, 595).
- Issue: `this.signal` is only used in `checkCancelled` and `interruptibleSleep` between attempts. `llm.invoke([...])` is never given `{ signal }`. Only Sarvam has a timeout.
- Consequence: after Cancel, a vision or narration call keeps running (and being billed) until the provider answers. A stalled provider (the "82 minutes" note in the code) blocks cancel.
- Fix: pass `{ signal: this.signal }` to every `invoke` (LangChain supports `RunnableConfig.signal`) and map `AbortError` to the `'cancelled'` error.
- Effort: S

### Medium
#### D-3: The "cancelled" sentinel is a magic string
- Path: 37 `'cancelled'` occurrences, e.g. `main/features/tts/ttsSynth.ts:211`, `main/features/narration/graph.ts:160`, `main/pipeline/run.ts`, `main/shared/llm/llmService.ts:109`.
- Issue: cancellation is `new Error('cancelled')` matched by `message ===`.
- Consequence: any wrapper that rewraps or rewords the message (or a provider error containing it) turns a cancel into a stage failure, or hides a real failure as a cancel. Silent breakage from a refactor.
- Fix: one `CancelledError` class in `shared/`, tested with `instanceof`. Effort: S

#### D-4: The orchestration and side-effect layer has no check coverage
- Path: `main/pipeline/{run,jobRunner}.ts`, `main/features/video/{video,videoRender,clipPlan}.ts`, `main/features/account/session.ts`, `main/features/models/store.ts` (download/resume/sha256), `main/shared/llm/llmService.ts` (retry, structured fallback), `main/features/tts/tts.ts`, `main/features/library/*`, `main/shared/storage/lifecycle.ts`.
- Issue: the 34 `tools/checks` cover pure helpers (planning, parsing, graphs, layout, db repos). Resume-from-stage, cancel semantics, review-stop (`pausedAfter`), the session state machine, the `.part` resume and hash-mismatch path, and orphan sweep are exercised only by hand. `stageQueue.check.ts` and `models.check.ts` (pure half only) are the only neighbours.
- Consequence: the code that decides what gets deleted, resumed or billed can regress unnoticed. This matches the "testing upgrade" already deferred by the owner.
- Fix: add checks that inject fakes: `run.ts` with stub stages (resume, cancel, pausedAfter); `sweepOrphanedAssets` against the in-memory DB; `store.ts` download with a local http server. Effort: M

#### D-5: 66 `catch` blocks and ~30 `.catch(() => {})` swallow errors, mostly benign but unaudited
- Path: cleanup `fsp.rm(...).catch(() => {})` (`video.ts`, `chapterRanges.ts`, `vision.ts`, `thumbnail*.ts`) is fine. Worth review: `main/features/cast/castMaintenance.ts:119` (`deleteAsset(...).catch(() => {})`: a failed asset delete is invisible and leaves a stray file until the sweep), `main/features/narration/narration.ts:263` (`pending.promise.catch(() => {})`), `main/shared/media/ffmpeg.ts:61` (probe failure becomes `null`, so a missing ffprobe looks like "no audio stream"), `main/shared/db/repository/castMembers.ts:44` (returns `[]` on error, so a DB error looks like "no cast").
- Consequence: real faults are reported as empty data. `probeStreams` null pushes callers onto the re-encode fallback with no log line.
- Fix: log at `warn` in those four places; keep the `rm` ones. Effort: S

#### D-6: `usePipelineRun`, `useActiveRuns` and `useModelStatus` swallow query errors
- Path: `renderer/hooks/usePipelineRun.ts:89,184`, `useActiveRuns.ts:51,64`, `useModelStatus.ts:12`.
- Issue: `.catch(() => {})`/`undefined` on IPC queries.
- Consequence: if main is wedged or the router throws, the run panel or model status just stays stale with no error state or retry. Only `assets.tsx` and toasts show errors.
- Fix: keep the last error in state and render it; a shared `useQuery` already exists (`renderer/hooks/useQuery.ts`), so move these onto it. Effort: S

#### D-7: Oversized files mixing responsibilities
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

#### D-8: 9 `eslint-disable react-hooks/exhaustive-deps` in the renderer
- Path: `NarrationView.tsx:180`, `FramingEditor.tsx:127,317`, `AccountCard.tsx:30`, `EffectsDialog.tsx:205`, `RawImageBboxCanvas.tsx:264,566`, `hooks/useQuery.ts:49`, `useAccountStatus.ts:18` (this one carries a reason; the rest do not).
- Consequence: each is a possible stale-closure bug, and `useQuery.ts`, the shared data hook, is one of them. Only the last has a reason comment.
- Fix: add a one-line reason to each or restructure with refs or `useEffectEvent`-style callbacks. Needs confirmation per site whether the stale closure is real. Effort: S-M

### Low
#### D-9: Architecture rules hold (no violations)
- Verdict: no undocumented edge found. Every `~/features/` cross import matches the known list: cast→narration, chunking→library, library→sources/tts/video, music→narration/video, narration→tts, tts→narration, video→narration/tts. `shared/` and `core/` import nothing from `features/` or `pipeline/`; `features/` never imports `pipeline/`. `narration`↔`tts` is a true cycle (documented). Two remaining lines in `catalogParse.ts` reach `../../shared/...` by relative path where `~/` is the rule (cosmetic).
- Effort: S (cosmetic)

#### D-10: `any` concentrated in scrapers
- Path: `main/features/sources/mangadex/api.ts` (about 10), `webtoons/api.ts:64`.
- Counts (`: any`/`as any`): features 12, shared 0, pipeline 0, core 0, ml 0, renderer 1. `as unknown as`: features 1, shared 1, renderer 2. Non-null `!` (rough grep): features 15, shared 5, pipeline 3, ml 2, renderer 10.
- Consequence: the risk is only at the external-JSON boundary; a MangaDex schema change would surface as `undefined` access at runtime.
- Fix: a zod schema for the MangaDex payload (zod is already a dependency). Effort: S

#### D-11: Unused dependency
- `@babel/runtime-corejs3` has no import in `main/`, `renderer/` or `tools/`; CLAUDE.md pins it deliberately because nextron's main bundle requires the v7 layout, so it is used by the build, not by source. Do NOT remove. Other dependencies were each matched at least once by name; not a full unused-export analysis (no knip run).
- Effort: none

#### D-12: Accessibility gaps in the renderer
- Path: `renderer/components/series/ChaptersSection.tsx:158` (a `div onClick` used only for `stopPropagation`; fine), `renderer/components/chapter/FaceTagMenu.tsx:109` (full-screen `div` as a click-away layer with no keyboard/Escape path; needs confirmation whether the menu handles `Escape` elsewhere).
- Verified OK: all 4 `<img>` checked have `alt`; sampled icon buttons carry `title` (`FaceGroupCard.tsx`). `title` is a weaker accessible name than `aria-label`; 26 raw `<button>`s exist outside `components/ui`, and icon-only ones should use `aria-label`.
- Fix: `aria-label` on icon-only buttons; Escape handler on the tag menu. Effort: S

#### D-13: ~52 raw `console.*` calls in main
- Path: e.g. `main/shared/llm/llmService.ts:447,510`.
- Issue: `core/logger.ts` routes console to the log file (comment says "~60 calls"), so nothing is lost, but level and scope are lost too, making the file hard to filter.
- Fix: use a scoped `log` in `shared/`. Effort: S (low value)

## Resource checks that passed
- Worker pools: `shutdownWorkerPools()` runs in `before-quit` with a re-entry guard.
- Tmp files: `initStorage` wipes `tmp/` on start; most stages `rm` their scratch in `finally`.
- Renderer subscriptions: 14 `subscribe(` sites vs 12 `unsubscribe` references. Needs confirmation on the remaining 2 (may be one-shot or handled in a shared hook).
- `void promise` is used in only 2 places, both with `.catch` or a safe tail (`stageQueue.ts:52`, `background.ts:77`).

## Done well
- Import direction is clean: zero `shared/`/`core/` to `features/`/`pipeline/` imports, and every feature-to-feature edge is on the documented list.
- Queries live in `repository/` (no drizzle or `getDb` in features or pipeline), and `db.check.ts` runs the real SQL in memory.
- Lint (hooks rules) and both typechecks are green; `any` is near zero outside the scrapers; only 2 `as unknown as` in main.
- Shutdown is careful: guarded `before-quit`, telemetry flush with a cap, pool teardown, `unhandled` dialog in packaged builds.
- Pure halves are kept import-free and asserted (`scene`, `audioMix`, `srt`, `musicPlan`, `httpRange`, `modelFormat`, `stageQueue`, `cooldown`); comments record measured reasons.

## Top 10 refactors by value
1. D-1: abortable, killable, time-limited ffmpeg plus kill-on-quit (S-M).
2. D-2: pass `signal` to every `llm.invoke` (S).
3. D-3: `CancelledError` class instead of a magic string (S).
4. D-4: checks for `run.ts` (resume/cancel/pausedAfter) with stub stages (M).
5. D-4: check for `sweepOrphanedAssets` and `deleteAsset` on the in-memory DB (S-M).
6. D-4: `store.ts` download/resume/hash check against a local http server (M).
7. D-6: give the run and model-status hooks visible error states via `useQuery` (S).
8. D-5: log the four swallow sites that turn faults into empty data (S).
9. D-7: split `llmService.ts` (D-2 and D-4 get easier) and thin `cast/router.ts` (M).
10. D-7/D-8: extract bbox geometry and drag hook from `RawImageBboxCanvas`, and justify or remove the 9 hook-dep disables (M).
