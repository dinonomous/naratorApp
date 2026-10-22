# facebubble (faces, speech bubbles, free text): runbook

Kit: `training/facebubble`. Shared setup and Kaggle traps: [README.md](README.md). Design and rationale:
`docs/plans/desktop/10-facebubble-detector.md`.

One model, three classes, run on each panel crop by the castId stage:
- `face`: grouped into characters with CLIP;
- `bubble`: stored in `panel_bubbles`, drives the auto video frame;
- `text_free`: text outside bubbles, stored but unused.

A fourth class, `tail`, is being added: MagiV2 is its teacher, used with its author's permission. The plan and
its status are in [tail-detection.md](tail-detection.md).

**Nobody hand-labels this data.** Two older detectors (the *teachers*) label our panels plus about 8,000 safebooru
images; a small clean-licence model (the *student*) learns from those labels.

## The run that works: Kaggle `narrator-facebubble` v11 (2026-10-02)

| | |
|---|---|
| Winner | **RF-DETR-S** (`rfdetr==1.11.1`), beat YOLOX-S @ 960 in the bake-off on face recall |
| Input | **768 × 768** square squash, RGB, ImageNet mean/std (the size sweep picked 768 from 512/640/768) |
| Data | 3,210 app panel crops (328 dropped as ambiguous) + 8,000 safebooru images (1,420 dropped) |
| Teachers | faces: `Fuyucchi/yolov8_animeface` yolov8x6 (AGPL, labels only, 2 passes on the run); bubbles + text: `ogkalu/comic-text-and-bubble-detector` (Apache-2.0) |
| Time | 11.07 h of the 11.25 h guard, 2 × T4 (RF-DETR on one) |
| Output | `out/full11/out/exports/facebubble.onnx`, 116 MB, sha256 `d5d446ebc597c28c1cdbd05cefb8f975395d1171ec59ecc961cf83c26f08a527`, stamped owner Dineshwar Nagubothu |

Held-out test chapters, against teacher labels, IoU 0.5 (`out/full11/out/exports/model_card.md`):

| Class | Precision | Recall | Threshold | Gate |
|---|---|---|---|---|
| face | 0.952 | 0.968 | 0.45 | pass |
| bubble | 0.990 | 0.985 | 0.35 | pass |
| text_free | 0.719 | 0.780 | 0.40 | fail (unused by the app) |

- **Speed:** CPU p50 is 0.92 s per panel, 0.20× the face teacher.
- **Framing** (the Python rule) against the 732 hand trims: IoU p50 0.83, 76 % at or above 0.7.
- **In the app:** parity with Python is 0.00 px. Face recall and grouping are measured in `eval:facebubble`.

## Retrain, step by step

All commands run from `training/facebubble`.

1. **Data in the app.** Run the chunk stage on the series you want (more art styles = better). Add one **test**
   chapter per new series to `split.test_chapters` in `config.yaml`.
2. **Build** (copies `app.db`, writes one JPEG per panel + `manifest.json` with train/val/test by chapter):
   ```bash
   ./kaggle_run.sh build
   ```
3. **Upload** (private dataset `<you>/narrator-facebubble-data`, waits until ready):
   ```bash
   ./kaggle_run.sh upload
   ```
4. **Prove the run cheaply.** Either:
   - `./kaggle_run.sh push --preflight`: every step for real, 2 epochs, about 20 min; or
   - `--smoke`: tiny everything, about 45 min.

   Then `./kaggle_run.sh watch`, and read `out/<ts>/` (`state.json`, `bakeoff.json`, `eval/`, `qa/`).
5. **Full run:** about 11 h, roughly a third of the weekly GPU quota.
   ```bash
   ./kaggle_run.sh push --full && ./kaggle_run.sh watch
   ```
   - If it stops for session time, it writes `out/next_session.json`. Continue with
     `./kaggle_run.sh push --full --resume-from <you>/narrator-facebubble`; finished phases are skipped.
   - Then `mv out/<ts> out/full<kaggle version>`.
