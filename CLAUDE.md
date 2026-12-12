# CLAUDE.md

Guidance for working in this repo. **Detailed per-service docs (desktop, API, web) are in
`docs/README.md`**; this file is the map and the rules. This is a **Nextron** desktop app: Next.js + Electron,
with a Node backend that lives in the **Electron main process** (intended to host agents /
LangChain and other logic). SQLite persistence via better-sqlite3 + Drizzle ORM.

## Monorepo

This is a **pnpm workspace** (`pnpm-workspace.yaml`: `apps/*`, `packages/*`). The desktop
app below lives in **`apps/desktop/`** — every path in the rest of this file (`main/`,
`renderer/`, `tools/checks/`, `drizzle/`, `resources/`, `dist/`, …) is relative to that folder.
New backends go in `apps/<name>/`; code shared between apps goes in `packages/<name>/`.

- Root scripts (`pnpm dev|build|typecheck|lint|check|db:generate`) delegate to
  `apps/desktop`; run other apps with `pnpm -C apps/<name> <script>`.
- The other apps: accounts, closed beta, analytics and model delivery for the desktop app. **Production is
  live** (web `narrator.dineshwar.me`, API `narrator-api.dineshwar.me`): what runs where, how each part deploys,
  and the credential rules are in `docs/INFRA.md`. The design and rationale: `docs/LICENSING.md`.

  | Path | What | Check with |
  |---|---|---|
  | `apps/api/` | Cloudflare Worker (Hono + Better Auth + D1): OAuth 2.1 for the desktop, `/v1` me/devices/events/models (+ R2 model blobs) | `pnpm -C apps/api typecheck && pnpm -C apps/api test` (vitest, pool-workers, real local D1) |
  | `apps/web/` | Next 16 on Vercel (`narrator.dineshwar.me`): sign-in, account, privacy | `pnpm -C apps/web typecheck && lint && test:e2e` (Playwright; boots api + web itself) |
  | `infra/` | Terraform (HCP, CLI-driven: run `plan`/`apply` from `infra/`): only `narrator*` DNS records on `dineshwar.me`, D1, the R2 model bucket, the public R2 release bucket (`narrator-dl`), Turnstile, the Vercel project. **Never zone-wide settings** — the zone hosts other sites | `terraform -chdir=infra fmt -check && validate` |
  | `training/` | Our detector models' training kits (`panels/`, `facebubble/`), run on Kaggle by `kaggle_run.sh`. Not a pnpm package; Python. Runbooks: `docs/training/`. Code tracked, data/outputs gitignored. **Never train locally; never push to Kaggle without the user's go** | `bash -n training/*/kaggle_run.sh`; the facebubble self-checks in `docs/training/facebubble.md` |

  **`apps/api/README.md` "Facts the other apps depend on"** is the contract that `apps/web`
  and `features/account` code against. Read it before touching either side.
  The root `.env` (gitignored) is the credentials notebook for deploys. It holds secrets, so never
  print or Read the whole file. Its lines carry inline comments (`KEY="v"  # note`), so **never extract
  a value with `grep | cut`** (that keeps the quotes and comment). Let bash parse it inside the command:
  `bash -c 'set -a; . ./.env; set +a; …use $KEY…'`.
  - **Auto mode blocks some actions for the agent,** so the user runs them: `gh secret set`, GitHub
    environment rules and `terraform apply`. Give them the exact command.
- `pnpm.onlyBuiltDependencies`/`overrides` live in the ROOT `package.json` — pnpm ignores
  them in a workspace package. One lockfile, at the root.
- Default pnpm layout (no hoisting): an app can only import what its own `package.json`
  declares, so nothing that works locally breaks when one app is installed alone.
  electron-builder is v26+ because v24 couldn't collect deps from pnpm's store — and nextron
  sets `ELECTRON_BUILDER_ALLOW_UNRESOLVED_DEPENDENCIES`, so a missing dep doesn't fail the
  build; it ships and dies at launch (`Cannot find module …`). After touching deps or the
  builder, boot the packaged app (`dist/linux-unpacked/`), not just `pnpm build`.
- The desktop's native modules (`better-sqlite3`, `sharp`, `onnxruntime-node`) are N-API prebuilds,
  ABI-stable across Node and Electron, so nothing is rebuilt for Electron and a backend can share
  them. Still deploy-install only the app you ship (`pnpm install --frozen-lockfile --filter <app>...`).
- The app's `package.json` name stays `my-nextron-app` on purpose: Electron derives the
  userData dir (app.db, storage/) from it, so renaming it orphans existing data.

## Stack

