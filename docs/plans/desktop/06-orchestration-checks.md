# Plan 06: Checks for the orchestration layer

Fixes audit D-4. The 34 `tools/checks` scripts cover the pure helpers well, but the code that decides what gets
**resumed, deleted, downloaded or billed** is exercised only by hand:
- the pipeline loop (resume, cancel, review stops);
- the orphan sweep;
- the model download (resume, hash mismatch);
- the account session.

This plan stays inside the desktop's current convention: plain `assert` scripts under `tools/checks/`, run by
`pnpm check`, with no framework, no electron, no live DB or model. **Every stage loads the `add-check-script`
skill first.** It covers how imports resolve and what a check may reach. The broader "testing upgrade" the user
deferred (memory: `testing-upgrade-planned`) is a separate decision. This plan neither starts nor pre-empts it.

## Key files

| Path | Role | Why it can't be checked today |
|---|---|---|
| `apps/desktop/main/pipeline/run.ts` | `runChapterPipeline`: STAGE_ORDER, resume, `pausedAfter`, cancel | Imports every stage module, which reaches electron |
| `apps/desktop/main/pipeline/jobRunner.ts` | Job lifecycle, one run per chapter, cancel | Imports `run.ts` and `chunk.ts` |
| `apps/desktop/main/shared/storage/lifecycle.ts` | `initStorage`, `sweepOrphanedAssets`, `replaceAsset`, `detachAsset` | `paths.ts` imports `electron` and `electron-store` |
| `apps/desktop/main/features/models/store.ts` | Manifest, `.part` + Range resume, sha256, rename, prune | Imports electron `app`, `../account/session` |
| `apps/desktop/main/features/account/session.ts` | Session state machine, single-flight refresh, gates | Imports electron `app` and `safeStorage` (via `shared/settings/secrets`) |
| `apps/desktop/main/shared/llm/llmService.ts` | Retry, cooldown, structured output, the schema-in-prompt fallback | Resolves settings and keys from the DB and safeStorage when constructed |
| `apps/desktop/tools/checks/{db,stageQueue,models,telemetry}.check.ts` | The nearest existing patterns: in-memory DB via `setDb`, pure halves | none (they run today) |

## The seam rule

Every stage makes the **smallest seam** that lets the real logic run under plain node, following patterns the
repo already uses:
- `setDb` in `connection.ts`;
- `setAccountGate` and `setModelSource`, injected from `main.ts`.

The seam is one of:
- a setter;
- an argument with the real value as its default;
- a loop moved into its own electron-free file that the old entry point calls.

No mocking library, and no interface with one implementation. The production wiring must stay byte-for-byte
equivalent in behaviour. The reviewer diffs the call paths.

## Stages

| Stage | Scope | Done means |
|---|---|---|
| T1 | Pipeline loop: resume, cancel, `pausedAfter`, failure | `pipelineRun.check.ts` passes; the reviewer confirms `run.ts` still wires the same handlers in the same order |
| T2 | Storage lifecycle: sweep, `deleteAsset`, `detachAsset`, origin rules | `storageLifecycle.check.ts` passes against an in-memory DB and a tmp storage root |
| T3 | Model download: resume, hash mismatch, 416, prune | `modelStore.check.ts` passes against a local `http.createServer` |
| T4 | Account session state machine | `session.check.ts` passes; the "offline blip must not kill a running stage" case is covered |
| T5 | LLM retry, cooldown and structured fallback | `llmRetry.check.ts` passes with fake models; it needs plan 07 M1's split of `llmService.ts`, or does that split itself |
| T6 | CI: `check` on Windows for PRs touching `apps/desktop/main/**` | a `windows-latest` job runs `pnpm -C apps/desktop check`; the first run is green (or its failures are reported as real findings) |

Each check must be **run against a deliberately broken version once** (e.g. flip the resume index, skip the
hash compare), and the report must show it failing. A check that can't fail proves nothing.

### T1: pipeline loop

- **Seam:** move the stage loop out of `run.ts` into `pipeline/runLoop.ts`. It takes `{ order, handlers,
  reviewAfter, jobs, signal, onStageEvent, fromStage }`, where `jobs` holds the few repository calls it
  makes. `run.ts` keeps its signature and passes the real handlers and repo. `withUsageScope` and telemetry
  `track` come in as arguments too, if they drag electron in.
- **Cases:**
  - a fresh run calls every stage in `STAGE_ORDER` order;
  - `fromStage` resumes at that stage and skips the earlier ones;
  - a `REVIEW_AFTER` stage stops the run with `pausedAfter` set, and the next run resumes at the following stage;
  - a stage that throws gives `status: 'failed'` naming that stage, and later stages don't run;
  - abort during a stage gives `status: 'cancelled'`. After plan 01 that is a `CancelledError`; this check must
    also fail if a cancel is reported as a failure;
  - the `stageQueue` continuity stages still serialise across two chapters. Reuse `stageQueue.check.ts`'s
    approach, and don't duplicate it.
