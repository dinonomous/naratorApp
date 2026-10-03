# Plan: our own panel detector (replaces AGPL `best.onnx`), trained on your reviewed chapters

> Status 2026-10-02: planned, waiting on the user's corrected chapters. Start point for a new session: `HANDOFF-detectors.md`.
> Scope: **webtoon / manhwa / manhua vertical strips only.** Manga is a separate future plan (last section).

## Context

`apps/desktop/resources/models/best.onnx` (single-class "panel" YOLO, 512×512 input) is an Ultralytics YOLO11m
fine-tune: AGPL, can't ship, and its `best.pt` only exists in the user's Colab. Its training data had measured defects
(memory `chunk-merge-audit`, `panel-model-training-plan`):
- 49% of labels (2,860/5,836) were panels **cut by the 4,000 px window edge** → the model learned to end panels at
  window borders → panels came out split ("divided") at seams.
- labels were unreviewed model output; an inconsistent side-bubble rule; editorial trims inside boxes; no empty
  windows; 85% one series; no held-out test; 800×4000 window squeezed into 512×512 (80% padding, ~7.8 image px per
  model px).

Goal: a clean-licence panel model trained **only on chapters the user corrected**, with one written labelling rule,
that beats today's `best.onnx` on held-out chapters (missed, extra, edge error) — then swap it in.

## User decisions (2026-10-02)

1. **Side bubbles: rule A** — the panel box widens to include every bubble attached to the panel; text is never cut.
2. **Gutter bubbles** belong to the panel their **tail points to** / the panel they read with; that panel's box
   extends to include them.
3. **Golden chapters:** Mafia Nanny ch37–40 locked in, **ch40 = held-out test**. The user adds more manhwa in
   different art styles and corrects them (recommendation below).
4. **Review flow:** the user corrects bboxes in the app as today and **tells me which chapters are done**. No app
   changes, no review button. The export reads a chapter list in config.
5. **Manga is out of this plan** (future plan, see the end).

## Measured facts this plan rests on (staged DB copy, 2026-10-02)

- Panel height: p50 1,301 px, p90 1,892, p99 2,748, max 3,735. >1,600 px: 23%; >2,000: 7.5%; >3,000: 0.5%.
  → windows must stay 4,000 px tall (smaller windows would never show 23% of panels whole).
- Strip width 800 px (all downloaded webtoon chapters); panel width p50 791.
- Hand-edited ch37–40: 99.6% of neighbouring panels are separated by a gutter (none overlap) → gutters are never
  part of a panel; the model must learn tight edges.
- Inference path (code map): `chunk.ts` windows W×4000, stride 2000; `rawImage.ts letterboxTensor` (Ultralytics-style
  centre letterbox, pad 114, RGB /255); `panelGeometry.ts decodeYoloOutput` reads `[1,5,N]` (single class hardcoded);
  `pickPanels` (tallest box wins, clipped boxes joined, overlaps split at midpoint); `yolo.worker.ts` builds a square
  `[1,3,imgsz,imgsz]` tensor and is shared with the face detector.
- Editing (`renderer/components/chapter/RawImageBboxCanvas.tsx` → `main/features/library/routers/panels.ts`
  `updateBbox`/`add`/`remove`) changes rows in place; no reviewed marker → the export reads the user's chapter list.
  **Re-running chunk on a chapter deletes and recreates its panels (`chunk.ts:100`): never re-chunk a corrected chapter.**
- Scorer: `apps/desktop/tools/eval-out/chunk/score_all.py` mirrors `pickPanels`; GT = `edited_panels.json` per chapter;
  raw boxes from `detect.cjs <img> <stride> <out.json>` (`MODEL=` selects the ONNX; needs `pnpm check` built files).

## Recommended golden set (answer to "how many and which")

Target **~16 chapters, 4 series**, chosen by art/layout axis (~60–80 panels each). One test chapter per series.

| Series (source) | Axis it covers | Train | Test |
|---|---|---|---|
| The Mafia Nanny (have) | colour webtoon, white gutters (baseline) | 37, 38, 39 | 40 |
| Return of the Mad Demon (imported, 3 downloaded) | dark/black gutters, murim action, heavy SFX | 3 | 1 |
| Morgana and Oz (have, 3 ch) | western webtoon, wide gutters | 2 | 1 |
| **New: painted / full-bleed webtoon** (e.g. Lore Olympus, Webtoons) | few or no frames — the hardest case | 3 | 1 |
| *(optional)* a colour manhua (e.g. Tales of Demons and Gods) | dense bubbles, effects breaking frames | 3 | 1 |

**Minimum to start (~11 chapters):** MN 37–40, Mad Demon 2+1, the painted webtoon 2+1, Morgana 1+1. More series beat
more chapters of one series. Swap any title for another with the same axis (sources: Webtoons, Asura, generic).

## The work

