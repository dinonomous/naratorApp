# Plan 09: Own the detector models (licence + retraining runbook)

Plan [04](04-detector-retrain.md) picks the framework (YOLOX, Apache-2.0) and lists the stages R0–R5. This plan
adds two things it doesn't cover:
1. **Ownership.** How the replacement models end up legally and practically yours, for use only inside Narrator.
2. **The runbook.** Step-by-step instructions for retraining from the data already in `app.db`, with the measured
   counts.

Nothing here is legal advice. Items marked **counsel** need a lawyer before release.

> **Status (2026-10-03).**
> - **Face model: replaced in the app** by our `facebubble.onnx` (RF-DETR 768, plan [10](10-facebubble-detector.md) §12;
>   commits `0b7acd6`, `2bc7edc`, `408224f`, `921485f`). `anime-face-detector.onnx` is no longer read by any code. Its
>   labels came partly from an AGPL face teacher, so publishing `facebubble` stays a **counsel** item. The tables
>   below describe the 2026-10-01 starting point.
> - **Panel model: gate pending.** `panel_detector.onnx` (YOLOX-S, our labels) is built and has an app path
>   (`ml/panelDetect.ts`), but the plan [13](13-panel-detector-integration.md) gate fails for now, so the app still
>   uses `best.onnx` (O-1 for the panel model stays open until then).

## 1. Where things stand (measured 2026-10-01)

### The two models

Both files' own ONNX metadata says `author: Ultralytics`, `license: AGPL-3.0`.

| File | What it is | Source | Can it become ours? |
|---|---|---|---|
| `anime-face-detector.onnx` (390 MB) | `yolov8x6_animeface`, third-party, 1280² input | https://huggingface.co/Fuyucchi/yolov8_animeface (code: https://github.com/Fuyucch1/yolov8_animeface). Trained on 10k safebooru images that were never published | **No.** Someone else's weights under AGPL. Replace it |
| `best.onnx` (80 MB) | YOLO11m, fine-tuned by us on our panels, 512² input | Ultralytics code + Ultralytics' COCO-pretrained YOLO11m weights | **No, not this file.** Every weight descends from Ultralytics' pretrained checkpoint, and it was trained with their code. Fine-tuning doesn't remove that lineage |

**Its dataset (checked 2026-10-01): not published anywhere.**
- Model card and README: "10 000 images manually annotated from safebooru", 70/20/10 split.
- `Train.ipynb`: "Dataset is made on roboflow … Dataset not provided".
- None in the HF repo, no HF datasets under the author, no public Roboflow Universe project found.
- GitHub issue #1 (2025-07) asked for it. The author replied that it was "made for my own usage", offered smaller
  models instead, and never shared the data.
- The author (GitHub `Fuyucch1`) is responsive, so asking is the only route. The annotations are the author's to
  license separately from the AGPL repo. The safebooru images remain third-party art (NC-8).
- A licence for the model itself can't fix O-1: it is fine-tuned from Ultralytics' AGPL `yolov8x6.pt`.

