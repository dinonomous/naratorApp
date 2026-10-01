# Plan 01: Cancellation reaches ffmpeg and model calls

Fixes audit D-1, D-2 and D-3, and the ffprobe part of D-5. Today Cancel is checked only *between* units of work:
- a running ffmpeg encode runs to completion;
- an in-flight model call keeps running, and keeps being billed, until the provider answers;
- on quit, ffmpeg children are orphaned and keep writing into `storage/tmp`.

Cancellation is `new Error('cancelled')`, matched by message in 36 places.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/pipeline/jobRunner.ts` | Owns the run's `AbortController` (`startRun`, `controller.abort()` in cancel) |
| `apps/desktop/main/pipeline/run.ts` | Stage loop; returns `status: 'cancelled'` |
| `apps/desktop/main/shared/media/ffmpeg.ts` | `runFfmpeg`, `runFfmpegCapture`, `probeStreams`, `probeDuration`: bare `spawn`, no signal or timeout |
| `apps/desktop/main/features/video/{video,videoRender}.ts` | The ffmpeg callers inside a job |
| `apps/desktop/main/features/music/analysis.ts` | ffmpeg caller (tagging, not a job) |
| `apps/desktop/main/pipeline/routers/chapterRanges.ts` | Recap rebuild: a tRPC mutation with no signal (quit-kill applies only) |
| `apps/desktop/main/shared/llm/llmService.ts` | `checkCancelled`, `interruptibleSleep`, and the 5 `invoke` sites that get no signal |
| `apps/desktop/main/features/thumbnail/openrouterImage.ts` | Raw fetch with its own timeout controller |
| `apps/desktop/main/features/tts/sarvamTts.ts` | Raw fetch, already passes `signal` |
| `apps/desktop/main/main.ts` | `before-quit`: flushes telemetry and tears down the pools, but not the children |

## Design

**One cancel type, carried by the signal itself.**
- Add `main/shared/cancel.ts` with `class CancelledError extends Error` and `isCancelled(err)`, which is
  `err instanceof CancelledError`.
- Every controller that means "the user cancelled" aborts with `controller.abort(new CancelledError())`.
- The signal then carries the reason. That gives three things for free:
  - `signal.throwIfAborted()` throws our error, so it replaces every `if (signal.aborted) throw new Error('cancelled')`;
  - `fetch` rejects with `signal.reason`;
  - `interruptibleSleep` can reject with `signal.reason`.
- **A timeout is not a cancel.** `openrouterImage`'s timeout controller must stay a retryable failure, so
  `isCancelled` must never match a generic `AbortError`.
- **Map at the boundary by checking OUR signal, not the error's shape.** A provider SDK may reject with its own
  `Error('Aborted')` regardless of the reason. So in `llmService` and `ffmpeg.ts`:
  `catch (err) { if (signal?.aborted) throw signal.reason; throw err }`.
- `'cancelled'` as a **status value** stays: `RunStatusValue`, `run.ts` `status`, the `jobs.status` enum and
  `OAuthError('cancelled')`. Only the thrown error changes.

**ffmpeg: abortable, time-limited, killed on quit.**
- `runFfmpeg(args, opts?: { signal?, timeoutMs? })`, and the same for `runFfmpegCapture`.
- On abort: `proc.kill('SIGKILL')`, then reject with `signal.reason`.
- On timeout: kill, then reject with a normal `Error('ffmpeg timed out after …')` (a failure, not a cancel).
- The probes get a short fixed timeout, no signal. They are sub-second, and the timeout stops a hung ffprobe on
  a sleeping network drive.
- A module-level `Set<ChildProcess>` holds the live children, with `killAllFfmpeg()` exported.
  `main.ts` `before-quit` calls it synchronously, before the async teardown.
- On Windows, `SIGKILL` maps to `TerminateProcess`, which is fine: ffmpeg is spawned directly, not through a shell.

## Stages

| Stage | Scope | Done means |
|---|---|---|
| C1 | `CancelledError` + controllers abort with it + replace all 36 sites | `rg "'cancelled'" main` lists only status values and `OAuthError`; the new `cancel.check.ts` passes; typecheck, check and lint are green |
| C2 | ffmpeg signal, timeout, child registry, quit-kill; ffprobe failure logs `warn` | the new `ffmpeg.check.ts` (fail-before) passes; the packaged app quits with no ffmpeg left running |
| C3 | LLM `invoke` gets the signal; abort is mapped at the boundary | the new `llmAbort.check.ts` (fail-before) passes; no paid call was made |

C1 must land first: C2 and C3 throw `signal.reason` and test with `isCancelled`.

### C1: one cancel type

- **Scope:**
  - add `shared/cancel.ts`;
  - `jobRunner.ts` aborts with `new CancelledError()`;
  - replace every `throw new Error('cancelled')` with `signal.throwIfAborted()`, or with `throw new CancelledError()`
    where no signal is in scope;
  - replace every `err.message === 'cancelled'` with `isCancelled(err)`;
  - `interruptibleSleep` rejects with `signal.reason ?? new CancelledError()`.
- **Also find:** every `new AbortController()` in `main/`. At the time of writing they are jobRunner, run.ts's
  fallback, `session.ts` `loginController` (OAuth: leave it alone), the two never-aborted ones in
  `cast/router.ts`, and `openrouterImage.ts` (a timeout: must NOT use `CancelledError`). Report any others.
- **Not in scope:**
  - making the one-off tRPC mutations cancellable (`cast/router.ts`, recap rebuild);
  - changing any status value, DB enum or UI text.
- **Test:** `tools/checks/cancel.check.ts` asserts that:
  - an aborted controller's `signal.throwIfAborted()` throws something `isCancelled` accepts;
  - a plain `Error('cancelled')` and a DOMException `AbortError` are NOT cancels;
  - `interruptibleSleep` (export it if needed) rejects with a cancel within 50 ms of abort.
- **Verify:**
  - grep for leftover message matches;
  - read `vision/graph.ts` `isCancel` and `narration/graph.ts`: their retry-once logic must still rethrow a
    cancel and still retry a real failure.

### C2: ffmpeg

- **Scope:**
  - `ffmpeg.ts` as designed;
  - pass `ctx.signal` through `video.ts` → every `videoRender.ts` function that spawns;
  - `killAllFfmpeg()` in `before-quit`;
  - a `log.warn` when `probeStreams` or `probeDuration` fails because ffprobe could not start (D-5: a missing
    ffprobe currently reads as "no audio stream").
- **Timeout value:**
  - take the longest real invocation from the user's `main.log` if one is there (grep the render timings), else use 60 min;
  - put it in `core/config.ts` as `FFMPEG_TIMEOUT_MS`, with a `ponytail:` comment saying it is a wall-clock
    ceiling and naming the upgrade path (an idle timeout on `-progress`).
- **Also check:** `puppeteer` in `features/sources/puppeteer/*.ts` closes its browser in `finally` (it does today
  at line ~160). Report any other `spawn`/`exec` in `main/`.
- **Not in scope:** hardware encoding, render concurrency, or making the recap rebuild cancellable.
- **Test (fail-before):** `tools/checks/ffmpeg.check.ts`.
  - Point `FFMPEG_PATH` at `process.execPath` with args that make Node sleep, e.g. `runFfmpeg(['-e', 'setTimeout(()=>{}, 60000)'])`.
    `ffmpeg.ts` takes the binary from the env, and the check needs no real ffmpeg.
  - Assert that abort rejects with a cancel within 500 ms, and that the child's pid is gone
    (`process.kill(pid, 0)` throws).
  - Assert that the timeout path rejects with a non-cancel.
  - Assert that `killAllFfmpeg()` kills a running child.
  - Run it against the old `ffmpeg.ts` first: the report must show it failing, i.e. hanging until a guard
    timeout in the check.
- **Verify by hand:**
  - build and boot the packaged app;
  - start a video stage on an already-voiced chapter (no paid calls: tts and video only re-synthesize locally
    with Kokoro), and quit mid-render;
  - `pgrep -a ffmpeg` must be empty within a second.
  - If no voiced chapter exists locally, say so rather than running tts on a paid provider.

### C3: model calls

- **Scope:**
  - `llmService.ts`: pass `{ signal: this.signal }` as the RunnableConfig to all 5 `invoke` calls (lines ~382,
    398, 478, 541, 595), including `structuredLlm.invoke` and the schema-in-prompt fallback path;
  - map at the boundary as designed;
  - `openrouterImage.ts`: make its user-abort path reject with `signal.reason`, and keep its timeout a failure.
- **Library facts to resolve against the installed version and report:**
  - that `@langchain/core`'s `RunnableConfig.signal` is honoured by `ChatOpenAI` (OpenRouter and Sarvam through
    `baseURL`) and by `ChatGoogleGenerativeAI` in the installed versions. Read the `node_modules` source: find
    where each passes `signal` into its fetch or SDK call;
  - what each rejects with on abort;
  - that `withStructuredOutput(...).invoke(msg, { signal })` forwards the signal.
  - If one provider ignores the signal, stop and report. Do not wrap it in a `Promise.race`, which would stop
    waiting while the call keeps billing.
- **Not in scope:** splitting `llmService.ts` (that is plan 07), or retry policy changes.
- **Test (fail-before):** `tools/checks/llmAbort.check.ts`.
  - It must not import `llmService.ts` if that drags in electron (`shared/settings/secrets.ts`). In that case,
    extract the boundary mapping into a pure helper and test that, plus a LangChain fake chat model that waits on
    `options.signal`. Check `@langchain/core/utils/testing` for `FakeListChatModel` and its `sleep` option.
  - Assert that `invoke` with a signal aborted mid-call rejects within 200 ms, and that the helper turns it into
    a cancel.
- **Verify:** no network in the check (grep it for `fetch` and for real model classes). Then read every `invoke`
  site in the diff.

## Traps

- Nothing may read `err.message` to detect a cancel after C1. `vision/graph.ts` holds and retries failed
  batches: a cancel that looks like a failure gets retried after the user pressed Stop.
- `before-quit` has a re-entry guard (see the comment in `main.ts`). The kill must sit inside that guarded
  block, and must not add a second `before-quit` handler (a known past bug: pools were destroyed twice).
- Don't edit `main/` while the user's `pnpm dev` runs: a save restarts Electron and kills their run. The agent
  checks with `pgrep`.

## Docs to update

- `docs/desktop/pipeline.md`: the cancellation section.
- `docs/desktop/configuration.md`: `FFMPEG_TIMEOUT_MS`.
- `CLAUDE.md`, only if a new `shared/` module needs a line in the layout tree (`shared/cancel.ts`).
