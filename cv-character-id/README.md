# Character-ID Prototype

Standalone Node scripts, pure JS, no Python/sidecar process. Reads the app's real
SQLite DB + storage directory read-only. Not wired into the Electron app — see
[PLAN.md](PLAN.md) for the full background/brainstorm this implements.

Run from inside this folder (`node_modules` resolves up to the repo root, so no
separate `npm install` is needed — `better-sqlite3`, `sharp`, `onnxruntime-node`
are already project dependencies).

## Pipeline

```
manifest.json (from exportData.js)
  -> cropPanel.js       crop panel out of the chapter raw image (bbox)
  -> faceDetector.js    ONNX face detector -> face boxes
  -> geometry.js         expand box 28% for hair, pure/no I/O
  -> embedder.js         ONNX image encoder -> embedding vector
  -> geometry.js         cosine match vs. gallery embeddings
  -> results.jsonl       one line per detected face
```

## Usage

```bash
node fetchModels.js   # one-time: CLIP embedder -> ../resources/models/
node exportData.js    # DB -> manifest.json (gallery + panel list)
node run.js           # manifest.json -> results.jsonl
```

Self-checks, both runnable on their own:

```bash
node geometry.js        # pure box math, cosine, matching, YOLO decode, NMS. No models needed.
node embedder.check.js  # CLIP contract: 512-d, unit norm, deterministic, self beats others.
```

## Models — where they live and why

**Both `.onnx` files live in the repo's `resources/models/`, next to the panel
detector (`best.onnx`) and Kokoro.** That folder is already shipped by
`electron-builder.yml`'s `extraResources` and already resolved at runtime by
`main/ml/onnx.ts::modelPath()` — `resources/models/<name>` in dev,
`process.resourcesPath/models/<name>` once packaged. So the static-local-packaging
requirement (no `~/.cache/huggingface`, no download on first launch, no network at
inference time, bit-identical model in dev and prod) is satisfied by the
infrastructure that's already here; there is nothing new to configure.

Two deliberate departures from the "put it in the asar with transformers.js" approach:

- **`extraResources`, not inside the asar.** `onnxruntime-node` opens the model by
  real file path; an asar archive is a virtual FS, so a bundled `.onnx` fails to
  load unless it's `asarUnpack`ed anyway. `extraResources` skips that whole class of
  problem, and it's the pattern the two existing models already use.
- **No `@huggingface/transformers` dependency.** It ships its own ONNX runtime, and
  this app already depends on `onnxruntime-node` — adding it means two runtimes and
  ~100MB for preprocessing that is 20 lines (`clipTensor` in `onnxRunner.js`,
  transcribed from `preprocessor_config.json`). The detector has to go through
  `onnxruntime-node` regardless, since it isn't a transformers.js model.

### `vision_model.onnx` — the embedder (fetched by `fetchModels.js`)

[Xenova/clip-vit-base-patch32](https://huggingface.co/Xenova/clip-vit-base-patch32),
file `onnx/vision_model.onnx` (352MB fp32). Verified against the real file:
input `pixel_values` `[batch,3,224,224]`, single output `image_embeds`
`[batch,512]` — the *projected* embedding CLIP's cosine similarity is defined
over, not `last_hidden_state`. MIT.

Preprocessing is CLIP's own (shortest-edge 224 bicubic → centre crop → mean/std
from `preprocessor_config.json`), **not** the YOLO letterbox — gray bars CLIP
never trained on are just noise in the vector.

The repo also has `vision_model_quantized.onnx` (~88MB) if size matters more than
fidelity; only the filename in `config.js` changes.

### `anime-face-detector.onnx` — the detector (exported by `exportDetector.py`)

[Fuyucchi/yolov8_animeface](https://huggingface.co/Fuyucchi/yolov8_animeface) —
single-class YOLOv8x6, 300 epochs @ 1280px on 10k hand-annotated Safebooru images,
mAP50 0.955. Ships as `.pt` only, so it needs one offline `ultralytics`
`model.export(format='onnx')` pass. That is a **developer step, not a sidecar** —
Python is never involved at app runtime:

```bash
python3 -m venv ~/.cache/yolo-export-venv
~/.cache/yolo-export-venv/bin/pip install --index-url https://download.pytorch.org/whl/cpu torch torchvision
~/.cache/yolo-export-venv/bin/pip install ultralytics onnx onnxslim
~/.cache/yolo-export-venv/bin/python exportDetector.py ~/Downloads/yolov8x6_animeface.pt
```

Use the CPU-only torch index and keep the venv off `/tmp`: the default index
pulls ~2.5GB of CUDA wheels an ONNX export never touches, and `/tmp` is
quota-limited on this machine. Needs Python ≤3.13 (ultralytics has no 3.14
wheels; `~/.pyenv/versions/3.10.14` works here).

Exported at **imgsz 1280** (it's a P6 model trained at 1280 — exporting at 640
throws away most of its small-face recall); `config.faceDetectorInputSize` must
match. Its single-class `[1,5,N]` head matches `decodeYoloOutput` exactly. If you
swap in a detector with a different head, that one function is all that changes.

**License: AGPL-3.0** (both the weights and `ultralytics` itself). Fine for a local
prototype; a real decision before those weights ship inside the packaged app.

## Config

Edit `config.js`: `seriesSlug` picks which series to export (currently
`the-mafia-nanny-legacy`), `matchThreshold` and `faceMargin` are the two
tunables worth sweeping once real models are in.
`dbPath`/`storageRoot` are hardcoded to this dev machine's Electron `userData`
dir — confirm before running elsewhere.

## Where it stands

Verified once by hand over 42 faces / 18 chapters — see PLAN.md "Verified
result" and `samples/verify.tsv` for the raw verdicts. Short version: **detection
had no errors; identification was 12/13 correct in the accepted band**, and it
holds up through distorted expressions and half-occluded faces.

Two edge cases are real and unsolved:

- **Side/profile angles.** One frontal reference per character means a profile
  query has nothing geometrically similar to match. `character_references` is
  already one-to-many — only `getPrimaryReference` assumes a single row.
- **Unregistered characters don't come back as unknown.** A character absent from
  the gallery scored gap 0.1439, higher than three predictions that were
  *correct*. The gap separates confident from unconfident, but not "wrong
  character" from "not in the gallery". Open-set, still open.

## Known gaps (deliberate, not oversights)

- **`matchMinGap: 0.15` is provisional and measurably too strict.** Of 5 checked
  abstentions, 3 were correct predictions thrown away (gaps 0.126, 0.085, 0.039).
  But one confirmed *wrong* match sits at 0.253, so gap and correctness are only
  loosely coupled. Five samples is not enough to retune on — don't.
- Only 18 of the 42 sampled faces were hand-checked; the remaining 24 are marked
  `unverified` in `samples/verify.tsv` and are not evidence either way.
- Multi-character panels were checked and are fine: 10 of the 36 sampled panels
  held more than one face, and every character the user named was detected and
  scored. No detection recall problem found.
- `run.js` re-embeds the gallery on every run rather than caching it — fine at
  10 characters, revisit if the gallery grows enough to matter.
- Neither model is wired into the Electron app yet. When that happens it's a
  `modelPath('vision_model.onnx')` call from a piscina worker, mirroring
  `main/ml/workers/yolo.worker.ts` — no new packaging work.
