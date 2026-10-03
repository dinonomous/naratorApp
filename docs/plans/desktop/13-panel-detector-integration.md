# 13. Panel detector integration (plan 11 §D, F, G)

> **Status (2026-10-03): P1–P3 done, gate not passed, P4 not started.**
> - P1 `28315a0` (combine core + check). P2 + P3 `921485f`: `yoloxTensor`, `ml/panelDetect.ts` (parity 0.017px),
>   `eval:panel-parity`, `eval:chunk`.
> - **P2 deviated from the plan:** the app's `yolo.worker.ts` and `MODEL_FILES['panel-detector']` were NOT switched
>   (still `best.onnx`); the shared runner is `ml/panelDetect.ts`. Switching is P4.
> - **Gate result:** `eval:chunk` fails today, against ground truth that is mostly old-model output. Caption-only GT
>   panels (user: not panels) are found with facebubble and ignored. The user re-checks the test chapters against
>   `tools/training/panels/LABELLING.md`, then the gate is re-run.

> Written 2026-10-03, after the Kaggle full run (`narrator-panels` v8). This plan is the "make it work in the app"
> half of [11-panel-detector.md](11-panel-detector.md).
> Run as staged delegation (`.claude/skills/delegate-stage`): Sonnet builds each stage and Opus verifies it.

## Context

**The new model:** `apps/desktop/resources/models/panel_detector.onnx`, 36 MB, sha `8516fdbb…2600`.
- Source: `tools/training/panels/out/full8/out/`.
- YOLOX-S (Apache-2.0, COCO weights), trained only on your corrected panels, 50 epochs. Loss fell from 2.5 to 0.9.
- **It has no accuracy numbers yet.** The Kaggle run only proved the export, so the gate (P3) is what decides.

**It is meant to behave differently from `best.onnx`:**

| | `best.onnx` (today, AGPL) | `panel_detector.onnx` (new) |
|---|---|---|
| Labels | unreviewed model output; 49% of boxes were panels cut by the window | **only panels whole inside the window** |
| At a window edge | draws the piece it can see | trained to draw **nothing** for a cut panel |
| Input | 512×512, the 800×4000 window squeezed (≈7.8 image px per model px) | **1280 tall × 256 wide** (3.125 image px per model px; an 800×4000 window fills it exactly) |
| Combine | `pickPanels`: tallest box wins, cut pieces joined | **pick one box per panel** (below) |

## The model's contract (must match training exactly)

The YOLOX `ValTransform` at commit `d872c71`, which `tools/training/panels/out/full8/YOLOX/yolox/data/data_augment.py`
holds:

**Window:**
- full strip width × 4,000 px, stride 2,000;
- the last window is shorter (`min(y+4000, H)`), exactly as `export.py sliding_windows` made the training windows.

**Preprocess:**
- **BGR** (training read PNGs with `cv2.imread`);
- `r = min(1280/winH, 256/winW)`, resized with **cv2 INTER_LINEAR**. The app uses `resizeBilinear` in
  `shared/media/rawImage.ts`, the cv2-equivalent added by facebubble S1, because sharp antialiases and drifted
  boxes 9.5 px;
- placed **top-left** on a canvas filled with **114**;
- CHW, float32, **0–255 with no /255** and no mean/std. Input `[1,3,1280,256]`.

**Output** `[1,6720,6]`:
- `cx, cy, w, h` in input pixels (`decode_in_inference = True`), then `obj` and `cls`, both already sigmoided;
- score = `obj · cls`;
- box in window pixels = (cx − w/2)/r, …;
- no letterbox offset, because the padding is bottom and right only.

## The combine algorithm (the part you asked about)

Inputs: every window's boxes (after per-window threshold and NMS), each with its window `[y0, y1]` and whether the
window's top and bottom edges are cuts or the image's own edges.

