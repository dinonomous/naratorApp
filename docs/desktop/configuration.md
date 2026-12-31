# Configuration

Every environment variable and tuning knob in `main/core/config.ts` (plus the few read elsewhere), with defaults and effects, and what differs between `pnpm dev` and a packaged build.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/core/config.ts` | All env-backed knobs: `config`, `castConfig`, `chunkerConfig`, `scraperConfig`, `videoConfig`, `thumbnailConfig`, `videoEncodeSettings()`, and the `API_URL`/`WEB_URL`/`AUTH_REQUIRED`/`MODELS_REMOTE` constants |
| `apps/desktop/.env.example` | Documented template for the `.env` tuning knobs |
| `apps/desktop/main/ml/session.ts` | Reads `ONNX_EXECUTION_PROVIDERS` directly |
| `apps/desktop/main/shared/media/ffmpeg.ts` | Reads `FFMPEG_PATH`, `FFPROBE_PATH` |
| `apps/desktop/main/features/sources/puppeteer/genericScraper.ts` | Reads `PUPPETEER_EXECUTABLE_PATH` |
| `apps/desktop/main/features/music/music.config.ts`, `main/features/narration/pacing.config.ts` | Code-level calibration constants (not env) |
| `apps/desktop/main/trpc/system.ts` | `system.info`: read-only report of the effective values for the Settings page |

## How configuration is loaded

`config.ts` runs `dotenv.config` **at import time**, once, and every value below is read once then. Changing `.env` needs an app restart (this is also why `system.info` reports values rather than editing them).

| Build | `.env` files read (first wins; dotenv never overwrites) |
|---|---|
| Dev | `apps/desktop/.env` (via `app.getAppPath()`). Real environment variables beat any file |
| Packaged | `<userData>/.env` (next to `app.db`), then `app.getAppPath()/.env`, which is inside the read-only `app.asar` and so effectively absent |

The dev branch deliberately skips the `userData` file: `config.ts` runs before `main.ts` moves `userData` to its `(development)` folder.

**Keys and models are not configuration.** Provider API keys and which provider/model/thinking each stage runs are set in the app and stored in `app_settings` ([LLM and settings](llm-and-settings.md)). `.env` is tuning only. (The header comment of `config.ts` still says "API keys, model names"; it is stale.)

Parsing helpers: `str` trims, `num` falls back to the default if unset or not finite, `bool` accepts `1|true|yes`. Invalid numbers silently fall back, so a typo does not error.

## Dev vs packaged

| | Dev (`pnpm dev`) | Packaged |
|---|---|---|
| `userData` | `<default> (development)` | default (`my-nextron-app`) |
| UI | `http://localhost:<port>/home` + DevTools | `app://./home` via `core/serve.ts` |
| `API_URL` | `NARATOR_API_URL` or `http://localhost:8787` | `https://narrator-api.dineshwar.me` (fixed) |
| `WEB_URL` | `NARATOR_WEB_URL` or `http://localhost:3000` | `https://narrator.dineshwar.me` (fixed) |
| `AUTH_REQUIRED` | off unless `NARATOR_AUTH=on` | on, except under `--smoke` (throwaway data, no network) |
| `MODELS_REMOTE` | off unless `NARATOR_MODELS=remote` | always on |
| Models | `resources/models/*` | downloaded after sign-in ([ML and models](ml-and-models.md)) |
| Crash handler | logs only | logs and shows a dialog |
| `.env` | `apps/desktop/.env` | `<userData>/.env` |
| Migrations folder | `<appPath>/drizzle` | `<resourcesPath>/drizzle` |
| Electron fuses | off (inspect/CDP available) | on ([Build and packaging](build-and-packaging.md)) |

## Account, models, endpoints

| Variable | Default | Effect |
|---|---|---|
| `NARATOR_AUTH` | unset | `on` gates the app behind sign-in in dev |
| `NARATOR_MODELS` | unset | `remote` downloads versioned models in dev instead of using `resources/models` |
| `NARATOR_API_URL` | `http://localhost:8787` | Dev API origin (`pnpm -C apps/api dev`) |
| `NARATOR_WEB_URL` | `http://localhost:3000` | Dev web origin (`pnpm -C apps/web dev`) |
| `NARATOR_TRACE_LLM` | off | Developer: append every model call's full prompt and response to `userData/traces/<series>/ch<NNN>.jsonl` (images as their size), each line carrying its `llm_calls` id. Prompts hold the chapter's text, hence off |

## Providers