| Layer      | Tech                                        |
| ---------- | ------------------------------------------- |
| Shell      | Electron 44 (via Nextron 10)                |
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
pnpm check        # compile + run every assert script in tools/checks/ (no API/DB/Electron)
pnpm -C apps/desktop smoke  # build the unpacked app and boot it with --smoke (stop `pnpm dev` first)
pnpm lint         # eslint on renderer/ — ONLY the react-hooks rules (rules-of-hooks, exhaustive-deps)
pnpm db:generate  # generate a Drizzle SQL migration from main/shared/db/schema.ts
pnpm format       # prettier --write over every app (CI runs format:check); per-app .prettierrc.json
```

## Layout

`main/` is organized **feature-first**, not layer-first. A "feature" here is a pipeline stage
(vision, narration, tts, music, video, thumbnail) plus everything that stage owns: its prompts, its
byte-level helpers, its tRPC router. The old layer-first tree (`llm/`, `media/`, `pipeline/stages/`)
meant one feature was scattered across five folders — narration alone lived in eleven files under
five parents. Everything for a stage now sits in one directory.

```
main/
  main.ts       # nextron webpack entry (path is FIXED — see Gotchas)
  preload.ts          # nextron webpack entry (path is FIXED)
  core/               # runs once at startup, owns no domain
    config.ts         # env-backed tuning knobs (model ids, batch sizes, worker counts)
    logger.ts         # electron-log setup (file + console)
    window.ts         # BrowserWindow factory with persisted window state
    serve.ts          # app:// protocol for the packaged renderer (replaces electron-serve)
    smokeMode.ts      # `--smoke` flag + throwaway userData; imported FIRST by main.ts (config.ts reads userData)
    smoke.ts          # the --smoke self-check a packaged build must pass (CI runs it per OS)
  shared/             # used by 3+ features, knows nothing about any of them
    db/
      schema.ts       # Drizzle tables (source of truth)
      index.ts        # opens userData/app.db, wires Drizzle, runs migrations on startup
      connection.ts   # getDb/setDb only — electron-free, so repositories stay testable
      repository/     # one module per table; the only place queries are written
    storage/
      paths.ts        # storage-root layout: media/ cache/ tmp/; id-sharded. ELECTRON-FREE: the root is injected
                      # (electronRoot.ts binds userData/storage from main.ts), so index/lifecycle run in
                      # tools/checks/storage.check.ts against real files + the in-memory DB
      index.ts        # StorageService: importFile / resolvePath / listAssets / deleteAsset / tmpFile
      server.ts       # localhost http server: /media/<assetId>, /thumb/<assetId>, /panel/<id>, /panel-anim/<id>,
                      # /preview/<chapterId>, /audio/<panelId>
                      # /audio needs tts's ensurePanelAudio — INJECTED by main.ts via
                      # startMediaServer({ panelAudio }), never imported (shared/ ↛ features/)
      httpRange.ts    # Range header parsing, import-free (tools/checks/httpRange.check.ts)
      lifecycle.ts    # initStorage (startup: dirs, tmp wipe, orphan sweep) + replaceAsset (+ replaceAssetWithBytes for in-memory bytes)/detachAsset
    language/         # the language registry (plan 25): one LanguageSpec of data per language (sentence/line limits,
                      #   speechExpansions, chunkEnd, aligner name) + the ONE text splitter. English only; the other
                      #   languages are PAUSED by the user (plan 25 "Paused"). Import-free (tools/checks/language.check.ts).
    llm/
      llmService.ts   # LLM client (generate / generateParsed / generateWithContent); a call may carry
                      # `system` (a SystemMessage ahead of the prompt; the agent harness sees it first);
                      # `new LLMService({ slot })` — provider, model, thinking and key all
                      # come from that slot's Settings row (shared/settings). An orchestrator over:
                      #   providers.ts (one client per provider + OpenRouter routing pin),
                      #   retry.ts (the transport retry loop: 429 cooldown, Stop, thinking ladder; injectable),
                      #   structured.ts (schema fallback + repair + text helpers).
                      #   tools/checks/llmRetry.check.ts pins retry and structured with a stub model.
      reasoning.ts    # what `thinking: off` sends to OpenRouter. Sending NOTHING is the model's default
                      # thinking (Gemini 3.8 billed 1,542 hidden tokens on one vision batch), so off asks
                      # for effort=none and callWithRetry steps down once per model: none -> minimal (Gemini
                      # 3.x/GLM refuse none, 400 "Reasoning is mandatory") -> omitted (models with no
                      # `reasoning` param 404 under require_parameters). minimal is NOT a safe default:
                      # on Claude it turns thinking ON. Import-free (tools/checks/reasoning.check.ts).
      imageEncoding.ts# image -> downscaled base64 data URL for vision calls
      usageTracker.ts # THE model-call interceptor: every LangChain model gets its handler;
                      # a raw-fetch provider (openrouterImage) calls recordUsage() itself.
                      # Writes the `llm_calls` ledger. Chapter attribution comes from
                      # withUsageScope() (set in pipeline/run.ts + one-off tRPC paths), never
                      # from call sites. Cost is only what the provider bills back (OpenRouter).
                      # NARATOR_TRACE_LLM=1 (dev): every call's full prompt + response is also appended to
                      #   userData/traces/<series>/ch<NNN>.jsonl with its llm_calls id (callTrace.ts; images → size).
    remote/           # THE way to call an online vendor over plain HTTP (plan 20): `remoteCall` = key + sign-in gate,
                      #   timeout merged with Stop, retry on 408/425/429/5xx honouring Retry-After, ONE 429 cooldown per
                      #   vendor, typed RemoteError (auth|quota|rate|bad_request|server|network|timeout), a Usage-ledger
                      #   row per billed call. providers.ts = each vendor's base URL/auth header/timeout (the vendor LIST
                      #   is slots.ts PROVIDERS). call.ts is electron-free (deps injected; tools/checks/remoteCall.check.ts);
                      #   index.ts wires the real key store + ledger. LangChain chat stays on LLMService (own retry ladder).
                      #   A new online capability = a port in its feature + adapters on remoteCall, never its own fetch loop.
    settings/         # keys + per-stage model choice, stored in `app_settings` (DB, not .env)
      slots.ts        # THE slot table: vision, general, narrate, thumbnailImage — split by
                      # what a model must DO; several stages share `general`. Plus
                      # what each needs (image in/out, schema), which providers may serve it.
                      # Import-free: the renderer value-imports it, tools/checks/ run it.
      secrets.ts      # safeStorage wrap — the only electron import in here
      index.ts        # getModelChoice(slot) / getApiKey(provider) — both throw a message
                      # naming the Settings row to fix; settingsForUi() never returns a key
      performance.ts  # Settings → Performance (quiet / balanced / fast): ffmpeg slots/priority, CPU/align thread
                      #   budgets, RAM-bounded Kokoro admission and per-pass GPU breath. New tasks adopt changes.
                      #   Held in memory so workers/ffmpeg stay DB-free; benchmark runbook: docs/desktop/performance-benchmarks.md
    media/
      ffmpeg.ts       # spawn wrapper; every ffmpeg takes one of the performance mode's app-wide slots and
                      #   starts at its OS priority (two chapters rendering share the cap)
      wav.ts          # PCM16 WAV encoding
      panelImage.ts   # live panel crop from the chapter raw image (buffer or scratch file)
      panelAnimation.ts# animated panels (plan 36), import-free: which GIFs a panel plays (`animationsForPanel`, from its box
                      #   vs `chapter_animations` rows, never stored), `combineLoops`, `frameAt` (shared by the render and
                      #   the editor monitor), key-frame picks. The strips hold each GIF's `still_frame`; panelImage.ts
                      #   `panelAnimationFrames` cuts the frames; video's clipPicture.ts loops them (no text removal)
      panelGeometry.ts# pure geometry: letterbox/NMS/gap split + normalized-box mapping
      rawImage.ts     # decoded-pixel helpers for the detectors. `resizeBilinear` is cv2 INTER_LINEAR byte for
                      #   byte: sharp antialiases on downscale and drifted face boxes up to 9.53px against the
                      #   Python reference (0.00px with this). `yoloxTensor` = the panel model's input (BGR,
                      #   top-left letterbox on 114, 0-255)
  features/           # one folder per pipeline stage / domain
    chunking/         # chunk.ts — panel detection stage: 4000 px windows, then pickPanels joins them (plan 14).
                      #   frame.ts — the frame model (frame_detector.onnx, int8, CPU only, training/framing) writes `autoTrimBbox`
                      #   for every panel without a hand frame: DURING chunking (a panel is framed once `settledPanels` says
                      #   no later window can change it), on a box resize, and from the Frames tab's Auto-frame. No model -> nothing written, and castId's framing.ts rule fills the null as before.
                      #   combine.ts holds decodeYolox (used) and v1's combineWindows (rejected, eval:chunk only)
    vision/           # vision.ts + panelVision.ts (prompt) + graph.ts: a chapter's batches fan out
                      #   concurrently (LangGraph Send, VISION_CONCURRENCY). Batches never see
                      #   each other's OUTPUT — batch k gets batch k-1's last panel as a CONTEXT
                      #   image instead; names come from castId's tags. A failed batch is held and
                      #   retried once after the fan-out (retryFailed), so a 429 burst costs a
                      #   wait, not panels. 429s share one cooldown per LLMService
                      #   (shared/llm/cooldown.ts) with their own RATE_LIMIT_RETRIES budget.
                      #   textOnly.ts — a panel that is ONLY lettering (lone bubble, caption card) is read by
                      #   local OCR (PP-OCRv5 detector + PP-OCRv5 English recognizer, ml/ppocr.ts, run by
                      #   ml/workers/cleaning.worker.ts with `{read:true}`) and never
                      #   sent to the vision model; batches are planned over the rest. The verdict is castId's
                      #   (`panels.text_only`, null = not decided; rule in shared/media/textOnlyPanel.ts) and
                      #   shows as "Text only" on the chapter canvas. Its row has model TEXT_ONLY_MODEL: narrate
                      #   hears the text, the panel assigner is never offered it (no voice, no clip). An unsure
                      #   line (< 0.9) or a missing OCR model falls back to the vision model.
    narration/        # generation/{narration,phases,batches,stylePreview}.ts, editing/{refresh,activity}.ts,
                      # pacing/{pacing,config}.ts, router.ts, prompts/{narration,common,continuity,
                      # contract,houseStyle}.ts, prompts/personality/ (ghost, herald, witness, descent, riot, and `custom`:
                      #   series.narrator_style replaces the mode's voice in <style>, `seriesNarrator` resolves it;
                      #   stylePreview.ts narrates one stored batch in an unsaved style for the settings card),
                      # memory/storyMemory.ts + memory/context.ts (pure) — story memory AS OF chapter N (plan 31): one
                      #   `line` per older chapter, the last 3 summaries, the open `threads`, per-member
                      #   `character_notes`; all keyed by chapter, read only from chapters before N. One end-of-chapter
                      #   call writes them (memory/prompt.ts). Narration tab + MCP edit them via `narration.memory.*`.
                      # enrollment/ (castResolve's prompt, state and group resolution — castResolve runs as
                      # narration's side step in pipeline/run.ts, not as a stage; it toasts what it named)
                      # tags.ts — `groupLabels`: unnamed face groups are drawn as `#N` for vision. The narrator never
                      #   writes `#N` (name tags were removed 2026-12-02: rendering a description per mention is what
                      #   repeated "the older uniformed superior"). It names whom the story/memory names, otherwise
                      #   describes once, then a pronoun. castResolve then names groups from that narration + vision,
                      #   for the NEXT chapter only; it never edits this chapter's text.
                      # generation/repeatedNames.ts — the listener check (pure): a batch that opens sentence after
                      #   sentence on one name, or repeats a description, is sent back ONCE (phases.ts narrate).
                      #   Calibrated on the stored narration: ~9% of batches flag. tools/checks/repeatedNames.check.ts.
    cast/             # castIdentify.ts (castId stage), castResolve.ts, faceMatch/faceGroups/faceVector/
                      # faceEmbedding.ts (CLIP), castRegistry.ts, castMaintenance.ts, exportVectors.ts,
                      # faceIndex.ts — THE in-memory face index every matcher reads (`loadGallery` with hub scores,
                      #   `loadRankingGallery` without, for the tag picker). Rebuilt when shared/db/repository/faceData.ts's
                      #   version moves; every write to panel_faces/face_groups/cast_members/refs bumps it (db.check pins it).
                      #   A new write path to those tables must call faceDataChanged() or the index goes stale.
                      # prompts.ts. router.ts is thin (validate + shape); the logic is castFaces.ts
                      # (tag/untag a face, references, delete), castView.ts (UI row shape), groupsRouter.ts.
                      # Faces AND speech bubbles come from the facebubble model (faceMatch.ts detectPanel);
                      # bubbles are stored by castId. framing.ts — the auto video frame: a scored crop
                      # search over bubbles + faces, no model (~8 ms/panel). Always a preset ratio (keepMin 0)
                      # unless no preset holds the faces; panel borders are found even behind a bubble; the
                      # winner is slid so no edge runs through a bubble. framingPresets.ts is the ratio
                      # list shared with the editor.
    tts/              # tts.ts (stage), ttsSynth.ts (synthesizeWaveform, ensurePanelAudio), ttsText.ts
                      # `spokenText(text, language)` (ttsSynth) is the ONE function for what the voice says; the engine and
                      #   the aligner both call it. Alignment runs INSIDE synthesizePanelAudio (`alignSpoken`), the one place
                      #   every voiced panel passes, while the samples are in memory: no align stage. It never fails
                      #   voicing (no model / failed run = nulls) and stores audio_results.word_timings + aligner.
                      # voiceProfile.ts (import-free: voices, defaults = the old hardcoded values, normalizeProfile,
                      #   profileKey) + voiceSettings.ts (app default in app_settings, per-series `series.voice_profile`)
                      #   + router.ts (tts.*: profile get/set, preview via /tmpaudio/, chapterLines). Plan 19.
                      #   Pacing (speed/pull/pause per emotion) is applied at VOICING time from the series' profile,
                      #   not stored by narration; audio_results.voice carries the profile key, so audio voiced with
                      #   older settings is stale and ensurePanelAudio re-voices it (a video re-render picks it up).
                      #   UI: renderer/components/voice/ (Settings → Narrator voice; chapter page → TTS view).
                      # engines/ — one folder per engine (plan 35): <id>/spec.ts = the import-free settings half (EngineSpec:
                      #   defaults, normalize, problem, audible, label, summary, leans), <id>/engine.ts = the SpeechEngine. specs.ts
                      #   + index.ts are the two registries; renderer/components/voice/engines/<id>.tsx is its editor part. No code
                      #   outside an engine's folder branches on its id. SAMPLE_RATE / SPEED_RANGE in types.ts.
                      #   synthesizeWaveform is the one gate: a profile with a profileProblem never reaches an engine. Output is always
                      #   24 kHz mono. Sarvam is reached only via TTS_PROVIDER=sarvam (not a profile choice yet).
                      #   kokoro — local ONNX via the piscina pool, free, the only engine that BLENDS voices.
                      #   openrouter — /audio/speech over remoteCall; speed applied locally (ffmpeg atempo).
                      #   elevenlabs — /v1/text-to-speech over remoteCall, credits per character; emotion lowers stability. One at a time,
                      #   in reading order: each panel stitches to its neighbours (continuity.ts: their request ids from
                      #   audio_results.speech_request_ids while under 2 h old and current, else their text).
                      #   A `billed` engine's panel wav is KEPT in storage/voice/ (tmp is wiped at startup = paying again).
                      #   sarvam — Bulbul v3 over remoteCall, paid per character, NO blending.
                      # Every engine returns a 24 kHz Waveform, which is why nothing downstream of
                      # ttsSynth knows which one spoke. Online engines are why ttsStage caps its own
                      # concurrency and the retry loop backs off; auth/quota errors stop the stage once.
    video/            # video.ts, videoRender.ts, kenBurns{Geometry,Render}.ts, outro.ts, prompts/
                      # scene.ts   — THE shared look of a clip (movement/background/transition).
                      #   Two backends consume it and nothing else: sharp+ffmpeg here, and the
                      #   editor's canvas monitor (renderer/components/editor/previewCompositor).
                      #   Pure + import-free-ish so the renderer can value-import it; new
                      #   background/transition kinds are added here first. tools/checks/scene.check.ts
                      #   proves the two backends agree frame for frame.
                      # clipPlan.ts — which panels become clips, in what order, for how long.
                      # audioMix.ts — the chapter's SFX/ambience layers, placed in ABSOLUTE
                      #   chapter seconds so a sound may cross a cut. Same two-backend shape as
                      #   scene.ts: `mixFilterGraph` for ffmpeg (one post-concat pass, video
                      #   stream-copied), `layersAt` for the editor's <audio> scheduling.
                      # chapterPlan.ts — the chapter's clip plan read from the DB, no synthesis.
                      #   What a tRPC handler (and the music stage) may call; video.ts's
                      #   collectValidPanels is the render's version and re-synthesizes missing
                      #   audio on the way.
                      # srt.ts      — SubRip format + range offsets, pure. Cues come from subtitles/cues.ts (`panelCues`) on
                      #   the aligned word times (char-share inside the panel when a panel has none), driven by
                      #   subtitles.ts (DB + ffprobe + save dialog; the export stays in video/ so video -> subtitles
                      #   stays one-way). The save toast reports "N captions · M panels estimated". Ranges
                      #   (chapterRanges.saveSrt) offset each chapter by its probed video length and caption the end-credits line.
                      # router.ts   — audioLayers CRUD (the editor writes here).
                      # watermark.ts (import-free: settings, normalize, markBox placement, key) + watermarkRender.ts
                      #   (app_settings `video.watermark`, sharp rasterizes logo/text to one RGBA PNG). The mark is
                      #   overlaid per clip in renderPanelClip, after the fade, so recaps/ranges inherit it via stream
                      #   copy; text never uses ffmpeg drawtext (system ffmpeg may lack freetype). End credits stay
                      #   unmarked. chapters.video_watermark = the key burned in; the Videos tab flags stale ones. Plan 21.
                      # intro.ts / introGraph.ts / introRender.ts / introScript.ts (pure) / intro.config.ts / prompts/intro.ts
                      #   — a range's cold-open intro (plan 22), shaped on a reference channel: ONE scene from inside the
                      #   video told as story, a rewind line naming its question, handing into chapter one's first recorded
                      #   line. introGraph: scope (thumbnail's narrowRange) → pickScene (every panel's narration/dialogue/
                      #   scene) → write (the scene in full) → check → revise once. No tool calls, by the user's choice.
                      #   The creator edits the beats, then each renders as a chapter-style clip. Cached as
                      #   chapter_ranges.intro_asset_id on intro_key; render prepends it while intro_enabled.
                      #   normalizeScript is the ONE validator (generator drops, editor save refuses). video_intro_key =
                      #   the intro burned into the range video; saveSrt refuses when it no longer matches.
    subtitles/        # word-timed captions (plan 25). align/ = the SpeechAligner port (index.ts `alignerFor`) + the parakeet-tdt_ctc-110m
                      #   CTC adapter (parakeet.ts) + pure ctc/tokenize/features/resample (tools/checks/ctcAlign, alignFeatures);
                      #   model `aligner-en`, int8, run in ml/workers/align.worker.ts. A model that can't be resolved returns
                      #   `unavailable`, never throws. cues.ts = pure cue builder (`panelCues`: line/cue limits from the
                      #   LanguageSpec, no cue crosses a panel); subtitles.config.ts = every number. Credit (CC-BY) is on the website.
    music/            # the `music` pipeline STAGE: background music chosen from emotion tags
                      # music.config.ts — every tuning number (cue length, fades, target bed
                      #   loudness, the energy formula). Same role PACING has for narration:
                      #   calibration arrived at by listening, kept in one reviewed file.
                      # measure.ts  — pure: parses ffmpeg's report, and turns it into the two
                      #   numbers that matter — `energy` (0-1, compared against narration's own
                      #   intensity) and `bedGain` (from measured LUFS, so a -8 LUFS master and a
                      #   -26 LUFS ambient piece land at the same audible level).
                      # analysis.ts — ONE ffmpeg pass per file (silencedetect + astats +
                      #   loudnorm's json), cached in `music_analysis` forever: an asset's bytes
                      #   never change, so only a MUSIC_ANALYZER_VERSION bump re-measures.
                      # musicPlan.ts — which track plays under which stretch. Consecutive panels
                      #   sharing an emotion are ONE cue; a cue below `minCueSeconds` is absorbed
                      #   into its longer neighbour, so a chapter that flickers between moods
                      #   doesn't restart the bed nine times a minute. Then: start past the
                      #   file's lead-in, loop when the cue outlasts it, gain from its loudness.
                      #   `ChooseTracks` is the seam a model chooser drops into later — it sees
                      #   every run at once, and nothing downstream of it changes.
                      # musicStage.ts — scoreChapter(): the ONE path both the stage and the
                      #   editor's Score button take. Replaces its own beds (`music_emotion` set)
                      #   and never touches a hand-placed sound. **The stage is currently DISABLED**:
                      #   it's not in STAGE_ORDER and its run.ts handler is commented out, so only
                      #   the editor's Score button scores. When re-enabled it belongs AFTER tts:
                      #   a cue is placed in absolute chapter seconds, which only exist once voiced.
                      # router.ts   — music.* : the library (tag/untag), score, clear.
    thumbnail/        # graph.ts — the generator as a LangGraph: scope → shortlist (loop) → digest →
                      #   pickHook → gatherRefs → writePrompt → render. A range over
                      #   THUMBNAIL_DETAIL_CHAPTERS (10) is first narrowed on the narrator's stored
                      #   chapter summaries, in windows, so a 200-chapter range never sends one 600k-
                      #   token hook pick. Deps are injected: runs under plain node in checks.
                      # thumbnail.ts — the wiring (models, DB loaders, crops) + the progress bus.
                      # prompts.ts — pure. steps.ts — import-free step list, progress event and
                      #   key (`range:<id>` / `series:<slug>`); the renderer's live feed
                      #   (components/series/videos/ThumbnailProgress.tsx) reads it. Each node reports via
                      #   graph.ts `note()`, which writes main.log AND the `thumbnail.events` stream.
                      # `thumbnail_prompt` on chapter_ranges/series: the creator's saved direction,
                      #   read by shortlist, hook pick and prompt writer; safety limits still win.
                      # openrouterImage.ts, router.ts
    cleaning/         # text removal for the VIDEO only (vision/castId/thumbnail keep the original crop).
                      #   ONE path, LaMa, and only the video FRAME (effectiveTrim) is cleaned; text-only panels
                      #   are skipped. The cleaning worker (ml/workers/cleaning.worker.ts) finds text with the
                      #   multilingual PP-OCRv5 detector; textMask.ts (pure, tools/checks/textMask.check.ts) keeps
                      #   what a facebubble bubble/text_free box covers PLUS any region the detector is sure of
                      #   (unboxed sound effects, any script), never a face; ml/lamaInpaint.ts
                      #   (tools/checks/lamaInpaint.check.ts) paints it out in square 512 windows at native
                      #   resolution. No recognizer is involved in removal. cleaning.config.ts holds every number.
                      #   clean.ts: cleanedPanelRaw (video.ts) + cleanedPanelCachedFile
                      #   (INJECTED into the media server like panelAudio); full-crop PNG cached under
                      #   cache/clean/ keyed by bbox + frame + bubblesModel + CLEANING.version.
                      #   series.remove_text 'off'|'empty', panels.keep_text = the editor inspector's opt-out.
                      #   cleanStage.ts — the `clean` pipeline STAGE (after tts, before video): cleans every panel
                      #   that became a clip, filling the cache video reads. OPTIONAL (pipeline/types.ts
                      #   OPTIONAL_STAGES + stageEnabled): while series.remove_text is 'off' it is not run, gets no
                      #   jobs row, is skipped by resume, and is left out of every status sent to the renderer,
                      #   whose rule is "an optional stage is in play iff it has a status" (lib/stages.ts stagesInPlay).
    usage/            # router.ts — usage.* read side of the llm_calls ledger (Usage page)
    labelling/        # DEV BUILDS ONLY (plan 29): hand labels for the next models. router.ts = labelling.* (chapter read,
                      #   saveSpeakers, saveText), every route a `devProcedure` (dev.ts: FORBIDDEN when packaged; the MCP
                      #   speaker tools call its assertDev). speakers.ts = pure bubble->speaker geometry. Tables:
                      #   speaker_labels, text_reviews + text_labels (a checked panel's FULL free-text set + text-only verdict).
                      #   Its UI is renderer/components/dev/ only; product files keep one `{labelling.x}` / provider line each.
    updates/          # app self-update (electron-updater) from the R2 feed baked in by electron-builder.yml.
                      #   status.ts is import-free (tools/checks/updates.check.ts). Windows downloads and
                      #   installs on restart (refused while a run is active: `isBusy` injected by main.ts,
                      #   since features can't import pipeline/); unsigned macOS only links the download page
                      #   (UPDATES_MAC_AUTO in core/config.ts flips once signed). Releasing: docs/INFRA.md.
    account/          # sign-in to apps/api + usage telemetry. oauth.ts and telemetryEvents.ts are
                      #   ELECTRON-FREE on purpose: tools/checks and apps/web's Playwright suite import
                      #   them. oauth.ts is RFC 8252 PKCE with a 127.0.0.1 loopback redirect — no token
                      #   ever travels in a URL.
                      # session.ts — state machine; access token in memory only, refresh token sealed
                      #   in app_settings; single-flight refresh. Two gates: requireSignedIn (starting a
                      #   pipeline run) and requireAccountForPaidCall, injected into shared/settings'
                      #   getApiKey() by main.ts — every paid call reads a key, so that one
                      #   line covers every paid path. Auth is ON when packaged, and OFF in dev unless
                      #   NARATOR_AUTH=on.
                      # telemetry.ts — analytics_outbox + llm_calls id-watermark sync to /v1/events.
                      #   (see features/models for model downloads)
                      #   telemetryEvents.ts toLlmCallEvent() is THE allowlist of what leaves the
                      #   machine: counts, models and durations, never content, slugs or paths.
    models/           # model DELIVERY (docs/LICENSING.md §5, docs/INFRA.md "Publishing models"). store.ts:
                      #   on sign-in, GET /v1/models (X-App-Version) → download what's missing into
                      #   userData/models/<name>/<version>/ (.part + Range resume, sha256, rename) — the byte-moving half is download.ts (electron-free, tools/checks/modelDownload.check.ts), keys in
                      #   a Map in memory ONLY (the renderer status type has no key field). Injected into
                      #   ml/workerPool via setModelSource, like setAccountGate. Active when packaged or
                      #   NARATOR_MODELS=remote; otherwise pools read resources/models/ as before. A model
                      #   missing from a DEV manifest falls back to the plain file. The server hands out the
                      #   newest key only, so after an update that model waits for its download.
                      #   layout.ts is the pure half (tools/checks/models.check.ts). Renderer:
                      #   components/models/ModelDownloadDialog (auto-opens on first real download).
    settings/         # router.ts (settings.*) + modelCatalog.ts: each provider's model list,
                      # one cached fetch per session; catalogParse.ts is the pure half
    library/          # chapterMaintenance.ts + routers/{series,chapters,panels,files}.ts
    sources/          # scraper adapters (webtoons, mangadex, asura — asura needs no puppeteer) +
                      # puppeteer/shared helpers + registry.ts + router.ts. shared/http.ts is their one GET (native
                      #   fetch; throws HttpStatusError on non-2xx, as axios did — tools/checks/sourcesHttp.check.ts).
                      #   Polite per host, app-wide: 4 at once, a 429/503 pauses the whole host for its Retry-After
  pipeline/           # orchestration ONLY — knows every feature, no feature knows it
    run.ts            # runChapterPipeline: binds the real stages/telemetry to runStages.ts
    runStages.ts      # the loop: STAGE_ORDER, resume, review stop, failure/cancel -> jobs rows. Dependencies
                      #   injected, so tools/checks/runStages.check.ts runs it with stub stages
    jobRunner.ts      # job lifecycle + cancellation
    stageQueue.ts     # serializes the stages that read what an EARLIER chapter wrote, since chapters
                      #   start independently (chapter 27 must not run ahead of 26 there)
    types.ts          # StageRunContext, STAGE_ORDER, REVIEW_AFTER — import-free, so the
                      # renderer reads the real stage order (renderer/lib/stages.ts).
                      # REVIEW_AFTER: stages a run STOPS after for a person to check
                      # (castId; chunk is always its own run). run.ts returns
                      # `pausedAfter`, run-complete carries it as `stage`, and the next
                      # run resumes at the following stage. The UI draws each stop as a
                      # horizontal squiggle (`.squiggle`): where a person steps in.
    renderLock.ts     # one render per key + its Stop, for renders that run inside a tRPC mutation (recap, ranges)
    recapRender.ts    # the series' full recap, on request (Videos tab): stream-copies every chapter video, no re-encode.
                      #   fullRecapStatus/Key on `series`; startup reclaims one a quit cut off. Never a side effect of a chapter render.
    rangeRender.ts    # a range's video: [intro] + chapter videos + [end credits]. Orchestration, so it lives
                      #   here; startup reclaims a range left `rendering` by a quit (repository/chapterRanges.ts)
    routers/          # pipeline.ts (run, runChunk, reset, cancel, events), jobs.ts,
                      # chapterRanges.ts — recap videos stitch video+tts+thumbnail+outro,
                      # which makes it orchestration, so it lives here, not in library/
  ml/                 # local ONNX inference — deliberately NOT under features/
    workerPool.ts     # lazy piscina pools (yolo / facebubble / clip / kokoro / align via `getAlignPool()`); each gets its model as a ModelSource
                      #   {path, key?, aad?} from the injected resolver (features/models)
    facebubble.ts     # the facebubble forward pass minus the session, shared by the worker and the evals.
                      #   rfdetrDecode.ts is its pure decode (sigmoid per class, no NMS, no clamp)
    panelDetect.ts    # the YOLOX panel model's per-window runner (yoloxTensor + decodeYolox + NMS), shared by
                      #   yolo.worker.ts and the evals. Trained in training/panels (docs/training/panels.md)
    clipPreprocess.ts # CLIP input tensor, shared by clip.worker and the evals
    modelFormat.ts    # .enc format: AES-256-GCM, NRM1 header, AAD name@version; key wrapping. Import-free:
                      #   workers decrypt with it, apps/api/scripts/publish-model.ts encrypts with it
    session.ts        # ONNX sessions open from a byte source, never a held plaintext (the CPU reopen
                      #   decrypts again)
    workers/          # separate webpack entries; must never import core/config.ts
                      #   align.worker.ts = resample 24->16 kHz + mel + the CTC aligner (CPU, 4 threads, one worker).
                      #   facebubble.worker.ts = RF-DETR 768 (face / bubble / text_free), our own model.
                      #   yolo.worker.ts = the PANEL detector: panel_detector.onnx, YOLOX-S 1280×256, our own
                      #   model (plan 14). The AGPL best.onnx and anime-face-detector are gone from the app.
  trpc/
    trpc.ts           # initTRPC (router, publicProcedure)
    router.ts         # appRouter (root) + `export type AppRouter` (the typed contract)
    system.ts         # system/demo router (no domain of its own)
