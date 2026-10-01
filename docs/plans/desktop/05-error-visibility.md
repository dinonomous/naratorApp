# Plan 05: Crash and error visibility

Fixes audit O-12 (desktop crash handling stays local and silent), D-5 (swallowed errors that turn faults into
empty data) and D-6 (renderer hooks that swallow query errors). The goal is that a beta tester's bug report
arrives with something to diagnose, and that a broken backend is visible instead of looking like an empty app.

It doesn't block the first release, but it should land before the first invites go out: beta testers are the
people it serves.

**Remote error tracking (Sentry) is not in this plan.** The privacy page and `telemetryEvents.ts` promise that
only counts, models and durations leave the machine. Crash reports would carry stack traces and paths, so
adding them is the user's call. Everything here stays on the machine until the user chooses to send it.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/main.ts` | `unhandled({ showDialog: app.isPackaged })`; the startup `try/catch` only logs `backend initialization failed`, and the window opens anyway |
| `apps/desktop/main/core/logger.ts` | electron-log file + console; console calls are routed to the file |
| `apps/desktop/main/trpc/system.ts` | `system.info` (`paths.logFile`), `system.openPath` (enum targets) |
| `apps/desktop/main/features/cast/castMaintenance.ts` | `deleteAsset(...).catch(() => {})` (D-5) |
| `apps/desktop/main/features/narration/narration.ts` | `pending.promise.catch(() => {})` (D-5; likely intentional) |
| `apps/desktop/main/shared/db/repository/castMembers.ts` | Returns `[]` on error, so a DB error reads as "no cast" (D-5) |
| `apps/desktop/renderer/hooks/{usePipelineRun,useActiveRuns,useModelStatus}.ts` | `.catch(() => {})` on IPC queries (D-6) |
| `apps/desktop/renderer/hooks/useQuery.ts` | The shared data hook these should use |

The ffprobe swallow (`ffmpeg.ts` probes returning `null` silently) is fixed in plan 01 C2, not here.

## Stages

| Stage | Scope | Done means |
|---|---|---|
| V1 | Native crash dumps, process-gone handlers, and a visible backend failure | a forced renderer crash reloads once and logs; a forced startup failure shows an error screen, not an empty app; smoke still green |
| V2 | "Copy diagnostics" | `diagnostics.check.ts` proves redaction (fail-before on a sample with a home path and a bearer string); the button copies a report with no key, token, email or home path |
| V3 | The D-5 swallow sites | each of the listed sites either logs `warn` with context or carries a one-line reason comment; nothing else changes behaviour |
| V4 | The D-6 renderer hooks | each hook exposes `error`, and its component renders it with a retry; the CDP check below passes |

### V1: crashes and startup failure

- **`crashReporter.start({ uploadToServer: false })`**:
  - call it first thing in `main.ts`, before `app.whenReady()` (Electron requires it early);
  - dumps land in `app.getPath('crashDumps')`;
  - log that path at startup;
  - add it to `system.openPath`'s enum as `crashDumps`.
- **`webContents.on('render-process-gone')`** (`core/window.ts`):
  - log `details.reason` and `exitCode`;
  - if the reason is not `clean-exit`, reload once;
  - a second crash within 60 s loads a static error page instead of looping. Use a `data:` URL, or a page in
    the renderer export (check it works under the plan 03 CSP).
- **`app.on('child-process-gone')`:** log the type (GPU, utility) and reason. No recovery; Chromium handles the
  GPU process itself.
- **Backend failure visible:**
  - keep the caught startup error in a module variable (`core/startupState.ts`, import-free);
  - `system.health` returns `{ ok: false, error: <message> }`;
  - the renderer's `_app` checks it once, and on failure renders a full-page error: the message, "Open log",
    "Copy diagnostics" (V2), and "Quit";
  - today the app opens into a backend that throws on every call.
  - The plan 02 smoke already fails on this state, so V1 must not break the smoke contract. The smoke reads the
    same variable.
- **Tests:**
  - an import-free check for the "reload once, then give up" decision (a pure function of the crash timestamps);
  - **by hand in dev:**
    - `window.trpc` can't crash the renderer, but `webContents.forcefullyCrashRenderer()` from a dev-only
      `system.debugCrash` procedure can. Gate that procedure on `!app.isPackaged`, and grep that it is
      absent from the packaged tRPC surface;
    - for the startup failure, temporarily point the migrations folder at an empty dir, see the error screen,
      then revert.

### V2: "Copy diagnostics"

- **`system.diagnostics` (mutation) returns text:**
  - app version, Electron, OS and arch;
  - account state (`signed_in` / `signed_out` / `offline`), **without** the email;
  - the model store status per model, without keys (the status type already has no key field);
  - active runs (series slug, chapter, stage);
  - the last 200 log lines.
- **Redaction** is a pure, import-free `redactDiagnostics(text, { home, userData })`:
  - replace the home dir with `~` and userData with `<userData>`;
  - mask anything shaped like `Bearer …`, `sk-…`, `AIza…` and long hex or base64 tokens.
  - The audit found no token in the logs. Redact anyway, because a future log line could add one.
- **Renderer:**
  - a "Copy diagnostics" button in Settings (next to where the log path is shown) and on the V1 error screen;
  - use `navigator.clipboard.writeText`, and show a toast with success or the failure.
- **Test (fail-before):** `tools/checks/diagnostics.check.ts` feeds sample log lines containing
  `/home/<user>/…`, a Windows `C:\Users\<user>\…` path, `Authorization: Bearer abc.def.ghi` and an `sk-or-…` key.
  It asserts none survive, and that the lines stay readable.

### V3: swallowed errors (D-5)

- `castMaintenance.ts` `deleteAsset(...).catch(() => {})`: log `warn` with the asset id. The startup sweep still
  reclaims the file; the log line says why it lingered.
- `castMembers.ts` returning `[]` on error: **rethrow**. A DB error is not "no cast". Check every caller handles a
  throw (tRPC turns it into an error the UI can show; the pipeline stage fails, which is right).
- `narration.ts` `pending.promise.catch(() => {})`: read it first. If it only prevents an unhandled rejection on
  a promise awaited elsewhere, keep it and add a one-line reason comment.
- Leave the `fsp.rm(...).catch(() => {})` cleanups alone (the audit agrees).
- **Not in scope:** the ~52 raw `console.*` calls (D-13, plan 07).

### V4: renderer query errors (D-6)

- Move `usePipelineRun`, `useActiveRuns` and `useModelStatus` onto `useQuery`, or give them the same `error`
  shape if a subscription makes `useQuery` a poor fit.
  - Keep each hook's return type additive (`error` added), so callers don't break.
  - `useQuery.ts` itself has an `exhaustive-deps` disable (D-8). Don't touch it here; plan 07 M2 owns it.
- Render the error where the data would be: the run panel, the activity page, and the model status/download dialog.
  - one line in `text-destructive` plus a `secondary` "Retry" pill;
  - follow the design language; the loading state stays a skeleton.
- **Verify in dev over CDP** (see the memory note on CDP: pick the target by url, `unset ELECTRON_RUN_AS_NODE`):
  - make one of the queries throw (a temporary `throw` in its main-side procedure, reverted after), load the
    page, and assert the error text and the retry button are in the DOM;
  - take a screenshot for the report;
  - revert the throw and confirm retry recovers.

## Docs to update

- `docs/desktop/architecture.md` (or `account-and-telemetry.md`, whichever covers startup): crash dumps, the
  error screen, diagnostics.
- `docs/desktop/renderer.md`: the query-error convention (every data hook exposes `error`).
