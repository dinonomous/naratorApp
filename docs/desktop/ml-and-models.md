# ML and models

Local ONNX inference (`main/ml/`: sessions, execution providers, piscina worker pool, workers) and model delivery (`main/features/models/`: manifest, encrypted download, keys in memory, the resolver injected into the pool).

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/ml/session.ts` | `createSession`, `ManagedSession`: provider cascade and runtime CPU fallback |
| `apps/desktop/main/ml/workerPool.ts` | Lazy piscina pools, `MODEL_FILES`, `setModelSource`, `runGpuInference`, `shutdownWorkerPools` |
| `apps/desktop/main/ml/inferenceQueue.ts` | `runSerialized`: one GPU inference at a time, process-wide, with an idle gap |
| `apps/desktop/main/ml/modelSource.ts` | `ModelSource` type (`path`, optional `key`/`aad`/`version`); a leaf so workers can import it |
| `apps/desktop/main/ml/onnx.ts` | `modelPath()`: the plain-file location in dev/packaged resources |
| `apps/desktop/main/ml/modelFormat.ts` | `.enc` format (AES-256-GCM) and key wrapping. Import-free |
| `apps/desktop/main/ml/npz.ts` | Dependency-free `.npz` reader (Kokoro voices) |
| `apps/desktop/main/ml/kokoroVocab.json` | Kokoro phoneme vocabulary |
| `apps/desktop/main/ml/workers/yolo.worker.ts` | YOLOX detection: the panel model and the frame model (one script, two pools) |
| `apps/desktop/main/ml/workers/facebubble.worker.ts` | RF-DETR face / bubble / free-text detection |
| `apps/desktop/main/ml/workers/cleaning.worker.ts` | The text models: reading text-only panels (`{read: true}`) and text removal (detector + LaMa) |
| `apps/desktop/main/ml/ppocr.ts`, `ocrDecode.ts` | PP-OCR forward passes and the pure decode (CTC, unclip, reading order) |
| `apps/desktop/main/ml/lamaInpaint.ts` | LaMa windowing and write-back; the model call is injected |
| `apps/desktop/main/ml/workers/clip.worker.ts` | CLIP vision tower for face embeddings |
| `apps/desktop/main/ml/workers/kokoro.worker.ts` | Kokoro TTS synthesis |
| `apps/desktop/main/ml/workers/align.worker.ts` | The subtitle aligner: resample 24 to 16 kHz, mel features, CTC model (`getAlignPool()`) |
| `apps/desktop/main/features/models/store.ts` | Model store: manifest sync, download, verify, keys, `resolveModelSource` |
| `apps/desktop/main/features/models/layout.ts` | Pure helpers: version compare, on-disk layout, prune rule |
| `apps/desktop/main/features/models/router.ts` | `models.status/events/retry/openWebUrl` |
| `apps/desktop/renderer/components/models/ModelDownloadDialog.tsx` | The download/update dialog (mounted from `_app.tsx`) |
| `apps/desktop/renderer/components/models/ModelDownloadIndicator.tsx` | Compact download indicator |
| `apps/desktop/renderer/hooks/useModelStatus.ts` | Seeds from `models.status`, then follows `models.events` |
| `apps/desktop/nextron.config.js` | Adds the worker files (yolo, facebubble, clip, kokoro, cleaning, align) as webpack entries |

## Models

`MODEL_FILES` in `workerPool.ts` is the registry of names to files:

| Name | File | Used by | Pool |
|---|---|---|---|
| `frame-detector` | `frame_detector.onnx` (YOLOX-S 960×640, trained on the hand video frames in `training/framing`, [docs/training/framing.md](../training/framing.md)) | the auto video frame (`features/chunking/frame.ts`); optional: without it castId's rule frames | `getFramePool()` (1 thread, reuses `yolo.worker.js`) |
| `panel-detector` | `panel_detector.onnx` (YOLOX-S 1280×256, Apache-2.0 code, our own labels; trained in `training/panels`, [docs/training/panels.md](../training/panels.md)) | chunking (`features/chunking/chunk.ts`, via `ml/panelDetect.ts`) | `getYoloPool()` (1 thread). Replaced the AGPL `best.onnx` in app 1.0.1 |
| `facebubble` | `facebubble.onnx` (RF-DETR 768: `face`, `bubble`, `text_free`; Apache-2.0 code, trained by us) | cast (`features/cast/faceMatch.ts` `detectPanel`) | `getFacebubblePool()` (1 thread, `facebubble.worker.ts`). Replaces `face-detector`/`anime-face-detector.onnx` (AGPL, removed). Its labels came from teachers including an AGPL face model, so publishing it is a counsel item ([plan 09](../plans/desktop/09-model-ownership.md)) |
| `face-embed` | `vision_model.onnx` (CLIP ViT-B/32 vision tower) | cast (`features/cast/faceEmbedding.ts`) | `getFaceEmbedPool()` (1 thread, batched) |
| `kokoro` | `kokoro-v1.0.onnx` | tts (`features/tts/ttsSynth.ts`) | `getKokoroPool()` (`TTS_PARALLEL_WORKERS` threads) |
| `kokoro-voices` | `voices-v1.0.bin` (an `.npz`) | tts | same pool |
| `text-detector` | `ppocrv5_det.onnx` (PP-OCRv5 mobile, multilingual, Apache-2.0) | finds text: video text removal (`features/cleaning`) and reading text-only panels (`features/vision/textOnly.ts`) | `getCleaningPool()` (shared serialized worker) |
| `text-recognizer` | `ppocrv5_en_rec.onnx` (PP-OCRv5 English mobile, Apache-2.0; dictionary in `main/ml/ppocrv5EnDict.json`) | reads text-only panels (not used by text removal) | same pool |
| `lama` | `anime_lama_fp32.onnx` (AnimeMangaInpainting weights, MIT, in Carve's fp32 LaMa graph, Apache-2.0; GPU when available) | paints out all removed text (`ml/lamaInpaint.ts`) | same pool |
| `aligner-en` | `aligner_en_int8.onnx` (NVIDIA parakeet-tdt_ctc-110m, CTC head, int8, CC-BY-4.0; `tools/models/export-aligner.py`; its vocab is embedded in `features/subtitles/align/vocab.json`, so there is no second name) | English subtitle word timing (`features/subtitles/align`, plan 25); optional: a missing model makes the aligner report "unavailable" | `getAlignPool()` (1 thread, CPU, `align.worker.ts` does resample + mel + model) |

In a dev checkout these are `apps/desktop/resources/models/*` (LFS objects, except our own models and the text models, which are gitignored; the OCR pair is built by `apps/desktop/tools/models/build-cleaning-models.sh`). The delivered app does not ship them; see below.

## Why a worker pool

`session.run()` in onnxruntime-node is synchronous under its promise: it holds the calling thread for the whole forward pass (measured: zero timer ticks during a 3.3 s run). Called on the main thread it freezes IPC and the UI (a chapter's ~100 faces once froze the whole app). So every model call lives in a piscina worker.

- Worker files must be real `.js` on disk (Node's `Worker` needs a path), so `nextron.config.js` compiles each as its own webpack entry to `app/ml/workers/<name>.js`; `workerFile()` resolves them from `__dirname` of the bundled `main.js`.
- Workers must never import `core/config.ts` (it imports electron). Tuning is resolved on the main thread and passed in `workerData` (`model`, `label`, `tuning`). The type-only `ModelSource` lives in its own leaf file for the same reason.
- Pools are created lazily on first use and torn down in `before-quit` (`shutdownWorkerPools`) so no worker or session outlives the app.
- Pool shapes are measured decisions: the detectors, CLIP and the text models are one thread each (a second thread would mean a second session and two GPU clients contending for one device); Kokoro is a wide pool of single-threaded sessions (8 single-threaded sessions beat 4 default-threaded ones, 10.4 s vs 17.2 s over 24 synths).
- **Every pool releases idle workers** (`IDLE_RELEASE`: `minThreads: 0`, `idleTimeout: 60 s`). Sessions do not share weights (a Kokoro one is ~670 MB, measured 2026-10-15), and Electron caps one process's native heap at ~15 GB and dies with SIGTRAP past it: 8 idle Kokoro workers beside a clean or video stage crossed it. The price is reloading a model when the next stage needs it.
- The YOLO worker returns decoded, NMS'd **boxes**, not the raw head tensor, so two small objects cross the thread boundary instead of a 170,000-float `[1,5,34000]` tensor. Cross-window `pickPanels` remains the chunk stage's job.

## Sessions and execution providers (`session.ts`)

`createSession(source, label, tuning)` opens an ONNX session on the fastest provider the machine actually has, trying a list in order: `cuda`, `webgpu`, `cpu`. Each fails cleanly at creation when its runtime is absent, so no capability probing is needed. WebGPU (Dawn, bundled for every platform) is what makes GPU the default on an arbitrary machine (panel/face model: webgpu 1.33 s vs cpu 2.27 s per panel; CLIP batch 8: 85 ms vs 206 ms).

- **Override**: `ONNX_EXECUTION_PROVIDERS` (comma list, in order) replaces the cascade everywhere. It is read straight from `process.env` in the worker, not via config.
- **Per-model tuning** (`SessionTuning`): `providers` replaces the default list for a model measured slower on GPU (Kokoro: `TTS_EXECUTION_PROVIDERS`, default `cpu`; its graph is 2,337 small sequential nodes bound by dispatch, 24-40% slower on WebGPU). Cast and the text models use `CAST_EXECUTION_PROVIDERS` (empty = default cascade). `intraOpNumThreads` pins ORT's thread pool; Kokoro uses 1 per session, the others `CAST_ONNX_THREADS` (default half the logical CPUs, i.e. the physical cores on an SMT machine: one LaMa window took 7.4 s at 8 threads and 11.3 s at 14 on an 8c/16t Ryzen).
- **`ByteSource`** is always a function returning a path or plaintext bytes, so a caller never holds the plaintext and `ManagedSession` can call it again on a CPU reopen (which decrypts again).
- **`ManagedSession`** (used by every worker but Kokoro): creation succeeding proves nothing about the provider. WebGPU can open fine and then fail per run (observed on an AMD iGPU as `Command encoding already finished`, eventually a SIGTRAP that killed the app). The first failing run is treated as a verdict on the provider: the session reopens on `cpu` for the rest of the process and never returns to the GPU. A cpu failure is a real error and is rethrown. The Kokoro worker uses plain `createSession` (CPU by default) and does not have this fallback.

## GPU inference queue (`inferenceQueue.ts`)

`runGpuInference(pool, task)` chains every inference of every pool that may run on the GPU (panel and frame detection, facebubble, CLIP, the cleaning worker) on one promise. A pool that bypasses it crashes the app when its pass overlaps another's (a chunk run beside another chapter's OCR segfaulted onnxruntime). So: never two ONNX devices encoding at once (that is where Dawn failed), plus an idle gap after each run (Settings → Performance: 400 / 150 / 0 ms for Quiet / Balanced / Fast) so a laptop GPU that also draws the desktop is not starved. The chain survives a failed run and does not hold results. The module is import-free (the gap is passed in) so `apps/desktop/tools/checks/inferenceQueue.check.ts` can run it. The gap is a fixed pause, not a scheduler; onnxruntime-node exposes no GPU priority knob.

## Model delivery

Design and threat model: [LICENSING](../LICENSING.md) §5 and §7, publishing runbook in [INFRA](../INFRA.md). The service side is `apps/api`.

### Modes

| | Source of model bytes |
|---|---|
| Dev (default) | Plain `resources/models/<file>` via `modelPath()`. The store is inert |
| `NARATOR_MODELS=remote` in dev, or any **packaged** app (`MODELS_REMOTE`) | Download from `apps/api` after sign-in into `userData/models/<name>/<version>/` |

`MODELS_REMOTE = app.isPackaged || NARATOR_MODELS=remote` is a separate flag from `AUTH_REQUIRED`, so auth can be tested in dev without publishing models.

### How the resolver is injected

`ml/workerPool.ts` defaults `resolveModel` to the plain dev file. `main.ts` calls `setModelSource(resolveModelSource)` so pools ask the store instead. `ml/` therefore never imports `features/models` (dependency direction). The resolver runs when a pool is **created** (first use), and hands the worker a `ModelSource` in `workerData`.

`resolveModelSource(name)` behaviour:

- Not `MODELS_REMOTE`: plain path.
- State `update_required` or `signed_out`: throws a message naming what to do.
- Name absent from the manifest: unpackaged dev falls back to the plain file; packaged throws ("not available for this app version", or "model list has not loaded yet").
- Entry not `ready`: throws `Models are still downloading (<name> <pct>%)`, which surfaces as that stage's own error.
- Encrypted but no key in memory: throws "Sign in to unlock models".
- Otherwise returns `{ path, key, aad: "<name>@<version>", version }`.

`requireModelsReady()` is a start-of-run gate next to `requireSignedIn()` in `pipeline.run` and `pipeline.runChunk`. It only checks the *global* state; per-model readiness is deliberately left to `resolveModelSource`, so a chunk waiting on the panel detector does not block stages that need other, already-ready models.

### Sync, download, verify

```
signed_in ──► syncManifest()  GET /v1/models   (header x-app-version)
                 │  updateRequired ─► state update_required (blocking dialog)
                 ▼
             mergeManifest ─► keys map (memory only) + entries
                 │  first manifest of the process only: prune version folders the manifest no longer names
                 ▼
             downloadPending: smallest first, sequential
                 per model:  verifying (existing file matches size+sha256? ─► ready)
                             downloading ─► <file>[.enc].part  (Range resume from .part size)
                             verifying   ─► sha256 of the .part must equal manifest
                             rename .part ─► final;  status ready;  track('model_download_completed')
```

- Manifest fields: `name, version, file, url, sha256, size, encrypted, key?` plus top-level `minAppVersion`, `updateRequired`. Same-origin URLs (`url.startsWith(API_URL)`, R2-hosted blobs) go through `apiFetch` (bearer token); others (per `apps/api/README.md`, Kokoro is an external URL such as GitHub) through plain `fetch`. The API only returns keys to bearer-authenticated callers and audits/rate-limits `/v1/models` per device.
- **Resume**: a `.part` shorter than the expected size is resumed with `Range: bytes=N-` (a `206` appends). A `.part` at or beyond full size, or a `416`, is deleted and restarted. A checksum mismatch deletes the `.part` and errors the entry.
- **Verification is sha256 of the *ciphertext*** as stored (`.enc`), against the manifest. An already-present file is re-verified once per process before it is trusted (catches corruption/tampering).
- **Version bump = not ready.** A different version for a name resets the entry to `pending`. The server only ever returns a key for the newest version, so an old file becomes undecryptable the moment a new one is published. A lower version never displaces an already-`ready` one.
- A name that drops out of the manifest is removed from `entries`.
- **Pruning** (`foldersToPrune`) runs only on the first successful manifest per process, before any pool could have opened a folder, and never touches folders the manifest names (so a `.part` survives and resumes).
- **State machine** (`ModelsState`): `idle`, `checking`, `downloading`, `ready`, `update_required`, `error`, `signed_out`. Re-verifying files already on disk reports `checking`, not `downloading`, so the dialog does not pop on every launch (`fetchingBytes` flag).
- `models.retry` resets `error` entries to `pending` and re-syncs. Sign-out clears the key map and sets `signed_out`.
- `compareVersions` is numeric dot-by-dot (so `2026.9.1` sorts below `2026.10.1`); it deliberately duplicates `apps/api/src/utils/version.ts` because the two only need to agree on the rule.

### Encryption and keys

- `.enc` layout (`ml/modelFormat.ts`): `"NRM1"(4) | iv(12) | GCM tag(16) | ciphertext`, AES-256-GCM. The AAD is `name@version`, derived on both sides and never stored, which stops a file being swapped for another model or an older version. `decryptModel` throws on bad magic, wrong key, wrong AAD, or any flipped byte.
- Keys are wrapped under `MODEL_KEY_MASTER` server-side with WebCrypto (`wrapKey`/`unwrapKey`; `apps/api` runs on Cloudflare, which has no `node:crypto` cipher API, so both sides use one implementation). The desktop receives the **unwrapped** per-model key (base64) in the manifest response over TLS, for an entitled, signed-in device.
- **Keys live only in `keys` (a `Map` in `store.ts`), in memory.** They are never logged, never written to disk, and the renderer status type `ModelStatusEntry` has no key field, so a key cannot reach the renderer by accident.
- The key travels main -> worker in `workerData`. Every worker but Kokoro builds a `ByteSource` that decrypts the whole file into a `Buffer` on each open (and each CPU reopen); the plaintext is a local binding, not a stored field.
- **Kokoro is never encrypted**, and its worker ignores `key`/`aad` (it reads the path directly). If Kokoro were ever published as encrypted, the worker would need the same `ByteSource` treatment.
- Packaged-only hardening that supports this (Electron fuses that disable `runAsNode` and inspect flags, stripped source maps) is described in [Build and packaging](build-and-packaging.md).

### CLIP versions and stored vectors

`embeddingModel()` (`features/cast/faceEmbedding.ts`) tags every stored vector with `face-embed@<version>` from `modelVersion('face-embed')`, so a new published model version invalidates old vectors automatically. While the model is still downloading, `modelVersion()` **throws** rather than falling back to the dev string: a fallback would tag fresh vectors as the old space and silently stale them when the download finishes. A dev machine with no remote model tags by the file's own sha256 (`devModelHash`): the stock CLIP keeps the fixed `clip-vit-base-patch32/vision` string so existing dev vectors stay valid, and any other file (a fine-tune dropped in to test, plan 16) gets `face-embed@dev-<hash>`. After an encoder change `refreshSeriesEmbeddings` re-encodes stored panel faces in place (same boxes, names and groups) and rebuilds the reference vectors; the naming and grouping thresholds follow the loaded encoder (`faceMatch.operatingPoint`). Also note `modelVersion()` calls the resolver, so it throws the same "still downloading" errors.

### Renderer

`ModelDownloadDialog` (mounted once from `_app.tsx`, next to `AccountGate`) uses `useModelStatus()`. It opens on a **state transition** into `downloading`, `error` or `update_required`, not on every progress tick, so "Continue in background" sticks. `update_required` is blocking (no close, no escape); it links out via `models.openWebUrl`, which is fixed to `WEB_URL` rather than an arbitrary-URL opener. Progress is `received/size` summed over entries; `Retry` calls `models.retry`.

## Gotchas

- `apps/desktop/tools/checks/ttsPunct.check.mjs` is plain ESM (not compiled with the other checks) because `phonemizer` is an emscripten bundle that throws when `require`d. It reads the regex out of `kokoro.worker.ts` as text because the worker destructures `workerData` at load and throws outside a pool. `pnpm check` runs it after the compiled checks.
- `onnxruntime-node` and the pool's native deps must stay resolvable at runtime; see [Build and packaging](build-and-packaging.md).
- Editing `main/ml/workers/*` needs a dev restart; workers are separate bundles.
- A CI build without LFS ships 133-byte pointer files as models (see [BUILD](../BUILD.md)); that note predates model delivery, because the shipped installer no longer contains models at all.
- `LICENSING.md` §7.2 names the store `main/ml/modelStore.ts`; the implementation is `main/features/models/store.ts`.
