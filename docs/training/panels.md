# Panel detector: runbook

Kit: `training/panels`. Shared setup and Kaggle traps: [README.md](README.md).

**In the app: v5 (2026-12-30)** — `panel_detector.onnx`, sha256 `d20d560f…`, trained on the merged v4 + delta
dataset (9,830 train / 280 val / 422 test). Parity 0.037 px. Local check on the new Mafia test ch138 (41 windows):
129/142 panels found (90.8%, 16 extra boxes) vs v14's 124/142 (87.3%, 13 extra). v14/Kaggle v16 artifacts:
`out/20261230-2237/out/`; v14 kept at `out/panel_detector_v14.onnx`.

The model finds panel rectangles in one **4000 px tall window** of a chapter strip. The app slides that window down
the whole chapter (stride 2000) and combines what each window saw (`pickPanels`). So the model only has to be right
inside one window, and a panel cut by the window edge is drawn **up to the edge**: the combine joins the pieces.

## Latest: Kaggle `narrator-panels` v14 (2026-11-09), in the app

- **Data:** `datasets/panels_v4` (train 6,519 / val 285 / test 452 windows): v9's set plus Raising Villains ch11–60,
  which the user corrected by hand. RV test = ch10 + ch60, val = ch9 + ch35; series cap 0.85.
- **Training:** 25 epochs (was 50; the data is 4× bigger), 4 data workers, 3.5 h on one T4.
- **Output:** `out/full14/out/panel_detector.onnx`, sha256 `ddc4b732…`. The previous app model is kept as
  `out/shipped_before_v4_panel_detector.onnx`. Parity 0.024 px.
- **Test windows** (`eval_local.py`, conf 0.5 / NMS 0.7), previous → v14: RV found 73.3 % → 80.2 %, extra boxes
  140 → 81; all series 85.2 % → 87.4 %, extras 215 → 132. Small series moved by ±1–3 panels.
- **Next run (v5):** add Mafia Nanny ch30 and 41–43 (noted in `config.yaml`).

## v5 — incremental delta dataset (built 2026-12-30, not trained yet)

- **v4 dataset stays on Kaggle** (`narrator-panels-data`); only the additions are uploaded as
  `narrator-panels-v5-delta` (7.5 GB local, no full rebuild).
- **Delta chapters (Mafia Nanny only):** train `30, 36, 40, 78–136`, val `137`, test `138`.
  41–77 excluded (not verified). Old val 36 / test 40 are dropped by `merge.drop` in `config.yaml` and
  re-appear in the delta as train; the other series from v4 keep their old split.
- **Delta counts:** train 3,311 windows (8 neg) / 3,985 panels, val 50 / 61, test 41 / 56.
- **Merged counts (`expect_images`):** train **9,830** (old 6,519 + delta 3,311), val **280**
  (285 − 55 + 50), test **422** (452 − 71 + 41). Mafia rises to ~39% of train, RV ~57%.
- **On Kaggle:** kernel metadata mounts both datasets; `src/merge_datasets.py` (called by
  `src/common.py` when more than one dataset root is mounted) symlinks the images into
  `/kaggle/working/merged_dataset` (no image copy) and writes merged COCO JSONs. The old val/test
  `the_mafia_nanny_legacy_ch036` / `ch040` files are dropped by config.
- **Before a push:** inspect `datasets/panels_v5_delta/qa/`; upload with `./kaggle_run.sh upload`;
  preflight/full then mount both datasets. `kaggle_run.sh dataset` builds only the delta and prints
  its counts — it does not overwrite the merged `expect_images`.

## The run before: Kaggle `narrator-panels` v9 (2026-10-03)

| | |
|---|---|
| Architecture | YOLOX-S (depth 0.33, width 0.50), YOLOX repo commit `d872c71`, from COCO `yolox_s.pth` |
| Input | **1280 × 256** (height × width): one window, scaled to fit, top-left, padded with grey 114 |
| Labels | `label_mode: clipped`: every panel in every window it overlaps, as its visible piece (≥ 40 px) |
| Dataset | `datasets/panels_v2`: train **789** windows / 977 panels, val 55 / 59, test 251 / 353 |
| Chapters | see `golden:` in `config.yaml` (Mafia Nanny 31–35, 37–39 train / 36 val / 40 test; Mad Demon, Morgana and Oz, Lore Olympus) |
| Training | 50 epochs, batch 8, fp16, mosaic 0.5, no flips and no colour jitter, 1 T4, about 1 h 20 min |
| Output | `out/full9/out/panel_detector.onnx`, 35.8 MB, sha256 `9a392eb8566aaf73dfc854284c0584cfd64d7d41063b6c725b24974336cba2ae` |
| Checked | Test windows at conf 0.5 / NMS 0.7: **92 % of labelled panels found** (879 boxes for 871 labels). App parity (TS vs Python) 0.006 px. User-tested in the app 2026-10-04: "working good" |

"AP 0.00" in the training log is meaningless: YOLOX's own evaluator is switched off (`exps/yolox_s_panel.py`).

## Retrain, step by step

All commands run from `training/panels`.

1. **Correct the chapters in the app** by the [labelling rule](panel-labelling.md). **Never re-chunk a corrected
   chapter**: chunking deletes and recreates its panels.
2. **List them** in `config.yaml` under `golden:` (`train` / `val` / `test` per series).
   - Keep the test chapters unless you deliberately change the yardstick.
   - A new series needs at least one test chapter.
