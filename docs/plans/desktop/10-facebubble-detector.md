# Plan: our own face + bubble detector (teacher → student), trained on Kaggle

> **For the implementing session (Sonnet).** This file is self-contained. Read it fully before writing code.
> Repo: `/home/dineshwar/Documents/GitHub/naratorApp` (pnpm monorepo; the desktop app is `apps/desktop/`). Read
> `CLAUDE.md` first. Work **only** inside `apps/desktop/tools/training/facebubble/` and the scratchpad, except for
> the one README line in step S6.

## 0. Context (why this exists)

- The app's cast face detector `apps/desktop/resources/models/anime-face-detector.onnx` is Fuyucchi
  `yolov8x6_animeface` (Ultralytics, **AGPL-3.0**, verified from the ONNX metadata). It can't ship in a closed app.
  Its training data was never published (verified: HF card, GitHub, the issue #1 reply). The MIT alternative hysts
  measured 25% fewer faces on our panels.
- Video framing (`panels.trimBbox`) is hand-drawn, for Mafia Nanny only, and the user doubts its quality.
- **Goal:** one model owned by the user. It detects **`face`, `bubble`, `text_free`** in a panel crop, is as accurate
  as we can make it, and is much faster than today (2.3 s per panel on the dev CPU). Licence chain Apache/MIT only.
  Trained on **Kaggle** (free 2×T4 or 1×T4, 12 h per session, ~30 GPU-h a week), driven from this terminal with
  the Kaggle CLI.
- **Framing is NOT learned.** It is a deterministic rule over the model's bubble and text boxes (§7). The 732 hand
  framings are only compared against.
- **Labels come from teacher models**, not hand labelling:
  - faces ← the current YOLOv8x6 (the quality bar);
  - bubbles and text ← `ogkalu/comic-text-and-bubble-detector` (RT-DETR-v2, **Apache-2.0**, ~11k
    manga/webtoon/manhua/western images; classes 0 bubble, 1 text_bubble, 2 text_free).
- **Out of scope:**
  - speaker matching (a future separate model);
  - the app integration (a later stage, §12);
  - the panel/chunk model;
  - publishing anything.
- **Legal (record, don't block):** training on AGPL-teacher labels and on safebooru images are counsel items before
  **publishing** the model (`docs/plans/desktop/04-detector-retrain.md`, `09-model-ownership.md`). Training now is
  the user's decision.

## 1. Hard rules for the implementer

- **Never open the live DB for writing.** Copy `"/home/dineshwar/.config/my-nextron-app (development)/app.db"` to
  the scratchpad and read the copy (`?mode=ro`). Media root: `"…/my-nextron-app (development)/storage/"` + `assets.rel_path`.
- No paid API calls. No `pnpm dev` restarts (nothing here touches `apps/desktop/main` or `package.json`). No commits
  unless the user asks. No pushes to git.
- **Kaggle pushes:**
  - the SMOKE push (§10) only after the local dry run (S4) passes;
  - the FULL push only after the SMOKE run succeeds **and the user says go**;
  - every push spends the user's GPU quota.
- Python work in a scratchpad venv: `uv venv -p 3.12`. torch CPU wheels from `https://download.pytorch.org/whl/cpu`
  with `--index-strategy unsafe-best-match`; this worked in the earlier session. Don't touch `tools/training/.venv`
  (Python 3.10, used by the old panel scripts).
- Check library APIs against the **installed** version (context7 MCP or `help()`), especially `rfdetr`
  (pin 1.11.1), `transformers` (RTDetrV2), `ensemble-boxes`, `kaggle` CLI and YOLOX. Don't write them from memory.
- When something in this plan proves wrong in practice, stop and report: what you measured, and the change you
  propose. Don't silently redesign.

## 2. Facts already measured (don't re-derive)

Dev DB (2026-10-01):

| Series | Chapters with panels | Panels | Notes |
|---|---|---|---|
| the-mafia-nanny-legacy | 40 | 2,658 | 732 panels have `trim_bbox`, i.e. **all** panels of ch 2, 31–40; no other chapter has any |
| morgana-and-oz | 3 | 242 | |
| rendezvous | 1 | 92 | |
| return-of-the-mad-demon | 1 | 119 | |

The user will import 5–8 more series before the full run, so the code must handle any series.

Schema (`apps/desktop/main/shared/db/schema.ts`):
- **`chapters`:** `id, series_slug, chapter_number, raw_image_asset_id`.
- **`panels`:** `id, chapter_id, panel_index, bbox_x1..bbox_y2` (raw-image px, may overshoot an edge, so clamp),
  `trim_bbox` (TEXT JSON `[x1,y1,x2,y2]` in **panel-crop px**, or null).
- **`assets`:** `id, rel_path` (e.g. `media/image/c5/da/<id>.png`).
- **Raw images** are huge PNG strips (~60 MB, ~120k px tall). Set `Image.MAX_IMAGE_PIXELS = None` and load each raw
  image **once** per chapter, as `tools/training/export_panels.py` does.
- **Crop geometry** = `cropWindow()` in `apps/desktop/main/shared/media/panelImage.ts` (framed=false):
  - `left = max(0, x1)`, `top = max(0, y1)`;
  - `width = min(imgW, x2) - left`, `height = min(imgH, y2) - top`.
- **The app's face settings** (`apps/desktop/main/core/config.ts` `castConfig`): imgsz 1280, conf 0.5, iou 0.5.
  The face teacher runs with exactly these as its "app view".

External:
- **Face teacher weights:** `hf_hub_download("Fuyucchi/yolov8_animeface", "yolov8x6_animeface.pt")` (AGPL; used only
  to label).
- **Bubble teacher:** HF `ogkalu/comic-text-and-bubble-detector`, `RTDetrV2ForObjectDetection` + its
  `preprocessor_config.json`, `id2label {0: bubble, 1: text_bubble, 2: text_free}`, trained at 640, with tall
  webtoons split vertically.
- **safebooru API:** `https://safebooru.org/index.php?page=dapi&s=post&q=index&json=1&limit=100&pid=<page>&tags=<t>`
  returns `[{file_url, sample_url, sample(bool), width, height, hash(md5), rating ('general'…), tags, id}]`.
  For the count, use the XML form with `limit=0`: `<posts count="N">`.
- **Kaggle `kernel-metadata.json` fields:** `id, title, code_file, language:"python", kernel_type:"notebook",
  is_private:true, enable_gpu:true, enable_internet:true, machine_shape:"NvidiaTeslaT4", dataset_sources,
  kernel_sources`.
  - Whether the API gives 1 or 2 T4s is undocumented (kaggle-cli issue #1196), so **detect
    `torch.cuda.device_count()` at runtime**.
  - Internet needs a phone-verified account.
- **rfdetr 1.11.1:**
  - `RFDETRSmall / RFDETRMedium(resolution=…)`; the resolution must be divisible by `patch_size × num_windows`
    (32 for current checkpoints);
  - `.train(dataset_dir, epochs, batch_size="auto", grad_accum_steps, lr=1e-4, output_dir, resume=…)`; EMA, early
    stopping and best checkpoint on by default;
  - dataset: `train/ valid/ test/` each with `_annotations.coco.json` + images;
  - `.export()` → ONNX;
  - CPU reference: RFDETRSmall @ 512 ≈ 350 ms on a 4-core Colab CPU.

## 3. Architecture choice: a time-boxed mini bake-off

Two candidates, both with a clean licence chain:
- **B1 YOLOX-S @ 960:** official Megvii repo, Apache-2.0, `yolox_s.pth` COCO weights from release 0.1.1rc0. A CNN:
  cheap at high resolution, good for small faces.
- **B2 RF-DETR-S @ 640:** Apache-2.0; DINOv2 backbone relicensed Apache-2.0 by Meta in 2023. Strongest fine-tuner,
  but its cost grows fast with resolution.

Excluded:
- Faster R-CNN: slower.
- DEIMv2 S+: DINOv3 licence.
- YOLOv9: GPL.
- Ultralytics YOLO11/26: AGPL.
- Magi: academic only.

**How the bake-off runs:**
- each candidate trains **60 minutes** of wall clock on a 40% train subset, then is evaluated on the test split (§8);
- **winner:** the highest face recall among those passing the latency gate, with bubble recall as tie-break.

## 4. Deliverable layout: `apps/desktop/tools/training/facebubble/`

```
README.md                 # runbook: prerequisites, local dry run, kaggle_run.sh usage, reading results
config.yaml               # EVERY tunable, commented; the only place numbers live
requirements-local.txt    # scratchpad venv (CPU)
export_local.py           # app.db copy → staging/local_panels/ (+ manifest.json)
src/__init__.py
src/common.py             # config loading, paths (PLATFORM=kaggle|local), logging, time budget helpers, box utils (iou, nms)
src/safebooru.py          # tag-stratified, resumable fetcher
src/teachers.py           # face + bubble teachers, TTA, WBF, tiling, ambiguity drop → labels/*.json
src/build_coco.py         # splits, oversampling, COCO JSON for both frameworks, stats, QA sheets
src/train_yolox.py        # exp generation, epoch-budget calibration, launch, watchdog
src/train_rfdetr.py       # same for rfdetr
src/evaluate.py           # student vs teacher on test split, per-class P/R, disagreement sheets, size sweep, INT8 trial
src/latency.py            # onnxruntime CPU latency, 4 threads, p50/p90, for teacher and students
src/framing.py            # the framing rule + comparison against trim_bbox
src/export.py             # final ONNX, metadata stamping, sha256, model_card.md
exps/yolox_s_facebubble.py  # template; train_yolox.py fills depth/width/size/epochs
notebook.ipynb            # thin: phase cells that call src/*; controlled by RUN flags
kaggle/kernel-metadata.json
kaggle/dataset-metadata.json
kaggle_run.sh             # build → upload dataset → push kernel → poll → download output
.gitignore                # staging/, out/, *.zip, *.onnx, *.pth, *.pt, data/
```

The notebook stays **thin**: all logic lives in `src/` so it can run and be tested locally. The `src/` code
ships to Kaggle **inside the dataset** (`kit/`), not inside the notebook.

## 5. `config.yaml` (shape and defaults; comment every key with the reason)

```yaml
owner: "<FULL LEGAL NAME>"            # stamped into the ONNX; the user fills it in
platform: auto                        # auto|kaggle|local  (kaggle if /kaggle/input exists)
smoke: false                          # true = tiny everything (§10)
paths:   { kaggle_input: /kaggle/input/narrator-facebubble-data, work: /kaggle/working, scratch: /kaggle/temp }
classes: [face, bubble, text_free]    # student class order; COCO category ids 1..3
split:
  test_chapters: {the-mafia-nanny-legacy: [40], morgana-and-oz: [3], rendezvous: [1], return-of-the-mad-demon: [1]}
  # + one per newly imported series: the user adds them before the full run
  val_every: 6                        # per series, chapters sorted, index % 6 == 5 → val (excluding test)
  safebooru_val_frac: 0.1             # by md5, deterministic
  real_oversample: 2                  # train-only duplication of real panels (target domain)
export_local: { jpeg_quality: 95, min_side: 64 }
safebooru:
  total: 8000
  per_request_sleep_s: 1.0
  download_threads: 8
  user_agent: "narrator-facebubble/1.0 (research dataset build)"
  min_short_side: 512
  allowed_ratings: [general, safe]
  exclude_tags: [animated, video, photo_(medium), 3d, comic_strip_(western)?]   # implementer: drop the '?' item if not a real tag
  max_long_side: 1600                 # file_url downscaled; sample_url used when present
  groups:                             # quota split evenly across the group's tags; md5 dedupe across all
    comics:      {tags: [comic, speech_bubble, english_text, 4koma, manga], quota: 2000}
    monochrome:  {tags: [greyscale, monochrome], quota: 1000}
    profiles:    {tags: [profile, from_side], quota: 1200}
    occluded:    {tags: [from_behind, looking_away, hair_over_eyes], quota: 600}
    many_faces:  {tags: [multiple_boys, multiple_girls, crowd], quota: 1200}
    chibi:       {tags: [chibi], quota: 400}
    realistic:   {tags: [realistic, lips], quota: 600}
    portraits:   {tags: [portrait, upper_body], quota: 600}
    negatives:   {tags: [no_humans, scenery], quota: 400}
teachers:
  face: {repo: Fuyucchi/yolov8_animeface, file: yolov8x6_animeface.pt, passes: [[1280,false],[1280,true],[1536,false],[1536,true]], pass_conf: 0.10, pass_iou: 0.5}
  bubble: {repo: ogkalu/comic-text-and-bubble-detector, flip_tta: true, pass_conf: 0.10, keep_labels: {bubble: bubble, text_free: text_free}, tall_ratio: 1.6, tile_h_over_w: 1.4, tile_overlap: 0.30}
  wbf: {iou_thr: 0.55, skip_box_thr: 0.10, conf_type: avg}
  keep_conf: 0.5                      # fused score to keep a box
  ambiguous_band: [0.25, 0.5]         # any fused box in this band → drop the whole image
  max_drop_rate: 0.20                 # above this for a source → stop and report
  calibrate_on: 200                   # time the first N images, extrapolate, abort if over budget
budget_hours: { labels: 1.5, bakeoff_each: 1.0, full_train: 8.0, eval_export: 0.5, session_hard_stop: 11.25 }
yolox:
  repo_commit: <pin the current main HEAD sha at implementation time>
  weights_url: https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.pth
  depth: 0.33
  width: 0.50
  input: 960
  multiscale_range: 3
  batch_per_gpu: 8
  fp16: true
  mosaic_prob: 0.5
  mixup_prob: 0.0
  hsv_prob: 1.0
  flip_prob: 0.5
  degrees: 0
  shear: 0
  mosaic_scale: [0.5, 1.5]
  warmup_epochs: 2
  no_aug_frac: 0.15
  basic_lr_per_img: 0.00015625
  eval_interval: 1000                 # = off; we evaluate ourselves (§8)
rfdetr: {version: "1.11.1", size: small, resolution: 640, batch_size: auto, effective_batch: 16, lr: 1.0e-4}
gates:
  face: {recall: 0.92, precision: 0.90}
  bubble: {recall: 0.90, precision: 0.90}
  text_free: {recall: 0.85, precision: 0.85}
  iou: 0.5
  latency_ratio_max: 0.5
eval: {size_sweep: [768, 896, 960], int8_calib_images: 300, sheets_max: 60, latency_images: 100, ort_threads: 4}
framing: {margin_std: 6.0, edge_band: 0.35, min_keep: 0.35, text_conf: 0.5}
```

## 6. Components, in detail

### 6.1 `export_local.py` (local only)

- **Args:** `--db <copy path>` (required, refuses a path under `~/.config`), `--storage <root>`,
  `--out staging/local_panels`, `--config config.yaml`.
- **Query:** panels ⋈ chapters ⋈ assets(raw image), where all four bbox values are non-null. Order by raw image
  path, so each strip is opened once.
- **Crop:** use the §2 geometry. Skip crops < `min_side`. Save JPEG q95 as
  `real/<series>__ch<NNN>__p<panelId>.jpg`. (JPEG, not PNG: ~10× smaller upload, and q95 artefacts don't matter for
  detection.)
- **`manifest.json`:** a list of `{file, panel_id, series, chapter, panel_index, w, h, split, trim_bbox|null}`.
  Split rule as in `config.split`. Print counts per series × split. Assert that no test chapter appears in
  train/val.

### 6.2 `src/safebooru.py`

- **Plan the fetch per tag:**
  - quota_tag = ceil(group quota / number of tags);
  - get the count via XML `limit=0`;
  - pick random page numbers `pid ∈ [0, min(count, 20000)/100)` (deterministic seed);
  - fetch pages until the tag quota is met after filters.
- **Filters:** rating, `exclude_tags`, short side; `file_url` must be a still image (`.jpg/.jpeg/.png/.webp`);
  md5 dedupe across all groups.
- **Download:** `sample_url` if `sample` is true, else `file_url`. Downscale to `max_long_side`, save
  `safebooru/<md5>.jpg` q92.
- **Ledger** `safebooru/fetched.jsonl`, one line per accepted image: `{md5, id, group, tag, w, h}`. On restart,
  skip what's in the ledger. HTTP: 1 API request/s, `download_threads` for images, retry 3× with backoff,
  User-Agent set.
- **Smoke mode:** 5 images per group.

### 6.3 `src/teachers.py`

**Face teacher** (ultralytics; installed only for this):
- For each pass `(imgsz, flip)`: predict `conf=pass_conf, iou=pass_iou`. For flip, run on the mirrored image and
  mirror the boxes back.
- Fuse all passes with `ensemble_boxes.weighted_boxes_fusion` (normalised coords; weights all 1;
  `conf_type="avg"`). With avg, a box found in fewer passes gets a lower fused score; that consensus effect is
  intended.
- **Also record the "app view"** (single pass at 1280, conf ≥ 0.5) for the calibration check below.

**Bubble teacher** (`transformers`):
- `AutoImageProcessor` + `RTDetrV2ForObjectDetection`; `post_process_object_detection(threshold=pass_conf,
  target_sizes=…)`.
- Flip TTA, then WBF per class.
- **Tall images** (h > tall_ratio·w): vertical tiles of height `tile_h_over_w·w` with `tile_overlap`. Drop boxes that
  touch an inner tile edge (within 4 px) unless no other tile covers them fully. Map to image coords; per-class
  NMS 0.5 before WBF.
- Map labels via `keep_labels`; **discard `text_bubble`**.

**Per image:**
- keep fused ≥ `keep_conf`;
- if any fused box of any class lies in `ambiguous_band` → mark `dropped: "ambiguous"` (the image is excluded from
  train/val; test images are kept but the ambiguous boxes are listed separately, so eval can ignore them).
- Write `labels/<stem>.json`: `{file, w, h, source: real|safebooru, face:[[x1,y1,x2,y2,s]…], bubble:[…],
  text_free:[…], ambiguous:[…], dropped:null|"ambiguous"}`.

**Calibration (two checks):**
1. **Timing.** Time the first `calibrate_on` images and extrapolate to the full set. If the estimate exceeds
   `budget_hours.labels`, reduce the face passes to `[[1280,false],[1280,true]]` and log it. If it's still over,
   abort with the numbers.
2. **Face recall vs the app view.** The share of app-view faces (single pass, ≥ 0.5) that the fused labels kept at
   IoU ≥ 0.5 must be ≥ 0.98. If not, log it and lower `keep_conf` in steps of 0.05 (floor 0.35) until it passes.
   Record the chosen value in `labels/teacher_report.json`.

**Resume:** skip images whose label JSON exists. Batch GPU inference where the APIs allow it. Report per-source
drop rates; above `max_drop_rate` → stop and report.

### 6.4 `src/build_coco.py`

- **Splits:** real images from `manifest.split`; safebooru by `md5` hash (`int(md5,16) % 10 == 0` → val). Exclude
  `dropped` images from train/val.
- **Pre-resize** every image so its long side ≤ 1600 (scale the boxes too). Write into
  `<scratch>/coco/images/<split>/`.
- **Train oversampling:** each real panel appears `real_oversample` times (extra image entries with new ids pointing
  at the same file).
- Category ids 1..3 in `classes` order.
- **Write both layouts, without copying images twice (symlinks):**
  - **YOLOX:** `coco/{train2017,val2017,test2017}/` + `coco/annotations/instances_{train2017,val2017,test2017}.json`.
  - **RF-DETR:** `rfd/{train,valid,test}/` each holding the images + `_annotations.coco.json`. Verify in the smoke
    cell that rfdetr reads ids 1..3 as 3 classes. If it is off by one (Roboflow exports put a supercategory at id 0),
    fix the JSON for rfdetr only.
- **Subset for the bake-off:** `train_subset40` lists (deterministic 40%, stratified real/safebooru).
- **Stats** (`coco/stats.json` + printed): images and boxes per class per split; box-size histogram (px) per class;
  share of faces < 32 px.
- **QA sheets:** `qa/sheet_<source>_<n>.jpg`, 20 tiles each. Faces red, bubbles green, text_free blue. 40 random
  images per source.

### 6.5 `src/train_yolox.py`

- **Install:** clone YOLOX at `repo_commit`; `pip install -v -e . --no-build-isolation`. Skip
  `onnx-simplifier==0.4.10` (it fails to build on new Python); install `onnx onnxruntime` separately.
- **Exp generation** from the template: `num_classes=3`, `data_dir`, `train_ann`/`val_ann` names, `input_size =
  test_size = (S, S)`, multiscale, aug params, `max_epoch`, `no_aug_epochs`, `eval_interval` off, `print_interval`,
  `output_dir`.
- **Epoch-budget calibration:** run 30 iterations (`max_epoch=1`, a tiny dataset slice). Measure sec/iter →
  `epochs = floor(budget_s / (iters_per_epoch * sec_per_iter * 1.08))` (8% overhead for checkpoint/eval);
  `no_aug_epochs = max(1, round(no_aug_frac * epochs))`. Log it.
- **Launch:** `python tools/train.py -f <exp> -d <ngpu> -b <batch_per_gpu*ngpu> --fp16 -o -c yolox_s.pth`, as a
  subprocess, streaming the log.
- **Watchdog:** at `budget + 10 min`, SIGINT the run, wait 120 s, SIGKILL. `last_epoch_ckpt.pth` (YOLOX saves every
  epoch) is the result.
- **Resume:** `--resume -c <last_epoch_ckpt.pth>` when a previous session's checkpoint is mounted via
  `kernel_sources`.
- **Export:** `tools/export_onnx.py -f <exp> -c <ckpt> --output-name … --decode_in_inference` with opset 17 (check
  the flag names on the pinned commit). Output `[1,N,8]`: cx, cy, w, h (input px), obj, 3 class scores.

**YOLOX's preprocessing contract:** BGR, 0–255, no mean/std, **top-left** letterbox, pad 114 (ValTransform,
`legacy=False`). Verify this against the pinned code and record it in the model card.

### 6.6 `src/train_rfdetr.py`

- `pip install rfdetr==1.11.1`. `RFDETRSmall(resolution=640)` (or Medium from config).
- **Epoch budget:** same calibration idea. Train 1 epoch on 64 images to measure s/img, then compute epochs.
  rfdetr's early stopping may end sooner; that's fine.
- `grad_accum_steps = ceil(effective_batch / auto_batch)`.
- **Multi-GPU:** check the installed rfdetr for its supported path (it uses Lightning in 1.11.x per the
  CHANGELOG). If it isn't trivially supported, run 1 GPU and log it.
- **Watchdog:** same as YOLOX. Resume from the checkpoint (rfdetr resumes across resolutions).
- **Export:** `.export()` → ONNX. Record its input contract from the installed code: RGB, ImageNet mean/std, square
  resize. Record the output names and box format.

### 6.7 `src/latency.py`

- onnxruntime `CPUExecutionProvider`, `intra_op_num_threads = eval.ort_threads`, graph optimisation ALL. Warm up
  5, then time `latency_images` test panels including preprocessing.
- **The teacher baseline** = the face teacher exported to ONNX at 1280 (ultralytics `export(format="onnx",
  imgsz=1280)`) and timed on the **same** CPU in the same run. Report p50/p90 and the ratio student/teacher.
  (Kaggle CPUs differ from the dev box: only the ratio matters.)

### 6.8 `src/evaluate.py`

- **Inputs:** an ONNX model, its preprocessing contract, the test split (real panels only).
- Run the student, threshold per class (sweep 0.3–0.6, report the best-F1 threshold per class and use it). Greedy
  one-to-one match vs the teacher's labels at IoU ≥ 0.5; ignore predictions matching the teacher's `ambiguous`
  boxes.
- **Report per class:** P, R, F1, mean IoU of matches, counts, plus face recall **by size bucket** (<32, 32–96,
  >96 px) and **by series** (unseen styles matter most).
- **Disagreement sheets** (≤ `sheets_max` tiles): teacher red, student green, per class.
- **Size sweep** (winner only): YOLOX re-export at each `size_sweep` value; RF-DETR at the trained resolution
  ±128 (divisible by 32). Pick the smallest size that passes all gates.
- **INT8 trial:** `onnxruntime.quantization.quantize_static`, QDQ format, per-channel, a `CalibrationDataReader`
  over `int8_calib_images` train panels. Re-run gates + latency. Adopt only if the gates still pass.
- Write `eval/report.json` + `eval/report.md`.

### 6.9 `src/framing.py` (pure, no ML; a TS port comes later)

`frame(panel_w, panel_h, gray_pixels, text_boxes, face_boxes, cfg) -> [x1,y1,x2,y2] | None`:
1. **Content box:** walk in from each edge while the row's or column's pixel std < `margin_std`.
2. **Edge text:** `bubble`/`text_free` boxes (≥ `text_conf`) whose centre y lies in the top or bottom `edge_band`
   of the content box height. Sides: only a box that touches the content box's left or right edge (within 2% width).
3. **Cuts:** `top = max(bottom edge of top-edge text)`, `bottom = min(top edge of bottom-edge text)`; side cuts
   likewise.
4. **Faces:** if a cut line crosses a face box, move the cut outward to the face's outer edge (keeping that bubble).
5. If the kept area is < `min_keep · panel area` or the box is degenerate → `None` (= the full panel).

`compare_with_trims(manifest, predictions)`: on the 732 panels with `trim_bbox`, report the IoU distribution of
rule vs hand framing, the share with IoU ≥ 0.7, and a contact sheet (hand framing yellow, rule magenta). It is
informational: the user judges the pictures.

Include a `__main__` self-check with 4 synthetic cases: no text; a top bubble; top + bottom; a bubble whose cut
would cross a face.

### 6.10 `src/export.py`

- Final ONNX → stamp `metadata_props`:
  - `author` = config owner;
  - `license` = `Proprietary - see MODEL-LICENSE.txt`;
  - `version` = `facebubble-<date>`;
  - `classes`, `input_contract` (JSON), `framework` + commit/version;
  - `teachers` = "faces: Fuyucchi/yolov8_animeface (AGPL-3.0) pseudo-labels; bubbles: ogkalu/comic-text-and-bubble-detector (Apache-2.0)";
  - `data` = "app panels (N series), safebooru (M images)".
- Remove any upstream `author`/`license` keys.
- `sha256`. `model_card.md`: everything above + teacher report + gate table + latency table + chosen thresholds.

## 7. Notebook (`notebook.ipynb`): phases and RUN flags

Cell 1 sets `RUN = {"A_data":…, "B_bakeoff":…, "C_train":…, "D_eval_export":…}` and `SMOKE`. Defaults for the first
full run: all true. The values can also come from `kit/run.json` in the dataset, so `kaggle_run.sh` controls them
without editing the notebook.

| Cell | Phase | Does |
|---|---|---|
| 1 | — | Read `run.json` + `config.yaml`; detect platform, `ngpu`; print `nvidia-smi`, disk, RAM; start the session clock |
| 2 | — | Install: `pip install -r kit/requirements-kaggle.txt` (rfdetr==1.11.1, transformers, ensemble-boxes, ultralytics, onnx, onnxruntime, pycocotools, pyyaml). YOLOX clone at the pinned commit. Print versions |
| 3 | A | Copy `local_panels` from the dataset into scratch; `safebooru.fetch()`; `teachers.label_all()`; `build_coco.build()`; display 2 QA sheets inline |
| 4 | B | If `RUN.B_bakeoff`: train B1 and B2 on `train_subset40` for `bakeoff_each` hours each → export → `evaluate` + `latency` → `bakeoff.json` + table → winner. Else the winner comes from config/run.json |
| 5 | C | Train the winner on the full train set for `full_train` hours (or the remaining session budget minus D's budget, whichever is less); resume if a previous checkpoint is mounted |
| 6 | D | Evaluate the winner (gates, size sweep, INT8 trial), framing comparison, export + stamp + card. Print the gate table |
| 7 | — | Collect `/kaggle/working/out/`: `labels/`, `qa/`, `coco/stats.json`, `bakeoff.json`, `eval/`, `framing/`, `exports/`, checkpoints (best + last only), `teacher_report.json`, `session_log.txt`. Keep it under 15 GB |

**Session guard:** each phase checks `elapsed + phase_budget < session_hard_stop`. If it doesn't fit, it writes
`out/next_session.json` (which phase to resume, the checkpoint path) and ends cleanly.

**Persisting labelled data for the next session:** `out/data/` holds the safebooru images (~1.5 GB) + labels. A
follow-up session mounts the previous kernel's output via `kernel_sources` and skips phase A.

## 8. Gates (decide B's winner and accept C)

On the **test split** (held-out chapters, real panels only), against the teacher labels, IoU 0.5:
- face R ≥ 0.92, P ≥ 0.90;
- bubble R ≥ 0.90, P ≥ 0.90;
- text_free R ≥ 0.85, P ≥ 0.85;
- latency p50 ≤ 0.5 × the teacher's on the same CPU.

**If the full run misses a gate:** report which one and by how much, and the per-size and per-series breakdown. The
next session continues C from the checkpoint (≤ 6 h) and needs the user's go.

## 9. `kaggle_run.sh` (local driver)

Prerequisites, which the **user** does once:
1. a Kaggle account; phone verification (for internet);
2. Settings → API → Create New Token → `~/.kaggle/kaggle.json`, then `chmod 600`;
3. `uv tool install kaggle`.

The script checks all three and prints what's missing.

Subcommands:
- **`build`:** run `export_local.py` on a fresh DB copy → stage `staging/dataset/` = `local_panels/` +
  `kit/` (src, exps, config.yaml, requirements-kaggle.txt, run.json) + `dataset-metadata.json`
  (`id: <user>/narrator-facebubble-data`, private).
- **`upload`:** `kaggle datasets create -p staging/dataset --dir-mode zip` (first time) or
  `kaggle datasets version -p … -m "<msg>" --dir-mode zip`. Wait until the dataset is ready
  (`kaggle datasets status`).
- **`push --smoke|--full [--resume-from <kernel>]`:** write `run.json` into the dataset (re-upload if it changed)
  and push the kernel. `kernel-metadata.json`: `enable_gpu: true`, `enable_internet: true`,
  `machine_shape: "NvidiaTeslaT4"`, `dataset_sources: [<user>/narrator-facebubble-data]`, `kernel_sources` set when
  resuming.
- **`status`:** `kaggle kernels status <user>/narrator-facebubble`.
- **`pull`:** `kaggle kernels output <user>/narrator-facebubble -p out/<timestamp>/`.
- **`watch`:** poll status every 5 min until complete/error, then pull. Use Monitor or a background loop.

## 10. Smoke mode (`smoke: true`)

- 30 real panels (including 5 test-split ones);
- 5 safebooru images per group;
- face TTA 2 passes;
- bake-off: 6 minutes each;
- full train: 10 minutes;
- eval/export on the tiny test set.

Expected total ≤ 45 min on Kaggle. Purpose: prove installs, GPU detection, both trainers, export, eval, output
collection and resume, before spending the 12 h run.

## 11. Implementation stages (do them in order; stop at each "report" point)

- **S1. Scaffold + local export.**
  - Do: the layout, `config.yaml`, `src/common.py`, `export_local.py`.
  - Done: run on a DB copy; manifest counts printed (expect 3,111 panels today); a test chapter never in
    train/val; the staging size reported.
- **S2. Labelling pipeline, local CPU dry run.**
  - Do: `safebooru.py` (smoke quotas), `teachers.py`, `build_coco.py`.
  - Run on 60 real panels (including 20 Mafia Nanny with bubbles) + the smoke safebooru set, on CPU.
  - **Report to the user with the QA sheets.** The **ogkalu-on-manhwa quality check is a go/no-go.** If its bubbles
    are visibly poor on our panels, stop.
  - Done: the COCO JSON loads in `pycocotools`; stats printed; the teacher report shows the ≥ 0.98 app-view face
    retention (or the lowered `keep_conf`).
- **S3. Trainers + eval tooling.**
  - Do: `train_yolox.py`, `train_rfdetr.py`, `latency.py`, `evaluate.py`, `framing.py`, `export.py`.
  - Local checks: `framing.py` self-check passes. `evaluate.py` matching tested on hand-made boxes. `latency.py`
    runs the face teacher ONNX locally (expect ~2.3 s/panel on the dev box; that number is reference only). The
    YOLOX/rfdetr dataset loaders read the S2 COCO output on CPU (build the dataset object and fetch 2 items; no
    training).
- **S4. Notebook + Kaggle driver.**
  - Do: `notebook.ipynb`, `kaggle/*.json`, `kaggle_run.sh`, `README.md`.
  - Local: execute the notebook with `platform: local, smoke: true` and trainers stubbed by a `--dry` flag
    (`jupyter nbconvert --execute`), so every cell runs.
  - Done: `kaggle_run.sh build` produces the staging dir; the README runbook is complete.
- **S5. Kaggle smoke.**
  - The user provides the token. `build → upload → push --smoke → watch → pull`. Fix and repeat until the smoke run
    completes and the output holds every expected artefact.
  - **Report:** timings per phase, `ngpu` detected, latency of both students vs the teacher on the Kaggle CPU.
- **S6. Full run (user go required).**
  - The user imports more series first and adds their test chapters to config. Then `build → upload → push --full →
    watch → pull`.
  - **Report:** the bake-off table, the gate table, size-sweep and INT8 results, the framing comparison stats, and
    a sample of the disagreement and framing sheets (look at them, as was done for hysts).
  - If gates miss, propose the resume session.
  - Add one line to `docs/plans/desktop/09-model-ownership.md` pointing at `tools/training/facebubble/README.md`.

## 12. After this plan (not part of it)

> **DONE 2026-10-03 (app integration).** S1 `0b7acd6` (RF-DETR worker, decode, cv2-exact resize, parity eval),
> S2+S3 main `2bc7edc` (`panel_bubbles`, `panels.auto_trim_bbox`, `features/cast/framing.ts`), S3 renderer `408224f`
> (FramingEditor), S4 `921485f` (`faceMargin` 0.28 -> 0.20: grouping 0.710 vs the old detector's 0.707 on 543 bench
> faces; framing v2 held out on ch37-40, 278 panels: IoU p25/p50/p75 0.71/0.81/0.92, 77% >= 0.7; the old Python rule
> was 76%). Publishing stays after counsel. The list below is the original scope note.

App integration is a separate stage:
- `main/ml` worker decode for the winner's output and contract;
- `castId` reads faces;
- the framing rule ported to TS + `tools/checks/framing.check.ts`;
- the FramingEditor prefill from the rule (replacing the centred 16:9 in
  `renderer/components/chapter/framingGeometry.ts` `centeredBox`);
- `pnpm -C apps/desktop eval:grouping` must not regress;
- model delivery via `apps/api/scripts/publish-model.ts` only after counsel.

## 13. Verification summary

- S1–S4 run locally with no GPU and no quota.
- S5 proves the Kaggle path end to end in ≤ 45 min.
- S6 acceptance = the §8 gates on held-out chapters from styles never trained on, plus a human look at the
  disagreement sheets. Every number the model card states comes from `eval/report.json`.