### A. Labelling rule (before any correction work)
`apps/desktop/tools/training/panels/LABELLING.md`, one page, with example crops from ch37–40:
- box = art frame ∪ attached bubbles (rule A); gutter bubbles go to the tail's panel; gutter space never inside a box;
- one continuous image = one panel; full-bleed art without frames = the art region between gutters;
- **no editorial trims in the panel box** — trims go only in the framing editor (`trimBbox`).
- Action for the user: re-check ch37–40 against it (ch37 cut side bubbles to the frame; panel 32 was trimmed
  editorially) and fix them in the app.

### B. Export (`apps/desktop/tools/training/panels/export.py`; replaces `export_panels.py` logic)
Reads a COPY of app.db, only the chapters in `config.yaml: golden: {series: [chapters]}`.
1. **Whole-panel labels only** (item 1): a panel is labelled in a window only if fully inside; cut by the window edge
   → no label there (it is labelled in the window that holds it whole).
2. **Extra windows centred on tall panels** (item 9): every panel 2,000–3,735 px gets one window holding it whole.
3. **Empty/negative windows kept** (item 5): ~10% of windows with no whole panel.
4. **Per-series cap** (item 6): no series > 40% of training windows.
5. **Split by chapter**: test chapters never in train/val (item 7); val = 1 chapter per series.
6. PNG windows (lossless, like inference), COCO JSON, stats, and **QA sheets** (every window with its boxes) for the
   user to check before any GPU time.

### C. Input geometry (item 8)
Keep the 4,000 px window. Model input 512×512 (window letterboxed to 102×512, 80% padding) → **rectangular 256 wide ×
1,280 tall**: 3.1 image px per model px instead of ~7.8, ~1.25× the compute. Training and `chunk.ts` must use the
same letterbox.

### D. Seam guarantee at inference (item 9)
Stride 2,000 guarantees panels ≤2,000 px are whole in some window; 7.5% are taller. Measure on the golden set:
stride 2,000 vs 1,250 (guarantees ≤2,750 px = 99%) — chunk time vs missed/split panels; pick by numbers.

### E. Training (item 10) — Kaggle, reusing the facebubble kit
**YOLOX** (Apache-2.0, COCO weights) at input (1280, 256); same pattern as `tools/training/facebubble/` (code embedded
in the notebook, 1 GPU, batch from a measured run, preflight first). Human labels → no teacher phase. Aug: horizontal
flip on, vertical flip off, no mosaic, scale ±10%.

### F. Evaluation and the swap gate (items 7, 11)
1. Model alone: per test chapter, recall/precision at IoU 0.9 and edge error (px) vs whole-panel labels.
2. End-to-end: new ONNX → `detect.cjs` raw boxes → `score_all.py` (`pickPanels` mirror) on every test chapter;
   same for today's `best.onnx`.
3. Swap only if missed, extra and edges >40 px are all ≤ today's on every test series.

### G. App integration (after the gate, your go)
`main/core/config.ts` chunker input size; `rawImage.ts`/`panelGeometry.ts` letterbox + decode for the YOLOX output
and rectangular input; `yolo.worker.ts` tensor shape per model (keep the face path working); publish via model
delivery only after counsel (plan 09).

### Out of scope
Bubble class in the panel model (item 12: the face+bubble model provides bubbles; attaching them is app work).
Manga (below).

## Order and who does what

| Step | Who | Needs |
|---|---|---|
| 1. LABELLING.md + recheck ch37–40 | me → you | — |
| 2. Download + chunk the chosen chapters (chunk once, never re-chunk), correct in the editor, tell me which are done | you | step 1 |
| 3. Export + QA sheets (no GPU) | me | ≥11 chapters done |
| 4. You review QA sheets | you | step 3 |
| 5. Kaggle preflight (~15 min) then full training | me, your go | step 4 |
| 6. Gate vs today's model on held-out chapters | me | step 5 |
| 7. App integration | me, your go | gate passed |

The manga note at the end is also recorded as its own plan: [12-manga-panels.md](12-manga-panels.md).

## Verification
- Export: self-check on a synthetic strip (a panel cut by a window edge is unlabelled there and labelled whole in
  another window; tall-panel window present; no test chapter in train/val) + QA sheets reviewed by the user.
- Kaggle: preflight before the full run; every GPU number read from the log.
- Gate: `score_all.py`-style table, new vs old, per test chapter.

## Future (separate plan): manga

Not part of this plan. Recorded so it isn't lost (user, 2026-10-02):
- **Manga needs its own algorithm.** Its unit is the **page**; pages should be handled separately, not as one long
  stitched image. (Today `features/sources/shared/stitch.ts` stacks all pages into one strip at the widest page's
  width — study whether manga should skip stitching.)
- **Right-to-left reading order** must be studied: panels in rows, rows top→bottom, right→left within a row;
  irregular grids, borderless panels, double-page spreads.
- **Classification manga vs manhwa/webtoon** is needed (per series, maybe auto-detected) to route each to its
  algorithm and reading direction.
- Today's combine (`pickPanels`) is 1-D: side-by-side panels overlap fully in y, so one is deleted — manga needs a
  2-D combine; panel order is by y only (`countPanelsAbove`).
- Library already has chainsaw-man (97 ch), kage-no-jitsuryokusha (95), mushoku-tensei (15) imported, none downloaded.
