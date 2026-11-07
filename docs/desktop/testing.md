# Testing

How the desktop app is verified: the `apps/desktop/tools/checks/*.check.ts` assert-script convention, the typecheck/check/lint commands, and headless UI verification over the Chrome DevTools Protocol.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/tools/checks/*.check.ts` | Standalone assert scripts (the desktop's test convention) |
| `apps/desktop/tools/checks/tsconfig.json` | Compiles checks to CommonJS in `node_modules/.cache/checks/` |
| `apps/desktop/package.json` | `typecheck`, `check`, `lint` scripts |
| `apps/desktop/eslint.config.mjs` | ESLint config for `renderer/` (react-hooks rules only) |
| `apps/desktop/tools/checks/ttsPunct.check.mjs` | A plain-ESM check (phonemizer cannot be `require`d); `pnpm check` runs it last |
| `apps/desktop/tools/evals/`, `apps/desktop/tools/scripts/`, `apps/desktop/tools/baselines/` | Model/prompt evals and A/B baselines (not part of `pnpm check`) |
| `.github/workflows/ci.yml` | Runs `typecheck`, `check`, `lint` for the desktop on every PR and push to main |
| `.claude/skills/add-check-script/SKILL.md` | The convention as a skill |

## Commands

| Command | Does |
|---|---|
| `pnpm typecheck` | `tsc --noEmit` for main **and** `tsc --noEmit -p renderer/tsconfig.json`. The only thing that catches main-process type errors (`pnpm build` does not) |
| `pnpm check` | Compiles `apps/desktop/tools/checks/tsconfig.json`, then runs every compiled `*.check.js` under plain node, stopping at the first failure |
| `pnpm lint` | ESLint on `renderer/`, enabling only the react-hooks rules (`rules-of-hooks`, `exhaustive-deps`) |
| `pnpm db:generate` | Not a test, but run after a schema change; `db.check.ts` then exercises the new migration |

Run from the repo root (they delegate to `apps/desktop`) or with `pnpm -C apps/desktop <script>`. A Claude Code `PostToolUse` hook also runs `pnpm typecheck` after edits to `apps/desktop/{main,renderer}` (about 9 s, in the background).

The other apps use real frameworks: `apps/api` uses vitest with pool-workers against a real local D1; `apps/web` uses Playwright (boots api and web itself). The desktop has no Jest/Vitest by design.

## The `*.check.ts` convention

Scripts live in `apps/desktop/tools/checks/`, not beside the code they test. They are `assert` scripts that print `<name>.check.ts OK` and exit non-zero on failure. Constraints:

- Import into `main/` by **relative path** (`../../main/features/...`), never `~/`. They run under plain `tsc` + `node` with no bundler.
- Everything they transitively reach must **not import electron, touch a live DB, or call a live model**. This is why so many modules are deliberately import-free or take dependencies as parameters (`ml/inferenceQueue.ts`, `shared/db/connection.ts`, `features/models/layout.ts`, ...).
- No API quota, no Electron, no network. Model calls are stubbed (graph checks) and HTTP is replaced by a throwaway local server (`pkce.check.ts`).
- Pin what fails **silently**: a wrong join returns wrong rows, an off-by-one crop still looks like a crop. Behaviour, not prompt wording (`narration.check.ts` says so in its header: prompt-text tripwires were dropped because they only made editing a prompt break the tests).
- The real-SQL check: `db.check.ts` opens an in-memory better-sqlite3, applies the **real** migrations from `drizzle/`, and points the real repositories at it via `setDb` (possible because repositories import `./connection`, not `./index`).
- `apps/desktop/tools/checks/noStrayJs.check.ts` also guards the tree: it fails if a compiled `.js` sits under `main/` (it shadows its `.ts` in webpack) and if any file under `main/` imports `@/` (the renderer alias).

### What each check covers

| Check | Covers |
|---|---|
| `audioMix` | Audio mix filter graph shape and the preview's windowing (`layersAt`) |
| `bboxGeometry` | The editor's box drag math: a move keeps size, a corner resize moves only its edges, nothing leaves the image |
| `cachePolicy` | Derived-cache eviction: idle files go first, then least-recently-used until under the ceiling |
| `callTrace` | `NARATOR_TRACE_LLM` lines: images shrink to a size, a line lands in its chapter's file |
| `cancel` | A user Stop is recognised as a cancel by type, a timeout or a plain `Error('cancelled')` is not |
| `castBox` | Normalized box to panel-box mapping for auto cast enrollment |
| `castScoring` | Identity triage constants, CSLS hub correction, the chapter check, consensus naming, the tag picker's ranking (`rankMembers`) |
| `chapterImage` | Strip seams, resize fidelity, the 64 MiB budget, the bounded decode cache, legacy band reads |
| `chapterImageImport` | Atomic imports: a bad, cancelled or refused replacement never loses the old source or its work |
| `chapterReaders` | Offline tools read segmented chapters, not only legacy single-image ones |
| `cooldown` | Shared 429 window; a shorter later hint never shortens it |
| `db` | Real repository SQL on an in-memory DB with real migrations; asset-usage vs sweep parity; tag deletes; encoder-swap staleness; every kind of face-data write moves the face index's version |
| `faceGroups` | Average-linkage face grouping (order independence, no chaining, the same-panel cannot-link) |
| `faceVector` | Blob round-trip and count-neutral centroid math |
| `ffmpeg` | Stop kills the child, a hang is bounded, quit kills stragglers; Settings → Performance: the app-wide slot cap, a Stop while queued for a slot, each mode's OS priority, the mode table |
| `framePick` | The frame model's answer: most confident box, clamped and rounded; nothing usable = null |
| `framing` | castId's auto-frame rule on synthetic panels: margins, frame lines, faces, bubbles, preset ratios |
| `graph` | Narration graph wiring with a stubbed LLM (narrate/tag phases), segment coverage, repeated openings |
| `httpRange` | Media server Range parsing |
| `imageEncoding` | Vision panel geometry: width-capped, aspect backstop |
| `inferenceQueue` | GPU inference serialization; a failed run does not stall the queue |
| `introGraph` | The intro graph with a stub model: every panel read, the chosen scene in full, one revise with the reasons |
| `introScript` | Intro script rules: part order, limits, panels outside the range, the required rewind line |
| `jsonExtract` | Extracting/validating JSON from chatty replies |
| `lamaInpaint` | LaMa windowing with a stub model: what is repainted, what the model sees, how many passes |
| `llmRetry` | The transport retry loop and structured-output fallbacks with a stub model |
| `logSummary` | Secrets never reach the log; one call stays one line |
| `modelCatalog` | Provider model-list parsing and slot fit (fixtures from live replies) |
| `modelDownload` | Model download bytes against a local server: resume, checksum, stale parts, a server ignoring Range |
| `modelFormat` | `.enc` round trip; GCM rejects a flipped byte, wrong key/AAD, bad magic |
| `models` | Model store pure logic: numeric version compare, layout, prune rule |
| `musicAnalysis` | Parsing ffmpeg's interleaved analysis output (real captured sample) |
| `musicPlan` | Cue merging, absorption, looping, gain from loudness |
| `nameTags` | Name-tag parsing and rendering (`tags.ts`) |
| `narration` | Narration behaviour checks (merged from the old warmth/riot scripts) |
| `noStrayJs` | No compiled `.js` in `main/`; `main/` never imports `@/` |
| `outroPrompt` | The end-credits line's prompt and the creator's direction |
| `panelAnnotate` | Face-tag overlay legibility invariants |
| `panelCombine` | The panel detector's decode and cross-window combine |
| `panelImage` | Crop coordinates across strip seams; a source replacement invalidates derived pictures |
| `panelLayout` | Vision batch layout: each image directly behind its own label |
| `pickPanels` | Chunk stage's cross-window combine, on real detections |
| `pkce` | RFC 7636 vector; `startLoopbackLogin` end to end with stubs |
| `rawImage` | Raw-pixel crop and CHW packing helpers |
| `reasoning` | What thinking "off" sends to OpenRouter, and the step-down per model |
| `remoteCall` | The online-vendor transport against a fake vendor: retries, `Retry-After`, the shared 429 cooldown, errors, ledger rows |
| `resolveGroups` | Cast resolve state building and reconcile |
| `rfdetrDecode` | The facebubble head decode against the Python contract |
| `runStages` | The orchestration loop with stub stages: resume, review stops, name-question pauses, optional stages, failure, cancel |
| `sarvamTts` | Sarvam WAV decode and text splitting (not the HTTP call) |
| `scene` | The two clip renderers (ffmpeg expressions vs sampler) agree frame for frame |
| `sourceFactory` | Source routing: a new adapter cannot fall through to Puppeteer; MangaDex chapter UUIDs |
| `sourcesHttp` | The scrapers' GET: MangaDex params, statuses vs dead sockets; 4 requests per host at once, a 429 pausing the whole host for its `Retry-After`, an absurd `Retry-After` thrown at once, a 503 retried 3 times |
| `speakers` | Speaker labels finding their boxes again after a re-detection (dev-only tool) |
| `srt` | The SubRip format: timestamps, offsets, the .srt text |
| `cues` | Subtitle cues: line limits, none crossing a panel, monotonic times, estimated fallback |
| `ctcAlign` | CTC alignment on synthetic log-probs (known path) |
| `alignFeatures` | The aligner's resampler and mel front end |
| `language` | The language registry: the English spec and the splitter |
| `stageQueue` | Cross-chapter stage serialization; a failed chapter does not wedge the queue |
| `storage` | What decides which files get deleted: the orphan sweep and `deleteAsset`, on real files |
| `telemetry` | The `llm_calls` allowlist mapping and error classification |
| `textMask` | Which pixels text removal paints: boxed text, the rescue rule, strokes, growth cap, faces |
| `textOnly` | The text-only gate and the OCR decode (CTC, unclip, line merging, reading order) |
| `thumbnailGraph` | Thumbnail graph routing with stubbed models/loaders |
| `thumbnailPrompt` | Thumbnail prompt assembly (digest samples across a chapter, etc.) |
| `updates` | Unsigned macOS never downloads; "Restart to update" never quits mid-run |
| `visionGraph` | Vision fan-out: concurrency cap, out-of-order completion, context, retry-after-fan-out |
| `visionPrompt` | Content pins for the vision system prompt |
| `voiceProfile` | The default voice profile reproduces the old hardcoded pacing; normalization and keys |
| `watermark` | Watermark settings: defaults, clamping, placement |

`ttsPunct.check.mjs` checks the Kokoro punctuation split with the real phonemizer. It is plain ESM, so `pnpm check` runs it after the compiled checks.

To add one, follow `.claude/skills/add-check-script`.

## Evals (not tests)

`apps/desktop/tools/evals/` (`pnpm eval:grouping`, `eval:grouping-sweep`, `eval:identify`, `eval:labels`, `eval:facebubble-parity`, `eval:facebubble`, `eval:framing`, `eval:cast-naming`, `eval:align-timing` (needs `KOKORO_DUR_MODEL`; never run two model evals at once, memory), `eval:panel-parity`, `eval:chunk`, the face bench `bench:*` including `bench:variants`; they read a COPY of `app.db`, never the live file), `apps/desktop/tools/scripts/*.mjs` and `apps/desktop/tools/baselines/*.json` measure model or prompt quality. Provider/model choice is a Settings row, so an A/B is: capture a baseline (`node tools/scripts/baseline.mjs "<userData dir>" <chapterId> tools/baselines/before.json`), point the slot at the other model, re-run the chapter, capture again, and `--compare`. These spend real API quota; do not run pipeline stages just to verify a change.

## Headless UI verification (CDP)

For main-to-renderer IPC, DB round-trips and UI rendering without a person clicking. Recipe (from hard-won experience in this repo):

1. **`unset ELECTRON_RUN_AS_NODE ELECTRON_NO_ATTACH_CONSOLE`** before launching. If `ELECTRON_RUN_AS_NODE=1` is set (it can be in a sandbox shell) the Electron binary runs as plain Node, `require('electron').app` is `undefined`, and no window or CDP target ever appears.
2. `pnpm dev` serves the renderer on `:8888` and Electron's DevTools protocol on `:5858`. Poll `http://localhost:5858/json`, connect to the target's `webSocketDebuggerUrl`, and use `Runtime.evaluate` with `awaitPromise: true, returnByValue: true`. Node 24 has a global `WebSocket`, so no CDP library is needed.
3. **Pick the target by URL**: `t.url.startsWith('http://localhost:8888')`, never by `type: 'page'` alone. DevTools auto-opens in dev and is itself a `page` target; navigating it kills the whole app with SIGTRAP (and `Page.captureScreenshot` hangs).
4. Call `window.trpc.*` directly (dev-only handle set by `getTrpc()`), or dispatch real clicks (`el.click()` triggers React `onClick`) and read back computed styles and geometry.
5. Screenshots: `Page.captureScreenshot` after `Emulation.setDeviceMetricsOverride` (the real window is ~940 px wide, too narrow for the multi-column layouts). Collect `Runtime.consoleAPICalled` and `Runtime.exceptionThrown` in the same session. The only expected console noise is Electron's dev-mode CSP warning.
6. **Teardown**: `pkill -f 'electron/dist/electron'` inside a Bash call kills that Bash (the pattern is in its own command line). Find PIDs with a bracketed pattern that cannot self-match (`pgrep -af "[n]extron|[e]lectron/dist"`) and `kill` them explicitly. Kill the next-server **by port** (`ss -ltnp | grep :8888`); a leftover one survives the electron kill and causes `EADDRINUSE` on the next `pnpm dev`.
7. `xvfb-run` may not be installed; on a real X display, launching Electron briefly pops a window.

Dev-loop hazards while verifying: saving any `main/` file (and any `package.json` change) restarts Electron and kills a running stage, and the restart can race the old process for `--remote-debugging-port`/`--inspect` (`Cannot start http server for devtools` / `address already in use`): the app is running but has no CDP, so stop it fully and restart. Check `pipeline.activeRuns` before editing `main/` while a run is live. Never verify a change by running paid pipeline stages on a free-tier key.

For a packaged build, CDP is disabled by the fuses; use the checklist in [Build and packaging](build-and-packaging.md).