renderer/             # Next.js UI
  pages/              # _app (fonts), _document (theme boot script), home, browse, library,
                      # activity, usage (model-call analytics), settings. Series tabs: library/series/{index,chapters,cast,
                      # narration,videos,settings}.
                      # assets.tsx — the asset manager: every stored file, its size, and what
                      #   still points at it (usage from repository/assetUsage.ts).
  components/ui/      # shadcn/ui components, restyled to the design language below
  components/dev/     # DEV BUILDS ONLY: the label editors (DEV_TOOLS = NODE_ENV !== 'production', compiled out when
                      #   packaged). LabellingProvider (chapter.tsx, Cast ID) reads labelling.chapter once; PanelCard calls
                      #   usePanelLabelling, FaceGroupsSection renders LabellingToolbar. New dev-only UI goes here.
  components/         # StageTile / ChapterStateBadge — how a stage and a chapter's status
                      # look everywhere (rail, table, overview, activity)
  lib/stages.ts       # THE stage table: labels, what each does, icon, checkpoints, and
                      # chapterState() — a chapter's status in words
  lib/theme.ts        # light / dark / system; the boot script paints before hydration
  lib/utils.ts        # cn() helper
  lib/trpc.ts         # getTrpc() — lazy typed tRPC client (see IPC gotcha)
  styles/globals.css  # Tailwind v4 tokens: the whole design language lives here
  preload.d.ts        # types for window.native