- **Not in scope:** real stages or jobRunner's tRPC wiring.

### T2: storage lifecycle

- **Seam:** a `setStorageRoot(dir)` in `paths.ts`, or lazy `electron` and `electron-store` access so the module
  can load without them. The real root still comes from electron-store at startup.
- **Cases** (in-memory DB via `setDb` and migrations, as `db.check.ts` does, plus a tmp dir):
  - a `generated` asset with no references is swept, and its file is deleted;
  - an `import` asset with no references survives;
  - an asset referenced from each FK column in `assetUsage.ts` survives;
  - **the sweep's column set equals `assetUsage.ts`'s** (`db.check.ts` pins part of this; extend it, don't
    duplicate it);
  - `deleteAsset` of a measured music track clears `music_analysis` first (the FK note in CLAUDE.md);
  - `detachAsset` deletes bytes only for `generated`;
  - `initStorage` wipes `tmp/`.

### T3: model download

- **Seam:** `store.ts` takes its models dir and its fetch through `initModelStore({ dir, fetch })`, with the
  defaults being today's `app.getPath` and `apiFetch`. The pure half is already in `layout.ts`.
- **Server:** `http.createServer` on port 0 serves a manifest and a blob, with switches for: honouring Range,
  answering 416, serving a corrupt byte, dropping the connection mid-body.
- **Cases:**
  - a fresh download ends `ready`, with the file at `<name>/<version>/` and no `.part` left;
  - an interrupted download resumes with `Range: bytes=<part size>-` and the final sha256 matches;
  - a `.part` at or past the full size is discarded and restarted (the 416 loop the code comments on);
  - a sha256 mismatch deletes the file and reports an error, never `ready`;
  - an existing matching file is not re-downloaded;
  - prune runs only on the first manifest of the process (memory: `model-delivery-plan` traps);
  - after plan 03 E5, a foreign-origin URL never receives `Authorization`.

### T4: account session

- **Seam:** inject `{ seal, open }` for secrets and a clock, or extract the transition logic into an
  electron-free `sessionState.ts`. Whichever is smaller.
- **Cases:**
  - restore with no refresh token gives `signed_out`;
  - restore with a valid one gives `signed_in`;
  - two concurrent `getAccessToken()` calls on an expired token make **one** refresh call;
  - refresh token rotation is persisted;
  - a refresh that fails with a network error gives `offline`, which must **not** fail an in-flight
    `requireAccountForPaidCall` for a run that started signed in (the auth-build trap in delegate-stage);
  - a 401 on refresh gives `signed_out` and clears the stored token;
  - auth OFF (dev) passes both gates.

### T5: LLM retry and structured output

- **Order:** after plan 07 M1 splits `llmService.ts` into providers, retry and structured, since that split
  exists partly to make this testable. If M1 hasn't happened, this stage does the minimal part of the split
  itself and reports it.
- Use fakes from `@langchain/core/utils/testing`, or a tiny `BaseChatModel` subclass. **No network.**
- **Cases:**
  - a 429 waits and retries within `RATE_LIMIT_RETRIES`, and shares the cooldown with a second caller
    (`cooldown.check.ts` covers the pure half);
  - a zod-invalid structured result retries, with the violation message included;
  - an empty-but-valid result gets `EMPTY_RESULT_VIOLATION`;
  - a model without tool calling takes the schema-in-prompt path;
  - Sarvam's `content: null` surfaces as the schema-ignored failure;
  - cancel mid-retry-wait rejects as a cancel (plan 01).

### T6: Windows check in CI

- Add a `desktop-windows` job to `ci.yml`: `windows-latest`, `pnpm install --frozen-lockfile`, then `pnpm -C
  apps/desktop check`.
  - Limit it to PRs and pushes that touch `apps/desktop/main/**` or `apps/desktop/tools/checks/**`, with
    workflow-level `paths` in a separate workflow file. `ci.yml` jobs can't filter by path without a new action.
- Path-separator and line-ending bugs in the checks themselves are real findings. Report them, and fix them if
  they are in the check; stop and report if they are in `main/`.

## Later (not staged)

A **stubbed-LLM golden chapter**: one small chapter run through the real stages with fake model responses
recorded once, asserting the DB rows and a rendered video's duration. It would cover the pipeline end to end
offline. It is large and belongs with the user's testing upgrade decision.

## Docs to update

- `docs/desktop/testing.md`: the new checks and the seam rule.
- `CLAUDE.md`, only if a seam moves a file listed in its layout tree (`pipeline/runLoop.ts`).