3. **Build the dataset:**
   ```bash
   DATA_DIR=datasets/panels_v3 ./kaggle_run.sh dataset --overwrite
   ```
   - It copies the DB, writes PNG windows, labels, COCO JSON and `stats.json`, and **updates `expect_images` in
     `config.yaml`**.
   - Look at `datasets/panels_v3/qa/` (green = whole panel, orange = a piece cut by the window edge) before uploading.
   - Use a new `DATA_DIR` name per dataset version, and set the same name as the default in `kaggle_run.sh` so later
     commands pick it up.
4. **Upload** (stages it as YOLOX's COCO layout, then waits until Kaggle says ready):
   ```bash
   ./kaggle_run.sh upload
   ```
5. **Preflight** (2 epochs, about 15 min) proves the run end to end:
   ```bash
   ./kaggle_run.sh push --preflight && ./kaggle_run.sh watch
   ```
   The pulled `out/<ts>/out/report.json` must show `onnx_output [1, 6720, 6]` and the right `test_images`.
6. **Full run** (about 1.3 h):
   ```bash
   ./kaggle_run.sh push --full && ./kaggle_run.sh watch
   ```
   Then `mv out/<timestamp> out/full<kaggle version>`.
7. **Check the new model locally:**
   ```bash
   cp out/full<N>/out/panel_detector.onnx ../../apps/desktop/resources/models/panel_detector.onnx
   cd ../.. && training/.venv/bin/python training/panels/parity_fixture.py && pnpm -C apps/desktop eval:panel-parity
   ```
   Then in the dev app, with `NARATOR_MODELS=remote` **commented out** in `apps/desktop/.env` (otherwise dev
   downloads the published model instead), chunk a chapter you haven't corrected and look at it.
8. **Ship it:** a new app version if the contract changed, then publish the model
   (`docs/INFRA.md` "Publishing models").

## Knobs (`config.yaml`)

| Key | Meaning | Change with care |
|---|---|---|
| `golden` | which chapters, which split | the test chapters are the yardstick |
| `label_mode` / `min_clipped_h` | `clipped` (the working one) or `whole` (v1: rejected, merged and dropped tall panels); minimum piece height | `whole` also uses `tall_panel_px` / `min_whole_h` |
| `window_h` / `stride` | the window layout | **must equal the app** (below) |
| `neg_fraction` | share of empty windows kept | |
| `max_series_fraction` | cap per series (0.65 so the added Mafia Nanny chapters fit; Mafia Nanny is about 60 % of train) | style bias |
| `expect_images` | written by `./kaggle_run.sh dataset` | don't edit by hand |
| `yolox.input` | `[h, w]` network input | **must equal the app** (below) |
| `yolox.epochs`, `batch_per_gpu`, augmentation | training | batch 8 at 1280×256 fits a T4 |

## The contract with the app

If you change any of these, change the app in the same release (`apps/desktop`):

| Training | App |
|---|---|
| `yolox.input: [1280, 256]` | `chunkerConfig.yoloInputSize` in `main/core/config.ts` |
| `window_h: 4000`, `stride: 2000` | `chunkerConfig.yoloWindowHeight` / `yoloStride` |
| Preprocessing: BGR, `r = min(1280/h, 256/w)`, cv2 bilinear resize, top-left on 114, 0–255, no normalisation | `yoloxTensor` in `main/shared/media/rawImage.ts` (byte-exact cv2 resize) |
| Output `[1, 6720, 6]` = cx, cy, w, h, obj, cls (decoded); score = obj × cls | `decodeYolox` in `main/features/chunking/combine.ts`, run by `main/ml/panelDetect.ts` |
| `clipped` labels (cut pieces reach the window edge) | `pickPanels` + `edgeClipMargin` 24 (`main/shared/media/panelGeometry.ts`, `chunkerConfig`) |
| conf / NMS used to judge the model (0.5 / 0.7) | `chunkerConfig.yoloConf`, `ULTRALYTICS_DEFAULT_IOU` in `chunk.ts` |

An app build that doesn't match crashes on the first window ("Got invalid dimensions for input"). That's what
happens when an old app gets a new model, which is why a contract change needs a new `--min-app` when publishing.

## Open items

- **Caption-only cards** ("BUT MEANWHILE…") are still labelled as panels in `panels_v2`. The labelling rule says
  they aren't panels; `build_dataset.py` should skip them, the way `chunk-eval.ts` already detects them, before the
  next dataset. Decide before v3.
- **`edgeClipMargin`** (24) was set for the old 512² model (8 px per model pixel). Now it's about 3 px; about 10 may
  fit better. Measure on the test chapters.
- **Ownership stamp:** the panels export writes no `metadata_props` yet. Reuse facebubble's `src/export.py`
  `stamp()` (plan 15, stage A).
- `budget_hours` in `config.yaml` is unused by the panels kit (it trains a fixed number of epochs).

## History (why it is this way)

- `best.onnx`: Ultralytics YOLO11m at 512², labels from older model output. **AGPL**, being removed.
- **v1** (plan 13, run v8): the same YOLOX-S, but `whole` labels and a new `combineWindows`. In the app it merged and
  dropped panels; rejected.
- **v2** (plan 14, run v9): the old labelling (`clipped`), the old combine (`pickPanels`), the new input. Accepted.
- Earlier runs v6 and v7 froze for 12 h on the stdout pipe (see README traps).