components.json       # shadcn config. It lives HERE, beside the package.json that owns the renderer's deps,
                      #   so `pnpm dlx shadcn@latest add <name>` (run from apps/desktop) installs deps into
                      #   the right package.json and writes to renderer/components/ui. Style `new-york`.
drizzle/              # generated migrations (committed; shipped via extraResources)
drizzle.config.ts     # drizzle-kit config (schema path points at main/shared/db/schema.ts)
tsconfig.json         # main-process TS config: `~/*` → main, plus `@/*` → renderer ONLY so the shadcn
                      #   CLI can resolve paths. main/ importing `@/` is a bug; noStrayJs.check.ts fails on it
```

### Import rules

- **`~/…` is an alias for `main/…`** (tsconfig `paths`; nextron's bundled
  tsconfig-paths-webpack-plugin resolves it at build time — do NOT add a second
  `resolve.alias` for it in nextron.config.js).
- **Relative inside a module, `~/` across module boundaries.** Within `features/narration/` you
  write `./prompts/common`; reaching `shared/db` you write `~/shared/db/repository/panels`. So a
  `~/` in a file is a visible signal that this file reaches outside its own feature — and a
  feature folder stays movable as a unit.
- **The renderer uses `@/` for itself, main uses `~/`.** They can't share a prefix: the renderer
  type-imports `AppRouter` from main, so both alias tables are live in the same compile.
- **Dependency direction:** `features/*` → `shared/*` and `core/*`. `pipeline/` imports features;
  features never import `pipeline/` except for the `StageRunContext` type. Features should not
  import each other, but several do today, and each is a known edge rather than an accident:
  narration's helpers (`cleanNarrationText`, `applyChunkPacing`, `EMOTIONS`,
  `resolveChapterGroups`, the `VisionPanelFacts` type) are read by tts, music, video, vision and cast;
  tts ↔ narration (`synthesizePanelAudio` for refresh); video → tts (`ensurePanelAudio`, and the series'
  voice profile for the range intro); vision → narration (`groupLabels`: the `#N` drawn on an unnamed face);
  music → video (`planClips`); library → video/sources (recap rebuild, scraping);
  video → cleaning (`cleanedPanelRaw`); video → thumbnail (`narrowRange`, `spread`, `panelRef`, `storySummaries`: the range
  intro narrows a range the way the thumbnail does); library → cleaning (`cleanKey`/`cleanMode` for the monitor URL);
  library → chunking (`frameChapter`: a resized panel box is re-framed by the frame model);
  tts → subtitles (`alignerFor`, `WordTiming`: timing a panel's words as it is voiced); video → subtitles (`panelCues`:
  the cues of the SRT export);
  chunking → library (`clearPanelResults`);
  shorts → video (`cleanLine`, `resolveEffect`, `chapterClipPlan`, `renderTextPng`: a short's script, panels and captions
  use the long video's helpers); shorts → narration (`threadsAsOf`,
  `firstSentence`, `renderBareTags`, `chapterGroupNames`: the writer's tag step and brief); models → account (`apiFetch`, `onAccountChange` — the
  model download store needs a signed-in session the same way telemetry does). Add to this list
  deliberately or not at all. When a
  helper gains its THIRD feature consumer, move it into `shared/`.
- Anything that starts, resets or refuses a chapter RUN is a `pipeline/` procedure, even when
  the data it touches belongs to a feature: `library` must not import `pipeline/`, so library's
  `clearDownstreamOutputs` takes the stage list as an argument instead of importing STAGE_ORDER.
- Standalone `*.check.ts` scripts live in `tools/checks/` — NOT beside the code they
  test. They import into `main/` by relative path (`../main/features/...`), never via `~/`, and run
  under plain `tsc` + `node` (`pnpm check`), so everything they transitively reach must resolve
  without a bundler and must not touch electron, the DB, or a live model.
- `tools/evals/` holds the local, no-paid-call evals (`pnpm eval:<name>`); they read a **COPY** of `app.db`,
  never the live file. `eval:facebubble-parity` (TS vs Python, 0.00px), `eval:facebubble` (face recall + the
  `faceMargin` choice; COPY path as argument), `eval:framing` (auto frame vs hand trims, TRAIN/TEST; COPY path
  as argument; `--choices answers.json` scores a frameCheck's A/B/C/D answers on TEST), `eval:panel-parity` (the panel model's TS path vs Python), `eval:chunk` (the CURRENT panel model path vs the corrected panels of the gate chapters;
  `-- --corrected answers.json` scores a panelCheck against `panels.auto_bbox` (the detector's box, kept when a hand move
  changes `bbox`); backs up the dev DB to a temp copy itself). `eval:speaker-agent` (plan 26: a harness's speaker proposals vs `speaker_labels` and the nearest-face guess;
  `list N` picks the panels). `eval:ocr-vision` (local OCR's bubble/caption reading vs Gemini's stored dialogue, as CER;
  COPY path + panel count). `eval:align-timing` (the aligner's word starts vs Kokoro's phoneme durations; needs
  `KOKORO_DUR_MODEL`, loads only the shipped int8 model; never run two model evals at once, the 26 GB dev machine ran out of memory).

## IPC — tRPC (end-to-end typed)

The renderer↔main contract is a single tRPC router (`main/trpc/router.ts`, `export type AppRouter`).
Renderer calls it via the typed client `getTrpc()` in `renderer/lib/trpc.ts`.

- **query** — request/response: `await getTrpc().notes.list.query()`.
- **mutation** — writes: `await getTrpc().files.import.mutate(path)`.
- **subscription** — main→renderer streaming (LLM tokens, agent steps, ffmpeg/model progress):
  `getTrpc().pipeline.events.subscribe(input, { onData })`. In main, return an `observable`.

To add a backend module: create `main/features/<name>/router.ts`, add it to `appRouter`. Types flow
to the renderer automatically — a bad call fails at **compile time**. Add zod `.input(...)` on every
procedure. Keep API keys / model calls in main; the renderer is the browser context.

Binary bytes never go over tRPC — media is served by the http server (see File storage).
`getPathForFile` stays on `window.native` (it needs the real File object).

## Database

- Lives at `app.getPath('userData')/app.db` (writable, survives updates — never in the bundle).
- Edit `main/shared/db/schema.ts`, then `pnpm db:generate`. Migrations auto-apply at startup via
  `migrate()` in `main/shared/db/index.ts`. Never hand-edit files in `drizzle/`.
- **Dropping/altering a SQLite column ⇒ drizzle emits a create-copy-drop-rename table
  rebuild**, prefixed with `PRAGMA foreign_keys=OFF`. That pragma is a no-op inside a
  transaction and drizzle runs migrations in `BEGIN/COMMIT`, so the rebuild's `DROP TABLE`
  fails on child rows. `initDatabase()` therefore turns FKs off around `migrate()` and back
  on after — keep that ordering.
- **The desktop migrations were squashed on 2026-10-24** into `drizzle/0000_baseline.sql` (47 → 1; prod
  telemetry showed only the developer's own devices). `shared/db/baseline.ts` runs before `migrate()`: a
  database at the old head is marked as having the baseline, an older one is refused with what to do.
  Its `carryFullRecaps` moves each series' full recap out of the `artifacts` table that migration 0001
  drops (into `series.full_recap_asset_id`) before the startup sweep runs. Delete both once no
  pre-squash build can be installed. **Never squash `apps/api/drizzle`**: prod D1 runs it.
- Drizzle runs synchronously (better-sqlite3), so handlers return query results directly.
- **Repositories import `getDb` from `./connection`, never from `./index`.** `index.ts` imports
  `electron` and calls `app.getPath()` at module load, so importing it drags Electron into
  everything downstream; `connection.ts` imports only types. That is what lets `tools/checks/db.check.ts`
  point the real repositories at an in-memory DB and test the actual SQL under plain node.
- Query logic belongs in `repository/`, not in a feature. A feature loading rows and joining or
  deduping them in JS is a query that hasn't been written yet — it was 1+N round trips per chapter
  in the narration stage before `listLatestVisionResultsByChapter` became one statement.
- better-sqlite3 is an N-API prebuild, so `drizzle-kit studio`/`push` can load it under plain Node
  (the driver verified; studio itself untried). Schema changes still go through `db:generate` +
  runtime migrations.
- **Bubbles and the auto frame are castId's output, with "not done yet" markers.** `panel_bubbles` holds
  a panel's detected `bubble` / `text_free` boxes (crop px); `panels.bubbles_model` is the model tag that
  detected them, and **null = not detected**, so a zero-bubble panel isn't re-detected every run.
  `panels.auto_trim_bbox` is the auto video frame: **null = not computed**; "full panel" is stored as
  `[0,0,w,h]`. Consumers use `panelImage.effectiveTrim` = hand `trim_bbox` ?? auto, and a hand trim is
  never overwritten. `updateBbox` (the crop moved) clears the bubbles and both markers. Hence
  FramingEditor's "Full panel" saves `[0,0,w,h]`, not null: null now means "follow the auto frame".
- **`narration_results.language`: one row per panel per language, and reads take a REQUIRED `language`.**
  `source_narration_id` is deliberately NOT a foreign key: re-narrating English deletes the old English rows, which an
  FK would refuse (or cascade the other language away); a source id that isn't the panel's latest English row marks
  the row stale. `audio_results.word_timings` / `aligner`: null = not aligned.
- **`speaker_labels` is hand-made training data and carries its own boxes.** Who speaks each bubble, confirmed in the
  Cast ID view's "Label speakers" pass (docs/training/speaker-assignment.md), which exists in dev builds only
  (see `features/labelling/` below). A row stores the bubble box and the face
  box, never `panel_bubbles` / `panel_faces` ids: those rows are replaced on every re-detection, and a retrained
  detector is when the labels matter most. `features/labelling/speakers.ts` (pure) matches a label onto today's boxes;
  a box with no detection behind it is one the person DREW (missed bubble, head turned away) and exists only here.
  `panels.updateBbox` moves them with the crop (`keepHandLabels`, `moveCropBox`): a label goes only when half its box
  leaves the new crop, and a text review survives only a crop that shrinks.

## File storage (images / audio / video / temp)

Bytes live on disk; the DB stores only metadata + a relative path. The renderer
loads media by **URL, never over IPC** (no serializing big files).

- **Where:** `userData/storage/` with `media/` (originals), `cache/` (derived —
  thumbnails/transcodes), `tmp/` (scratch, cleared on startup). Root is in
  electron-store so it can be relocated later. Assets are sharded by id.
- **Import:** renderer passes a *path* (from a dialog or `window.native.getPathForFile(file)`)
  to `getTrpc().files.import.mutate(path)`; main copies it in atomically and records an
  `assets` row. Router: `files.pick | files.import | files.library | files.remove | files.reveal`.
- **`assets.origin` decides who may delete a file.** `generated` is pipeline output owned by
  whatever row references it — the startup sweep reclaims it once nothing does. `import` is a
  file the USER chose, and survives having no references at all. That split is what makes the
  Assets page a library rather than a list of leftovers: an imported music bed sitting unplaced
  is not garbage. `importFile()` defaults to `import` because that is the safe direction (a
  wrong `import` merely lingers; a wrong `generated` is deleted); `replaceAsset()` defaults to
  `generated` since its callers are renders. Detaching media from a series goes through
  `detachAsset()`, which deletes the bytes only when the app made them.
- **A file becomes music by being tagged.** `music_tracks` maps an imported audio asset to a
  narration emotion (many-to-many: one track can serve two moods, one mood can have several
  tracks, which the scorer rotates through). An untagged sound is an SFX the user places by
  hand. Tagging is the only input the scorer takes, and `audio_layers.music_emotion` is what
  marks a row as its output — that split is what makes re-scoring replace beds while leaving
  hand-placed sounds untouched. The emotion set is narration's `EMOTIONS`, not a second list.
- **`music_analysis` is a MEASUREMENT, not a reference.** One row per asset, written by
  `features/music/analysis.ts`. It is deliberately absent from `assetUsage.ts` and the sweep —
  an untagged track would otherwise read as "in use" forever — but it holds an FK, so
  `deleteAsset()` clears it first or deleting a measured track fails. Measured once at tagging
  time (verified: a bed lands at -30.09 LUFS against a -30 target, from a track mastered at
  -17.15), which is why one hardcoded gain could never work.
- **Who points at an asset is derived, never stored.** `repository/assetUsage.ts` rebuilds it
  from the owning columns — deliberately the SAME set `sweepOrphanedAssets()` reads, so "the
  manager says unused" and "the sweep says garbage" cannot disagree. Adding a new asset FK means
  adding it to BOTH (tools/checks/db.check.ts pins this).
- **Serve:** `main/shared/storage/server.ts` runs a `127.0.0.1` http server with a
  per-launch token; `asset.url` (e.g. `http://127.0.0.1:<port>/media/<id>?t=…`) goes
  straight into `<img>/<audio>/<video>`. Supports HTTP range for seeking.
- **What is NOT stored — panel crops and panel audio.** Only inputs and final
  outputs are assets: raw chapter images, chapter/recap videos, thumbnails,
  character refs. Intermediates are derived on demand instead, because the
  video already contains them:
  - *Panel images*: `panels.bbox*` + the chapter raw image are the panel.
    `main/shared/media/panelImage.ts` cuts it on demand. The http route (`/panel/<panelId>`)
    serves `panelCropCachedFile()`, a JPEG cached under `storage/cache/panels/` keyed by bbox (so a
    bbox edit is a new file; nothing sweeps old ones yet),
    `panelCropFile()` for consumers needing a real path (ffmpeg),
    which delete it right after. A bbox edit needs no re-crop or invalidation.
  - *Panel audio*: `audio_results` holds only metadata (duration/pause drive
    clip timing); the wav sits in `storage/tmp` at `panelAudioPath(panelId)`
    and `ensurePanelAudio()` re-synthesizes from `narration_results` whenever
    it's missing. So the video stage still works after a restart — it just
    re-runs Kokoro for that chapter first. A billed voice's wav (ElevenLabs,
    OpenRouter, Sarvam) is the exception: kept in `storage/voice/`, since
    re-voicing it costs money (`shared/storage/paths.ts` `panelAudioFiles`).
- **Why an http server, not a `media://` custom protocol:** a custom scheme is
  rejected with `net::ERR_UNKNOWN_URL_SCHEME` when loaded cross-origin from the
  Next dev server's http origin. `127.0.0.1` is trustworthy (no mixed-content
  block) and works in dev and packaged builds. Don't re-attempt the custom protocol.
- The main process reads/writes files directly via `fs` for processing (agents,
  ffmpeg, hashing) — it never needs the http server or IPC for its own access.

## Gotchas (these cost real time — read before changing deps/build)

- **pnpm blocks dependency build scripts.** Anything needing a postinstall/native build must be
  listed in `pnpm.onlyBuiltDependencies` in the ROOT `package.json`.
- **No native rebuild, on purpose.** All three native modules are N-API prebuilds that load in
  Electron as installed (verified on 44: better-sqlite3 loads its `prebuilds/` before any
  `build/`). There is no `electron-rebuild` postinstall, and `electron-builder.yml` keeps
  `npmRebuild: false` (its `install-app-deps` also hits a node-gyp symlink bug on this machine).
  If a future native dep is NOT N-API, it needs `@electron/rebuild` back.
- **Electron 42+ downloads its binary on first run, not at install.** The first `pnpm dev` after
  a fresh install prints "Downloading Electron binary..."; if nextron's watcher restarts main
  during that download, the second launch exits 1. Just run `pnpm dev` again.
- **Electron 44 segfaults on native Wayland on this machine** as soon as a window opens, so the
  `dev` script passes `--ozone-platform=x11`. Launching Electron by hand (tests, the packaged
  binary) needs the same flag here.
- **sharp segfaults under `ELECTRON_RUN_AS_NODE=1`** on Linux (Electron 44 and 35 alike), while it
  works in a real Electron main process and its worker threads. So test sharp code with plain
  `node` or a real Electron app, never Electron-as-node. The packaged app can't run as node anyway (fuse).
- **Stale `renderer/.next` cache** can make `next dev` serve an old page and hide your changes.
  If the running UI doesn't match the code, `rm -rf renderer/.next` and restart. **Running
  `next build renderer` by hand is a reliable way to cause this**: `renderer/next.config.js`
  picks `distDir` from `NODE_ENV`, and the build writes production artefacts into `.next`
  anyway (setting `NODE_ENV=production` yourself does not stop it) — after which `next dev`
  serves 404s for pages it can no longer find. Typecheck with `pnpm typecheck`; if you must
  build, stop dev first and `rm -rf renderer/.next` afterwards.
- **`pnpm build` does NOT typecheck main.** Nextron 10 compiles main with ts-loader in
  `transpileOnly` mode, using its own TypeScript 6 (types stripped, not checked). Run
  `pnpm typecheck` (our TS 5.9) to catch main-process type errors. TS 6 rejects `baseUrl`, which is
  why the root `tsconfig.json` has none; `paths` are `./`-relative.
- **`@langchain/*` packages share one `@langchain/core` and pin it tightly.** `@langchain/openai`
  peer-requires `core ^1.2.9` while `@langchain/google-genai` only needs `^1.2.0`, so installing
  openai against the older core builds fine and then dies at Electron startup with
  `ERR_PACKAGE_PATH_NOT_EXPORTED: './utils/gateway'`. Nextron marks every dependency as a webpack
  external, so langchain is resolved from `node_modules` at RUNTIME — `pnpm build` and
  `pnpm typecheck` both pass while the app cannot boot. Bump `core` to satisfy the strictest peer,
  and re-check that `structured_output.cjs` still has the `{ parsed: () => null }` fallback that
  `generateStructured` depends on.
- **Provider, model and API key are Settings rows in the DB, not env vars.** Each stage runs a
  *slot* (`shared/settings/slots.ts`); `new LLMService({ slot })` resolves provider + model +
  thinking + key from `app_settings` when constructed, so a change applies from the next stage
  with no restart. There is deliberately NO `.env` fallback: an unset slot or key throws a
  `SettingsError` naming the Settings row, and the stage fails before its first call. Construct
  every model a flow needs BEFORE its first paid call (thumbnail.ts does) so a missing one
  doesn't waste the calls before it. Keys are `safeStorage`-encrypted; on Linux with no
  keyring the backend is `basic_text` (a hardcoded password), which counts as NOT encrypted and
  is shown as such. Model lists: OpenRouter's `GET /models` **omits image models** —
  `?output_modalities=all` returns them (628 vs 458, verified); Sarvam's `/v1/models` is
  public; Gemini's needs the key, so listing it is the key check.
  Sarvam's chat API is OpenAI-compatible,
  so it reuses `ChatOpenAI` with `baseURL=https://api.sarvam.ai/v1` — there is no JS LangChain
  package for it (`langchain-sarvam` is Python-only) and adding one would buy nothing. It takes
  `reasoning_effort` top-level, not OpenRouter's nested `reasoning.effort`, and none of the
  `provider` routing applies (it serves its own model — no host pool to pin or deny).
  **sarvam-105b is TEXT-ONLY, and "Sarvam Vision" is a document-OCR job API, not a VLM** — so
  the vision and thumbnail-prompt slots don't offer Sarvam — the chat endpoint rejects
  an array `content` outright (`Input should be a valid string`), and Document AI's `digitise`/
  `extract` take no prompt at all, only a field schema. **Its reasoning is always on and cannot
  be disabled**, so `reasoning_effort` and `maxTokens` are sent on every Sarvam request rather
  than being optional (a slot's thinking 'off' sends `SARVAM_REASONING_EFFORT`): unset, a
  two-field schema call burns the whole 2048-token default on reasoning and returns
  `content: null`, which surfaces here as a schema-ignored failure. Budget for latency too —
  ~17s for a trivial structured call at `low`. Two things do NOT carry across providers:
  `withStructuredOutput` needs tool-calling or `json_schema`, which most creative finetunes
  lack — those take the schema-in-prompt path in `generateStructured` — and
  `thinkingConfig` is Gemini-only.
- **tRPC is pinned to v10** (`@trpc/*@10`) because electron-trpc 0.7.1 targets v10. Don't bump
  to v11 without replacing/verifying electron-trpc.
- **The tRPC client must be created lazily** (`getTrpc()`), never at renderer module top-level:
  `ipcLink()` needs `window.electronTRPC`, which is absent during Next SSR/export and would crash
  the page. The window runs `sandbox: true` (`core/window.ts`): the built preload requires only
  `electron`, so never import a Node builtin into `main/preload.ts`.
- **electron-unhandled is pinned to v4 and electron-store to v8** — their next majors are ESM-only and
  can't be `require`d in nextron's CommonJS main bundle. Same trap applies to any sindresorhus dep
  (electron-serve 2+ too, which is why `core/serve.ts` exists); check for a CJS build first.
- **Don't run `pnpm dev` while installing deps / editing main files.** Nextron restarts the main
  process on every save — and on any `package.json` change, so even `pnpm add --ignore-scripts`
  of a renderer-only package (fonts) restarts it and kills a running stage, and a native rebuild mid-run can leave a half-built binary → hard crash.
  Two more consequences worth knowing: a save mid-pipeline **kills the running stage** (an
  in-flight ffmpeg/TTS run dies with it, and `cleanupTmp()` then wipes scratch on the new
  process's startup), and the restart races the old process for `--remote-debugging-port`/
  `--inspect` — if the log says `Cannot start http server for devtools` / `address already in
  use`, the app is running but has no CDP. Stop it fully and start again rather than trusting
  that instance.
- **`main/main.ts` and `main/preload.ts` cannot move.** Nextron hard-codes those two paths as
  its entries (only the parent dir is configurable, via `mainSrcDir` in nextron.config.js).
  Everything else they need lives in `main/core/`. Nextron 10's `webpack()` hook sees only the
  main config (the worker entries go there); the preload is built separately. `startupDelay:
  10000` in nextron.config.js is required: nextron 10 defaults it to 0 and dev gives up on the renderer.
- **The packaged renderer is served by `core/serve.ts`** (`protocol.handle('app')`), not
  electron-serve: its `registerFileProtocol` is deprecated and its v2+ is ESM-only. It refuses
  any path outside `app/` (a `..%2f` request is NOT collapsed by URL parsing; the guard is what
  stops it).
- **Don't add a `resolve.alias` for `~/` in nextron.config.js.** Nextron already installs
  tsconfig-paths-webpack-plugin, so tsconfig.json's `paths` is the single source of truth. A
  second mapping just gives you two places to drift.
- Generated/ignored dirs: `app/`, `dist/`, `renderer/.next/`. Don't commit or hand-edit them.

## Conventions

- **Logging and errors (beta audit trail → `main.log`).** Every tRPC call is logged by the middleware in
  `main/trpc/trpc.ts` (inputs redacted by `core/logSummary.ts`), so a feature gets that for free. In `main/`
  log with `log`/`console` (both reach the file) and never swallow a `catch` without at least a `warn`; only
  cleanup `rm` may stay empty. In `renderer/` never write an empty `.catch` or a bare `console.error`: use
  `reportError(where, err)` from `@/lib/report` (logged + toasted) or `{ toast: false }` for what the user
  never sees. `shared/` code that checks run under plain node uses `console.*`, not `core/logger`.

- TypeScript throughout; keep `pnpm typecheck` green.
- **Add shadcn components from `apps/desktop`** with `pnpm dlx shadcn@latest add <name>`. Use `--dry-run` first
  to preview, and stop `pnpm dev` first because it edits `package.json`.
  - Don't hand-write shadcn components.
  - Registry components import `cn` from the `cn` npm package, and `@/lib/utils` re-exports it, so both
    import paths work.
  - After adding, restyle only the surfaces to the design language (e.g. popovers use `rounded-xl shadow-lg`, like
    `select.tsx`). Keep the rest as upstream ships it.
- Style with theme tokens (`bg-background`, `text-muted-foreground`, …), not hardcoded colors.
- **Design language ("ink & paper", in `globals.css`)**: white sheets on a warm table (the gaps
  are panel gutters), ink for text and the primary action, and ONE saturated colour, the seal
  (`brand`), kept for what is running, review checkpoints, focus and the logo. Each stage has a
  pastel tile (`tile-<stage>`). Figtree for UI, Newsreader serif for titles and anything the
  narrator says, Geist Mono for ids. Narration always sits in a `.caption-box` (a manhua caption)
  and nothing else does; panel numbers are `.order-tag`s; `.screentone` fills any slot with no
  image yet; `.squiggle` marks a review stop. Buttons and tabs are pills; 13px UI text;
  `secondary` is the everyday button. The sidebar is a 48px rail that opens over the page on
  hover/focus. Loading states are skeletons shaped like the content (`LoadingState shape=`).
  Theme follows the OS by default; the editor is always dark (a nested `.dark` — which is why
  `.dark` redeclares the `var(--foreground)` aliases).
- A feature owns its own tRPC router (`features/<name>/router.ts`, or `routers/` when it has
  several); `main/trpc/router.ts` only stitches them together. Backend logic stays in `main/`,
  never in the renderer.
- **Where new code goes — ask "which feature owns this?" first, not "what kind of code is this?"**
  A new narrator personality → `features/narration/prompts/personality/`. A new thumbnail
  compositing step → `features/thumbnail/`. A whole new pipeline stage → a new `features/<name>/`
  plus an entry in `STAGE_ORDER`. Only put something in `shared/` once **three** features need it;
  two features sharing a helper is not yet a shared abstraction, and a premature `shared/` is how
  the old layer-first tree grew.
- `shared/` and `core/` must never import from `features/` or `pipeline/`. That one-way rule is
  what stops the tree collapsing back into a mutually-referencing blob.
- ffmpeg → `child_process.spawn` (not worker_threads). CPU-bound JS → piscina pool (planned).
  Heavy Python-only ML models → likely a Python sidecar, decided per-component.

## Claude Code setup (`.claude/`, `.mcp.json`)

All committed, so the whole tree comes with the repo.

**Skills** — `.claude/skills/<name>/SKILL.md`, invocable as `/<name>` or picked up automatically:

| Skill | For |
| ----- | --- |
| `add-pipeline-stage` | New `features/<name>/` folder, its router, its `STAGE_ORDER` entry. Encodes the feature-first rules and the `~/`-vs-relative import direction. |
| `add-check-script`   | Writing a `tools/checks/*.check.ts`. The desktop has no test framework, on purpose; this skill is the convention and its constraints (no `~/`, no electron, no live DB). `apps/api` (vitest) and `apps/web` (Playwright) do use real frameworks. |
| `delegate-stage`     | Big multi-part work: split it into stages, have the `stage-implementer` agent (Sonnet) build each stage, then verify every stage yourself before starting the next. Covers the brief template, the verify checklist, and the traps found building auth. |

**Agents** (`.claude/agents/`):
- `stage-implementer` runs on Sonnet and has the hard rules built in: no deploy or `--remote`, no commit, no paid pipeline runs, stop if `pnpm dev` is running, additive edits in a dirty tree, and `.env` read by key. Its briefs therefore only need the scope and the checks.

**Hooks** — `.claude/settings.json`:

- `PreToolUse` on Write/Edit **blocks** edits to generated files: `apps/desktop/{app,dist,renderer/.next,drizzle}` and `apps/api/drizzle`.
- `PreToolUse` on Read **blocks** reading the root `.env` in full. Agents grep single keys instead.
- `PostToolUse` on Write/Edit typechecks the app you touched, in the background, and interrupts only on failure:
  - `apps/desktop/{main,renderer}` → `pnpm typecheck`;
  - `apps/api` and `apps/web` → their own typecheck.
- The desktop hook exists because `pnpm build` does **not** typecheck main (ts-loader transpiles only), so nothing else catches a main-process type error before runtime. It takes about 9 s and never blocks an edit.

**MCP** — `.mcp.json` registers [context7](https://context7.com) (live library docs). The
Gotchas section above is largely a list of version-pinning traps (tRPC v10, `@langchain/core`
peer ranges, electron-unhandled v4, electron-store v8); context7 is for checking an
API against the version actually installed rather than from memory.

**Plugin skills worth reaching for here** (already installed, no setup needed):

- `ponytail:ponytail` — the default working mode; `ponytail:ponytail-review` on a diff and
  `ponytail:ponytail-audit` on the tree when hunting for things to delete.
- `engineering-skills:senior-computer-vision` — the `ml/` ONNX path: YOLO panel/face detection,
  CLIP embeddings, thresholds, inference cost.
- `engineering-skills:senior-prompt-engineer` — `features/*/prompts/` and `tools/evals/`; eval-driven
  prompt iteration rather than eyeballing one chapter.
- `engineering-skills:senior-frontend` — `renderer/` (Next 14 Pages Router, React 18, Tailwind v4).
- `engineering-advanced-skills:sql-database-assistant` — Drizzle schema and query work.