1. **Global coordinates:** add the window's `y0`.
2. **Drop cut-edge partials:**
   - a box within `edgeMargin` of a window edge that is a **cut** (not the image's top or bottom) is a piece of a
     panel, which the model was trained not to draw, so it's dropped;
   - boxes at the image's real top or bottom are kept.
   - Exception (step 5): the pieces are kept aside, in case no window ever saw that panel whole.
3. **Same panel in two windows → choose one** (your main edge case). With stride 2,000, every panel up to 2,000 px is
   whole in **two** windows, so most panels arrive twice.
   - **Same panel** means IoU ≥ `dupIou` (0.6), **or** one box ≥ 85% inside the other (intersection over the smaller
     box). The second rule also catches a nested sub-box the model shouldn't draw.
   - From each cluster, **keep one box, never a union** (a union is how panels came out wider than their frame).
   - **Which one:** the box from the window where the panel sits **most centrally**, i.e. the largest distance from
     the box to its window's cut edges. The model saw the most context around it there. Ties go to the higher score.
   - P3 measures this against "highest score" and a score-weighted average of the cluster's boxes. The default
     changes only if the numbers say so.
4. **Neighbours that still overlap** (a gutter of a few pixels, with both boxes overshooting) share the difference
   at the midpoint, as `pickPanels` does today. Real panels almost never overlap: 99.6% of corrected neighbours have
   a gutter.
5. **Tall panels nobody saw whole** (refill pass):
   - stride 2,000 guarantees panels **≤ 2,000 px** are whole somewhere;
   - **7.5% of panels are taller** (up to 3,735 px measured), and those can be cut in every window, so they leave a
     **hole**;
   - after pass 1, find every vertical stretch ≥ `minGap` (about 300 px) with no kept panel and non-blank pixels;
   - run **one extra window centred on each hole**, which is exactly how the training made its tall-panel windows;
   - add those boxes and go through steps 2–4 again;
   - a panel taller than 4,000 px can never be whole: only then are the step-2 pieces joined end to end
     (today's `pickPanels` join, kept only as this last fallback).
6. **Order and clamp:** sort by `y1`, clamp to the image, drop boxes under `minPanelHeight` (100 px).

**Other edge cases, each one a check case:**
- the last short window is padded at the bottom; a remainder under 64 px is skipped (as today);
- a strip wider than 800 px (stitched pages) gets right padding and a smaller `r` → still valid; manga stays out of
  scope (plan 12);
- the model's box overshoots the image by a pixel or two → clamped at write (as today);
- a credits or blank page with no panels → the existing "No panels detected." error, unchanged;
- a hole that is really just a white gap between panels → the refill window finds nothing, and that's fine; the hole
  test skips blank stretches (row std below the content threshold), so a long gutter costs no inference.

## Stages

### P1. Pure core + checks (no model, no app)
- New `main/features/chunking/combine.ts`, pure and import-free apart from types:
  - `yoloxInputScale(winW, winH, inW, inH)`;
  - `decodeYolox(output, r, conf)` → `ScoredBox[]`;
  - `combineWindows(windows, imgH, cfg)` → `Box[]`, steps 1–4 and 6;
  - `findHoles(panels, rowIsBlank, imgH, minGap)` → `[y0,y1][]`;
  - `refillWindows(holes, imgH, windowH)` → `[y0,y1][]`;
  - the >4,000 px fallback join.
  - Reuse `standardNms` and `iou` from `shared/media/panelGeometry.ts`.
- `tools/checks/panelCombine.check.ts`:
  - **the same panel in 2 windows → 1 box**, from the more central window;
  - near-identical boxes, highest score vs most central, both behave as documented;
  - a nested sub-box is dropped;
  - a cut-edge partial is dropped, while the image top and bottom boxes are kept;
  - two neighbours overlapping by 3 px → midpoint split;
  - a 2,600 px panel cut in both windows → a hole → a refill window centred on it;
  - a 4,500 px panel → joined pieces;
  - a blank gutter stretch → no hole;
  - the last short window → `r` and padding correct;
  - an 800-wide window → `r = 0.32` with no padding.

### P2. Preprocess, worker, parity
- `rawImage.ts`: add `yoloxTensor(img, inH, inW)` (BGR, `resizeBilinear`, top-left, 114 fill, 0–255).
- `ml/workers/yolo.worker.ts`: since facebubble S1 it is the panel model only. Switch it to the rectangular input and
  `decodeYolox`, keeping the per-window NMS.
- `ml/workerPool.ts`:
  - `MODEL_FILES['panel-detector']` → `panel_detector.onnx`;
  - `best.onnx` stays reachable **only for the gate eval**, which reads the file directly, not through the pool.
- `core/config.ts` `chunkerConfig`:
  - `inputSize: [1280, 256]`, `conf`, `nmsIou`;
  - `edgeMargin` (re-measured: 1 model px is now 3.1 image px, so about 10 px, not 24);
  - `dupIou`, `containFrac`, `minGap`, `refill: true`.
- Parity: `tools/evals/panel-parity.ts` against a Python dump of the YOLOX ONNX run with `ValTransform` on about 6
  windows from 3 series. The boxes must match within ±3 px and the scores within ±0.02. This is the same pattern as
  facebubble's `facebubble-parity`.

### P3. The gate (decides the swap; plan 11 §F)
- `tools/evals/chunk-eval.ts`: plain node and onnxruntime-node, on a **copy** of the dev DB.
- Ground truth = the corrected panels of the **test chapters**: Mafia Nanny 40, Mad Demon 1, Morgana and Oz 3, Lore
  Olympus 4. All are 800 px wide, with 83/134/85/51 panels.
- It runs both pipelines with the same code the app runs (the eval only swaps the model runner):
  - **old:** `best.onnx` at 512 letterbox + `pickPanels`;
  - **new:** `panel_detector.onnx` + `combineWindows` + refill.
- Per chapter it reports:
  - GT count, predicted count;
  - **missed**, **extra**, matched at IoU ≥ 0.9;
  - edge error p50 and **> 40 px count**;
  - seconds.
- Variants, so each choice is made by numbers:
  - stride 2,000 with and without refill, and 1,250 without;
  - pick by most central vs highest score vs weighted average;
  - `edgeMargin` 6/10/16.
- Contact sheet of every miss and extra on the new model.
- **Swap rule (plan 11):** the new model's missed, extra and edges > 40 px must each be ≤ the old model's on
  **every** test series. **You decide on the swap after seeing the table.**

### P4. Switch the app (after the gate and your go)
- `features/chunking/chunk.ts`:
  - `slidingWindowDetect` → windows + `combineWindows`;
  - then the refill pass (holes come from the decoded strip's row std; no second decode of the whole strip);
  - progress messages for the refill windows.
- Delete:
  - `pickPanels` and its check, apart from the fallback join, which moves into `combine.ts`;
  - `decodeYoloOutput`, `computeLetterbox`, `letterboxTensor` and `ULTRALYTICS_DEFAULT_IOU`, if nothing else uses
    them after facebubble S1;
  - `best.onnx` from `MODEL_FILES`.
- **Corrected chapters are never re-chunked** (`chunk.ts` deletes and recreates panels). The new model only applies
  to chunk runs from now on.
- `pnpm -C apps/desktop smoke`, then a chunk run in `pnpm dev` on a chapter that hasn't been chunked yet. Look at it
  in the editor.

### P5. Docs and delivery
- `CLAUDE.md`: the chunking lines (combine rule, refill, `yolo.worker` = YOLOX panel).
- `docs/desktop/ml-and-models.md`, `docs/LICENSING.md`: the registry row (YOLOX Apache-2.0, trained on your own
  labels).
- `09-model-ownership.md`: `best.onnx` is retired.
- `tools/training/panels/README.md`: record the pipe-fill bug (v6/v7 froze at 83,895 bytes of log, fixed in v8).
- **Publishing through model delivery is your decision.** This model has no AGPL teacher and no scraped training
  set, only your corrected panels.

## Verification
- P1: `pnpm check` green, with the combine cases above.
- P2: parity within tolerance; `pnpm typecheck` and `pnpm lint`.
- P3: the gate table and contact sheets, read by you before any swap.
- P4: `smoke` passes; a real chunk run in the app looks right in the editor; `pnpm check` and `typecheck` green.