| Variable | Default | Effect |
|---|---|---|
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | Chat, catalog, image and speech base URL (the remote transport reads it too) |
| `OPENROUTER_DENY_PROVIDERS` | `modelrun` | Comma list of OpenRouter hosts never routed to (`modelrun` returned empty results for image+schema requests). Set to empty to disable |
| `OPENROUTER_PREFER_PROVIDERS` | empty | Comma list used as `provider.order` (first choice, fallbacks stay on) so prompt caches can warm |
| `OPENCODE_BASE_URL` | `https://opencode.ai/inference/go/openai/v1` | OpenCode Go OpenAI-compatible chat base URL (personal API key from the Console) |
| `OPENCODE_MODELS_URL` | `https://opencode.ai/inference/go/v1/models` | OpenCode Go public model catalogue URL |
| `OPENCODE_USAGE_BASE_URL` | `https://opencode.ai/inference/go/v1` | OpenCode Go allowance meters base URL (`/usage` appended; rolling/weekly/monthly; personal API key) |
| `SARVAM_BASE_URL` | `https://api.sarvam.ai/v1` | Sarvam chat and catalog base URL |
| `SARVAM_REASONING_EFFORT` | `low` | `low|medium|high` (no "off"); sent on every Sarvam request |
| `SARVAM_MAX_TOKENS` | `96000` | Output cap shared with the prompt; 128000 itself is invalid |
| `SARVAM_TIMEOUT_MS` | `300000` | Per-request deadline (chat and the remote transport's TTS calls) |
| `RATE_LIMIT_RETRIES` | `6` | 429 budget, separate from transport retries |
| `STRUCTURED_VALIDATION_ATTEMPTS` | `2` | Schema-invalid retries before schema-in-prompt |

Why the Sarvam numbers are what they are is in [LLM and settings](llm-and-settings.md).

## Vision and narration

| Variable | Default | Effect |
|---|---|---|
| `PANEL_VISION_BATCH_SIZE` | `6` | Panels per vision request |
| `VISION_CONCURRENCY` | `4` | Vision batches of one chapter in flight; trades speed against rate limit |
| `PANEL_MAX_PX` | `768` | Panel **width** sent to vision (not a square box: width carries bubble text and tails) |
| `NARRATION_MEMORY_TIER_CHAPTERS` | `3` | Chapters kept as detailed summaries before folding into the rolling series summary |
| `NARRATION_WORDS_PER_PANEL` | `13` | Meant as the length dial for the whole video (22/panel produced 8.4 min on one 62-panel chapter; 13 lands near 5). **Not wired yet**: see [narration](stages/narration.md#gotchas) |

Fixed (not env): `recentWindow: 20`, `narrationBatchSize: 20`, `pipelineMaxRetries: 3`.

## TTS

| Variable | Default | Effect |
|---|---|---|
| `TTS_PROVIDER` | `kokoro` | Anything but `sarvam` means "follow the voice profile" (Kokoro or OpenRouter speech). `sarvam` forces Bulbul v3 (paid per character) for every series. Holding a Sarvam key does not switch it |
| `SARVAM_TTS_MODEL` | `bulbul:v3` | Bulbul model |
| `SARVAM_TTS_SPEAKER` | `varun` | Lowercase, case-sensitive speaker name |
| `TTS_PARALLEL_WORKERS` | `min(8, max(1, cpus-1))` | Configured synthesis ceiling; local Kokoro admission is further constrained by mode and RAM |
| `TTS_EXECUTION_PROVIDERS` | `cpu` | Kokoro providers (measured slower on WebGPU). `cuda,cpu` is how to re-test on a real CUDA box |

Voices, blend and per-emotion pacing used to be `TTS_VOICE_*` variables; they are now the **voice profile**, set in the app (app default in Settings, per series in the chapter's TTS view) and stored in `app_settings` / `series.voice_profile` ([TTS](stages/tts.md)). Bulbul has no voice blending, so the profile's emotion pull does nothing on the Sarvam path.

## Cast (face identification)

| Variable | Default | Effect |
|---|---|---|
| `CAST_FACE_MARGIN` | `0.20` | Extra crop margin around a face, on top of the facebubble model's own face expansion |
| `CAST_GROUP_SIM` | `0.40` | Average-linkage cut for "one person" within a chapter, for the stock encoder (a fine-tuned encoder uses its own, `faceMatch.operatingPoint`) |
| `CAST_MIN_FACE_PX` | `32` | Shorter side below which a face is recorded but not identified |
| `CAST_PANEL_CONCURRENCY` | `2` | Panels whose crop+encode may overlap a detector pass |
| `CAST_EXECUTION_PROVIDERS` | empty | Empty = default cascade `cuda,webgpu,cpu`; `cpu` skips the GPU attempt |
| `CAST_ONNX_THREADS` | `max(1, floor(cpus/2))` | Image inference thread ceiling, also constrained by the selected Performance mode |

## Video and thumbnail

Settings → Performance (`main/shared/settings/performance.ts`, persisted as `app.performance`) controls local
model CPU budgets, Kokoro admission, alignment threads, FFmpeg concurrency/priority and GPU yielding. New work
adopts the mode; running native passes and FFmpeg children retain their settings. CPU thread changes reopen the
session at the next task boundary. `cpus` below uses `os.availableParallelism()`; all counts have a floor of one.

| Mode | FFmpeg jobs | Priority | GPU gap/pass | CPU model threads | Kokoro jobs before RAM/config cap |
|---|---|---|---|---|---|
| Quiet | `cpus/4`, max 4 | lowest | 400 ms | `cpus/4` | `cpus/4`, max 2 |
| Balanced | `cpus/2`, max 8 | below normal | 150 ms | `cpus/2` | `cpus/2`, max 4 |
| Fast | `cpus`, max 8 | normal | none | `cpus-1` | `cpus-1`, max 8 |

Alignment uses at most four threads and image models also respect `CAST_ONNX_THREADS`. Kokoro has one thread per
session and a conservative 768 MiB/session allowance, with at most a quarter of total RAM allocated to its pool
budget. Existing idle workers retire after 60 seconds; this is not a hard peak-memory guarantee. Concurrent panel
encoders use one output encoder thread. Other x264 re-encodes use the mode's CPU thread budget.

Eight FFmpeg jobs is a historical cap measured on one laptop, not a universal optimum. Preparation is also
bounded app-wide across chapter, intro and shorts renders. See [benchmark commands and validation](performance-benchmarks.md).
Online model concurrency is separate; these modes do not change model quality or remote billing settings.

| Variable | Default | Effect |
|---|---|---|
| `VIDEO_QUALITY` | unset | `preview` = `ultrafast`/crf 26; otherwise `veryfast`/crf 22 |
| `THUMBNAIL_REF_PANELS` | `3` | Panel crops sent to the prompt writer |
| `THUMBNAIL_SEND_REFERENCES` | `true` | Also send those crops to the image model (closer faces, more derivative art) |
| `THUMBNAIL_DIGEST_PANELS` | `30` | Panels per chapter in the hook-picking digest |
| `THUMBNAIL_DETAIL_CHAPTERS` | `10` | Chapters the hook pick reads in detail before a shortlist pass |
| `THUMBNAIL_SHORTLIST_WINDOW` | `25` | Chapter summaries per shortlist call |
| `THUMBNAIL_FIX_ROUNDS` | `2` | Repaints after the review finds a blocking problem; each is a paid image call plus one review. `0` = review only |

## Process-level

| Variable | Default | Effect |
|---|---|---|
| `ONNX_EXECUTION_PROVIDERS` | unset | Comma list overriding the provider order for every model. Read from `process.env` inside workers |
| `FFMPEG_PATH` / `FFPROBE_PATH` | `ffmpeg` / `ffprobe` on `PATH` | ffmpeg is not bundled; a packaged build can override without a code change |
| `PUPPETEER_EXECUTABLE_PATH` | unset | System Chrome for the generic scraper |
| `NODE_ENV` | set by nextron | `production` selects the packaged UI load path in `main.ts`; in the renderer it compiles out dev-only tools (speaker labelling) |
| `DERIVED_CACHE_MAX_BYTES` / `DERIVED_CACHE_MAX_IDLE_DAYS` | 1 GB / 30 | The derived cache's ceiling and idle eviction ([Data and storage](data-and-storage.md#derived-cache)). Read in `shared/storage/cache.ts`, which stays electron-free |

## Constants that are not env-backed

| Object | Contents |
|---|---|
| `chunkerConfig` | Window 4000, stride 2000, panel model input [1280, 256], conf 0.5, min panel height 100, edge clip margin 24; the frame model's input [960, 640], conf 0.01, NMS 0.5 |
| `scraperConfig` | Image selector, per-host selectors, viewport, user agent, waits, download concurrency/timeout/retries |
| `thumbnailConfig` | 1280x720 output |
| `castConfig.framing` | castId's auto-frame weights (`keepMin` 0, `lineThick`, `sizeSteps` 10, …), tuned against the hand frames by `pnpm eval:framing` |
| `cleaning.config.ts`, `intro.config.ts` | Text-removal and range-intro tuning, one reviewed file each ([Cleaning](stages/cleaning.md), [Video](stages/video.md#range-intro-plan-22)) |
| `music.config.ts`, `pacing.config.ts` | Music tuning and narration pacing: calibration reached by listening, kept in one reviewed file each ([Music](stages/music.md), [Narration](stages/narration.md)) |
| FPS / output resolution | Hard-coded in `kenBurnsGeometry.ts` to keep it pure |

## Gotchas

- `.env.example` documents only a subset of `config.ts`: it omits all `CAST_*`, `TTS_EXECUTION_PROVIDERS`, `OPENROUTER_DENY_PROVIDERS`, `OPENROUTER_PREFER_PROVIDERS`, `VIDEO_*`, `THUMBNAIL_*`, `NARRATION_WORDS_PER_PANEL`, `NARRATION_MEMORY_TIER_CHAPTERS`, `RATE_LIMIT_RETRIES`, `STRUCTURED_VALIDATION_ATTEMPTS` and `ONNX_EXECUTION_PROVIDERS`. Trust `config.ts`.
- `.env` is read once at import; restart after editing. In dev, saving `main/` files restarts Electron anyway.
- `TTS_PROVIDER=sarvam` bills per character; do not set it casually. There is no key-inferred switch.
- Workers cannot import `core/config.ts` (it imports electron); values a worker needs are resolved on the main thread and passed via `workerData`, except `ONNX_EXECUTION_PROVIDERS`, which they read from `process.env`.
- `system.info` reports only a subset of the knobs (batch sizes, workers, YOLO conf, recent window) plus storage and derived-cache sizes.