**Not to be confused with `hysts/anime-face-detector`** (https://github.com/hysts/anime-face-detector). Our file
borrowed that project's name, but the Aug 25 prototype (commit `daaab55`) only listed hysts as a *candidate*: it
exported `~/Downloads/yolov8x6_animeface.pt` instead. Checked 2026-10-01:
- hysts' code is MIT. Its weights (Faster R-CNN and YOLOv3 on HF, e.g. `hysts/anime-face-detector-yolov3`) are
  stated as MIT on the model card.
- Its training data is unstated, and the card explicitly gives no warranty on the data's provenance.
- It ships PyTorch safetensors with no ONNX export, so it can't drop straight into `onnxruntime-node`.

So hysts is no copyleft risk. It would still not be *ours* (MIT needs a credit notice), and the data question
stays open.

**Measured 2026-10-01: hysts can't replace the current model.** Same 400 panels from all 4 series, CPU, conf ≥ 0.5
on both sides:
- the current model found 412 faces; hysts YOLOv3 found 322, Faster R-CNN 331;
- about 105 faces were found only by the current model. Contact sheets show most are real: profiles, faces behind
  hair, small or dark background faces, lying-down and chibi faces. hysts' card says it targets near-frontal faces,
  and this is where that shows;
- hysts' own extras were mostly false: speech bubbles, fur, a statue;
- where both find a face, the boxes agree (mean IoU 0.73);
- hysts is faster (0.18 s/panel YOLOv3 vs 2.3 s), which doesn't matter if it drops a quarter of the faces.

It's still usable as a first-draft pre-labeller (section 4), on the understanding that a quarter of the boxes,
mostly profiles, will have to be added by hand.

**What *is* ours and carries over:** the labels (the panel boxes you corrected), `export_panels.py`, the eval
scorer and golden set, and the tuning knowledge (no mosaic, scale 0.1, labelling whole panels). A model trained
from **permissive** starting weights with **permissive** code on these labels has no third-party copyleft in it.
That model is the one that can be yours.

The repo is private, so the LFS copies of these files are not a distribution. Serving them from R2 would be one
(plan 04: don't publish them).

### The data in `app.db` (dev DB, read-only query)

| | Panels | Faces |
|---|---|---|
| Boxes | 3,111 panels in 45 chapters | 2,158 faces in 1,388 panels, 25 chapters |
| Series | mafia-nanny 2,658 (40 ch), morgana-and-oz 242 (3), mad-demon 119 (1), rendezvous 92 (1) | mafia-nanny 2,085, morgana-and-oz 73 |
| Who drew the boxes | The old detector, then your corrections in the editor. **No reviewed flag yet** (R1a not built), so nothing says which chapters you checked | **Only the AGPL face detector** (stored expanded by `faceMargin`). Faces it missed have no box at all |
| Identity labels | n/a | 1,596 faces named; 134 cast refs |
| Other | 732 panels carry an editorial `trim_bbox` (must be excluded from labels) | Face width 29–800 px, mean 336 |
| Already exported | `tools/training/datasets/panels`: 1,275 train + 703 val windows (6.6 GB, old rules) | none |

What this means:
- **Panels:** enough boxes, but they're 85% one series and unreviewed. The work is **review and diversify**, not
  labelling from nothing.
- **Faces:** the boxes are the AGPL model's output, with its misses baked in as "no face here". Training on them
  copies the old model's blind spots and is route (c) from plan 04 (needs counsel). The clean route is to
  **redraw the face boxes yourself** on those 1,388 panels. At about 5–10 s per panel that's 2–4 hours. Then the
  labels are entirely yours and nobody has to rule on (c).

## 2. Ownership: how the model becomes yours

Whether model weights can be copyrighted is unsettled in most countries: they're numbers produced by a training
run, not something a person wrote. So don't rely on copyright alone. Ownership comes from five layers, each
covering a gap in the others.

### 2.1 Clean provenance (the prerequisite)

Every input must be one you have the right to use commercially. Otherwise someone else's licence decides the
terms, as AGPL does today.

| Input | Requirement | Plan |
|---|---|---|
| Training code | Apache-2.0 / MIT / BSD | YOLOX (Apache-2.0) |
| Starting weights | Permissive, COCO-only | `yolox_m.pth` / `yolox_s.pth`. The release states no separate weights licence: **counsel**, or email Megvii |
| Labels | Drawn or checked by you | Panels: reviewed chapters. Faces: redrawn (above) |
| Images | Third-party manhwa pages | **The real open question (audit NC-8): counsel.** Training on copyrighted pages and shipping the result. Manga109-s (commercial ML use allowed, credit required) is the cleanest top-up |

Keep the **paper trail**. It's how you prove later that you made this model:
- the dataset manifest: every image's SHA-256 and source chapter, and the label file's hash;
- the notebook, the YOLOX commit hash, the starting checkpoint's SHA-256;
- the training log and metrics;
- the final ONNX's SHA-256 and the date.

Commit all of it except the images to `tools/training/model-cards/<model>-<version>/`. An auditable record made at
the time is worth more than any notice added afterwards.

### 2.2 Name the owner

- Today the owner is **you personally** (no company exists). Put your full legal name in every notice.
- If you incorporate later, sign a short **IP assignment** that moves the models, data and code to the company.
  Investors and buyers ask for it.
- If anyone else ever labels or trains (a contractor, a friend helping), get a **written assignment** from them
  first. Without one they can co-own what they made.

### 2.3 The licence: proprietary, all rights reserved

There's no open licence for "mine, for my software only", so this is a proprietary licence: you grant nothing
except running the model inside Narrator. A draft for counsel to tighten, shipped as `MODEL-LICENSE.txt` beside the
app and quoted in the Terms:

> Copyright © 2026 <your full legal name>. All rights reserved.
>
> The model files distributed with or downloaded by the Narrator application (the "Models") are proprietary and
> confidential. You are granted a limited, revocable, non-exclusive, non-transferable licence to have the Models
> executed by an unmodified copy of the Narrator application, solely while signed in with an account in good
> standing and solely for that application's features. No other right is granted.
>
> You may not, and may not allow anyone else to: (a) copy, extract, decrypt, dump or otherwise obtain the Models or
> their weights outside the application; (b) use the Models, in whole or in part, in any other software, service or
> research, whether commercial, academic, non-profit or personal; (c) modify, fine-tune, merge, quantise, convert or
> create derivative works of the Models; (d) use the Models' outputs to train, distil or evaluate another model;
> (e) redistribute, sublicense, rent, or publish the Models or benchmarks of them; (f) reverse engineer the
> application to do any of the above.
>
> This licence ends automatically when your account is closed or you breach it, and you must then delete every copy.

The licence binds only people who agree to it, so it also needs a contract:
- **Terms of Service** on the web, which has none today (`apps/web/app` has only `privacy`). Accepted with a
  checkbox at beta sign-up, and again in the app on first run, and the acceptance is recorded (user id, terms
  version, time). The Terms quote the model licence and add a confidentiality clause for beta testers.
- A contract claim (breach of the Terms) works whether or not weights are copyrightable. That's why it matters more
  than the copyright notice.

### 2.4 Keep it secret (trade secret protection)

A secret only stays protected if you take "reasonable measures" to keep it. Most of these already exist
(docs/LICENSING.md):
- models encrypted at rest (`.enc`, AES-256-GCM);
- keys issued per model version, only to signed-in accounts, and revocable;
- never published, private repo;
- confidentiality in the Terms (2.3).

Add only:
- don't post the weights, the dataset or eval numbers on the model's inputs in public (blog posts, HF, Discord);
- write the measures down. One paragraph in LICENSING.md listing them is the evidence that they were "reasonable".

Your ONNX timestamps are IST, so presumably Indian law applies. India has no trade-secret statute: secrets are
protected through contract and breach of confidence. That makes the Terms (2.3) the main instrument there.
**Counsel** confirms.

### 2.5 Mark and fingerprint the files

- **ONNX metadata.** Write your own `metadata_props` at export, replacing the Ultralytics fields: `author` = your
  name, `license` = `Proprietary - see MODEL-LICENSE.txt`, `copyright`, `version`, `training_card` = the card's
  path. It costs one function in the export script, and anyone who opens the file sees it.
- **A hash registry.** The SHA-256 of every released version already goes into `model_versions` (publish-model.ts).
  Keep the card's copy too.
- **A watermark (optional, cheap).** Train with about 20 secret synthetic "trigger" images, each labelled with a box
  no natural image would produce. Then a leaked copy found in someone else's product can be shown to be yours:
  run the triggers and it draws your boxes. Keep the trigger set out of the repo, with the card's hashes. Measure
  that it costs no accuracy on the held-out set (it shouldn't at 20 images in thousands).
- **Registration (optional).** Indian copyright registration is available for the training code and the label
  dataset (a compilation). Registering the weights is uncertain. Registration is evidence, not protection itself;
  ask counsel whether it's worth the fee.

### What this can't stop

- Someone training their own similar model from scratch. Nobody owns "detect comic panels".
- A determined user with a valid licence dumping decrypted weights from memory (LICENSING.md says so already).
  The licence, Terms and watermark are what make that actionable afterwards.

## 3. Runbook: panels

The stage ids refer to plan 04's table.

**Step 0: decisions (you)**
- The labelling rule for side bubbles, written down once: (a) frame + every attached bubble, or (b) frame only.
  Chapters 37 and 38 currently disagree.
- Counsel on NC-8 (training on the pages) and on YOLOX's weights. Training can start while you wait, but
  **publishing waits for the answers**.

**Step 1: diversify (you, free)**
- 85% of the panels are one series, so the model will overfit its gutter style. Import 2–3 more series with
  different layouts (black gutters, full-bleed, wide spreads), 3–5 chapters each.
- Run **only the chunk stage** on them: local ONNX, no paid calls.

**Step 2: review (R1a for the flag, then you)**
- Build R1a: a per-chapter "panels reviewed" flag, a toggle in the chapter editor, and the mutation.
- Correct and flag chapters until you have **at least 15 reviewed chapters from 3 or more series**. Every box in
  a flagged chapter is then a box you checked: that's what makes the labels yours.
- Pick **3 test chapters** (one per gutter style) that are never trained on. Ch37 and ch38 already have golden edits.

**Step 3: export (R1, agent, `tools/training/` only)**

Extend `export_panels.py`:
- reviewed chapters only;
- a panel is labelled only when its window holds it whole;
- some panel-free windows kept as negatives;
- panels with `trim_bbox` excluded;
- test chapters excluded entirely;
- every window **pre-letterboxed to 512² with the app's `computeLetterbox` (centred, pad 114)**, so YOLOX's own
  resize is a no-op and the app's geometry is the only one the model ever sees.

Output COCO layout:
```
datasets/panels-coco/
  train2017/*.png   val2017/*.png   test/*.png
  annotations/instances_train2017.json  instances_val2017.json  instances_test.json
  manifest.json     # sha256 per image + source chapter/window (the provenance record)
```
Delete the old 6.6 GB `datasets/panels` once this exists (it was built by the old rules).

**Step 4: train (R2, you on Colab; agent writes the notebook)**
```bash
git clone https://github.com/Megvii-BaseDetection/YOLOX && cd YOLOX && git rev-parse HEAD   # record the commit
pip install -v -e .          # pin torch/numpy to versions the notebook records; YOLOX's last release is 2022
wget https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_m.pth && sha256sum yolox_m.pth
python tools/train.py -f exps/narrator/panels_m.py -d 1 -b 16 --fp16 -o -c yolox_m.pth
```
`exps/narrator/panels_m.py` is an `Exp` subclass:
- `depth=0.67, width=0.75` (M);
- `num_classes=1`;
- `data_dir` / `train_ann` / `val_ann` pointing at the export;
- `input_size = test_size = (512, 512)`;
- `mosaic_prob=0, enable_mixup=False`: the same reason mosaic is 0 today (tiling 800×4000 windows creates a scale
  distribution inference never sees);
- `max_epoch≈150, no_aug_epochs=15`, `eval_interval=5`.

Try **YOLOX-S as well**: about 9M params against M's 25M. If it passes the R3 gate it's the smaller download.

**Step 5: export ONNX**
```bash
python tools/export_onnx.py -f exps/narrator/panels_m.py -c YOLOX_outputs/panels_m/best_ckpt.pth \
  --output-name panels.onnx --decode_in_inference
```
Then the stamping step (2.5): write `metadata_props`, compute the SHA-256, write the model card.

**Step 6: gate (R3, agent)**
- Run the new ONNX **through the app's own preprocessing** on the 3 test chapters. YOLOX expects **BGR, 0–255, no
  normalisation**; the app sends RGB 0–1 today, and that mismatch is the classic silent accuracy collapse.
- Score with `score_all.py` against the current `best.onnx` on the same split.
- Ship only if extra, missed and edge error are each ≤ today's.

**Step 7: integrate (R4) and publish (R5)**
- Decoder for `[1,N,6]`, BGR/0–255 input, retuned thresholds.
- `best.onnx` replaced (rename it `panels.onnx`), the old decoder deleted.
- You publish with `publish-model.ts`, and LICENSING.md §5.1 gets the provenance row.

**Experiment worth one run afterwards:** a rectangular input (e.g. 1280×256 for 800×4000 windows). Today a window
shrinks to 102×512 inside the square, about 8 image px per model px, which caps how precisely edges can be placed.
YOLOX accepts non-square sizes; the app's letterbox would need the same change.

## 4. Runbook: faces

Same framework, same stages. What differs:

**Labels: redraw them yourself.**
- An agent writes `export_face_panels.py`: every panel that has a `panel_faces` row (1,388) plus about 300 panels
  with none (negatives), cut with `panelImage.ts`'s geometry, written as PNGs with a manifest.
- Load them into **Label Studio** (Apache-2.0, `pip install label-studio`, runs locally) **without pre-labels**.
  Draw a tight box on every face, including the ones the old model missed. A faster option with no AGPL question:
  pre-label with hysts' MIT YOLOv3 (run in Python inside `tools/training/`) and correct every box, noting the
  pre-labeller in the model card. Write the face rule down first: are
  profiles, back-of-head and faces under 30 px each in or out?
- The app adds `faceMargin` around the box itself, so label the **tight** face.
- Hold out 3 chapters (from both series) as the test set. Then add Manga109-s face boxes for volume if its
  application is approved (B/W manga: a supplement, not the core set).

**Training:**
- `exps/narrator/faces_m.py`, the same base settings;
- **mosaic can stay on here.** A face crop is a normal photo-like image, unlike a 1:5 panel window;
- input 1280 first. Then also export 960 and 640 and measure: the 390 MB → about 100 MB win gets bigger if a
  smaller input holds recall.

**Gate (R3):**
- recall and precision at IoU 0.5 on the test chapters, within 2 points of today's detector or better;
- **then `eval:grouping` must not regress**, because face boxes feed CLIP grouping (plan 08). A shifted box that
  still counts as "correct" can still break identity.

**Integrate (R4):**
- if both models are YOLOX, one worker and one decoder serve both;
- `anime-face-detector.onnx` → `faces.onnx`;
- re-embed after the swap: run castId again on the series you care about, because the new boxes give new CLIP
  vectors.

## 5. Order and who does what

| # | Step | Who | Blocks |
|---|---|---|---|
| 1 | Bubble rule + face rule written down | you | 3, 4 |
| 2 | Counsel: NC-8, YOLOX weights, Terms + model licence, registration | you + lawyer | publishing only |
| 3 | R1a reviewed flag | agent (desktop lane) | 4 |
| 4 | Import 2–3 series, chunk, review 15+ chapters; redraw faces in Label Studio | you (~a week of evenings) | 5 |
| 5 | R1 export scripts (panels + faces) with manifests | agent | 6 |
| 6 | R2 notebook + YOLOX exp files; train S and M on Colab | agent writes, you run | 7 |
| 7 | R3 gate through the app's preprocessing | agent | 8 |
| 8 | R4 decoder swap, stamping, model cards | agent | 9 |
| 9 | Terms page + first-run acceptance + `MODEL-LICENSE.txt` shipped | agent (web + desktop) | release |
| 10 | Publish `panels` + `faces`, LICENSING.md provenance | you publish, agent writes | — |

Steps 2, 3 and 9 can run in parallel with your labelling.
