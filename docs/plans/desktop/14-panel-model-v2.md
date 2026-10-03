# 14. Panel model v2: the old model's behaviour, the new input size

> Written 2026-10-03 from the user's direction after testing plan 13's model in the app. Replaces plan 13's
> "whole panels only" approach. Plan 13's tooling (parity test, gate eval, `yoloxTensor`) is reused.

## Why

Plan 13's model (v1) learned to draw only panels that sit whole inside a window, and the app combined windows with
the new `combineWindows`. In the app it merged panels that should be separate, kept apart panels that belong
together, and dropped long panels. The old setup did better: `best.onnx`, plus the simplified chunk code from
`a34e0de`. That code is `pickPanels` (the tallest box wins, pieces cut by a window edge are joined, overlapping
neighbours split at the midpoint), with no gap fallback and no union, and `edgeClipMargin` raised from 15 to 24 px
(the gutter fix).

## What we're building

| | `best.onnx` (old) | v1 (plan 13) | **v2 (this plan)** |
|---|---|---|---|
| Labels | unreviewed model output | your corrected panels, **whole panels only** | your corrected panels, **every panel in every window it overlaps, cut at the window edge** (the old labelling, `tools/training/export_panels.py`) |
| Gutters in the box | yes (boxes were loose) | no | no: your corrected boxes are tight, which is the "gutter decreased" part |
| Input | 512×512 | 1280×256 | **1280×256**, kept |
| Architecture | YOLO11m (AGPL) | YOLOX-S (Apache-2.0) | YOLOX-S, same training kit |
| Combine in the app | `pickPanels` (a34e0de) | `combineWindows` + refill | **`pickPanels` (a34e0de)**, unchanged |

The model learns to draw a cut panel up to the window edge, exactly what `pickPanels` expects: an `edgeClipped` piece
is used only where no window saw the panel whole, and there the pieces are joined end to end.

## Dataset (`tools/training/datasets/panels_v2`, built 2026-10-03)

- **Same series and chapter splits as v1** (`tools/training/panels/config.yaml`):

  | Series | Train | Val | Test |
  |---|---|---|---|
  | Mafia Nanny | **31–35** (added on request), 37–39 | 36 | 40 |
  | Mad Demon | 2, 3 | | 1 |
  | Morgana | 1, 2 | | 3 |
  | Lore Olympus | 1–3 | | 4 |

- **Windows:** 4,000 px tall, stride 2,000, the same layout as the app.
- **Labels:** `label_mode: clipped`. A panel is labelled in a window as `panel ∩ window`, kept when at least 40 px
  remain (`min_clipped_h`, the old exporter's value). No extra tall-panel windows: the cut pieces cover tall panels.
- **Negatives:** about 10% of empty windows are kept (only 1 exists in train).
- **Per-series cap:** raised from 40% to 65% so the added Mafia Nanny windows aren't dropped. Mafia Nanny is now about 60% of
  training, a style-bias risk the 3 other test series will show.
- **Counts:** train **789** windows / 977 panels (482 / 664 before the Mafia Nanny 31–35 addition), val 55 / 59,
  test 251 / 353.
- **QA:** `qa/<split>/*.jpg` (green = whole panel, orange = a piece cut by the window edge) and
  `qa/review_sheet.jpg` (16 windows, 4 per series) and `qa/review_sheet_mafia_31-35.jpg` (the added chapters).

## Steps

1. **You approve the dataset** (review sheet + QA folders). Open questions below.
2. **Kaggle (we've used Kaggle for these runs, not Colab):**
   - point `kaggle_run.sh` at `panels_v2`, then `upload` a new dataset version;
   - `push --full`: same YOLOX-S, 1280×256, 50 epochs. The training-output fix from v8 is already in;
   - your go before the push.
3. **Gate (local, `eval:chunk`):** old `best.onnx` vs v2, **both through `pickPanels`**, on the 4 test chapters.
   Also measure `edgeClipMargin` 24 against about 10: one model pixel is now about 3 image px instead of 8.
4. **App:** put back a34e0de's `slidingWindowDetect` + `pickPanels` in `chunk.ts`. The worker keeps the YOLOX
   preprocessing at 1280×256. The uncommitted `combineWindows` switch is dropped.

## Open questions for the user

- **Caption-only cards** ("She's beautiful.", "BUT MEANWHILE…") are panels in the DB, so v2 learns to draw them,
  like the old model did. Keep that, or leave them out of the labels (your earlier rule)?
- **Slivers:** a cut piece as short as 40 px is labelled. Keep the old value, or raise it (for example to 100)?