6. **Check locally:**
   ```bash
   cp out/full<N>/out/exports/facebubble.onnx ../../apps/desktop/resources/models/facebubble.onnx
   cd ../.. && training/.venv/bin/python training/facebubble/parity_fixture.py && pnpm -C apps/desktop eval:facebubble-parity
   ```
   - Then `pnpm -C apps/desktop eval:facebubble <copy of app.db>` (face recall, `faceMargin`) and
     `eval:framing <copy>`.
   - Run castId on a fresh chapter in dev (with `NARATOR_MODELS=remote` commented out in `apps/desktop/.env`).
7. **Ship:** publish via `docs/INFRA.md` "Publishing models". facebubble is **held until a lawyer clears it**,
   because of the AGPL teacher labels (plan 09 / 15).

**Local dry run** (no GPU, no quota): every notebook cell runs, the trainers only print their commands.
```bash
cd training/facebubble
for m in src.teachers src.evaluate src.framing; do ../.venv/bin/python -m $m; done      # self-checks
cp notebook.ipynb _nb_smoke.ipynb && ../.venv/bin/python ../set_run.py _nb_smoke.ipynb '{"smoke": True}'
FB_DRY=1 ../.venv/bin/jupyter nbconvert --to notebook --execute _nb_smoke.ipynb
```
`FB_OFFLINE=1 ./kaggle_run.sh build` builds the staging folders without Kaggle credentials.
`FB_KAGGLE_ROOT=<dir>` rehearses the exact Kaggle paths locally (`.rehearsal/`).

## Phases (the notebook cells, `src/pipeline.py`)

| Phase | What | Budget (`budget_hours`) |
|---|---|---|
| A | safebooru fetch (resumable), teacher labels (TTA + WBF), MagiV2 tails (`src/tails.py`, own venv), COCO + QA sheets | 1.5 h + 2.5 h tails |
| B | bake-off: YOLOX-S @ 960 vs RF-DETR-S @ 640, 1 h each on 40 % of the data; winner = best face recall under the latency gate | 2 × 1 h |
| C | the winner on all data | up to 8 h |
| D | gates, size sweep, INT8 trial (kept only if faster and still passing), framing vs hand trims, ONNX stamp + model card | 0.5 h |

Each phase checks the session clock first; state lives in `out/state.json`, so a crash or a new session picks up
where it stopped. `RUN_OVERRIDES` (cell 1) can skip phases (`{"RUN": {"A_data": False}}`), force a winner
(`{"winner": "rfdetr"}`) or override config (`{"cfg": {...}}`).

## Knobs (`config.yaml`)

| Key | Meaning |
|---|---|
| `owner` | stamped into the ONNX metadata and model card. Your legal name |
| `split.test_chapters` | held-out chapters per series (never trained on) |
| `safebooru` | how many images per art-style group (`total` 8000) |
| `teachers.face_expand` | the face boxes are enlarged to cover hair (top 0.35, sides 0.12, bottom 0.05). **The app's `castConfig.faceMargin` (0.20) is added on top**: retune it if you change this |
| `teachers.keep_conf`, `ambiguous_band` | which teacher boxes count, and which images are dropped as ambiguous |
| `gates` | pass/fail per class + latency ratio |
| `rfdetr`, `yolox` | trainer settings (T4-measured batch sizes) |

## The contract with the app

| Training | App |
|---|---|
| RF-DETR, square squash to 768, RGB, /255, ImageNet mean/std | `main/ml/facebubble.ts` (`resizeBilinear`: byte-exact cv2) |
| Outputs `dets [1,Q,4]` cxcywh normalised + `labels [1,Q,4]` logits; sigmoid, last column = background; no NMS | `main/ml/rfdetrDecode.ts` |
| Thresholds face 0.45, bubble 0.35, text_free 0.4 (model card) | `castConfig.facebubble.thresholds` in `main/core/config.ts` |
| `face_expand` boxes | `castConfig.faceMargin` 0.20 |

## Open items

- The face labels come from an AGPL teacher. Hand-checking the faces (or another teacher) removes that question. It
  is a lawyer item (plan 15).
- `text_free` misses its gate. The app ignores the class; train it further only if a feature needs it.
