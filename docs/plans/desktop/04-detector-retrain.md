# Plan 04: Retrain the panel and face detectors off Ultralytics

Fixes audit O-1 (Critical, legal). Both object detectors were produced with Ultralytics, and their ONNX
metadata says `license: AGPL-3.0`:
- `best.onnx`, the panel chunker: YOLO11m, fine-tuned by us;
- `anime-face-detector.onnx`, the cast face detector: `yolov8x6_animeface`, third-party.

The user has no Ultralytics Enterprise licence (decision, 2026-09-30), so both get replaced by models trained
with a permissively licensed framework, starting from permissively licensed weights.

**Until this plan is done, neither file may be distributed.** That includes publishing them to the production
R2 bucket, since the API serving them is a distribution. Publish only `vision_model` (CLIP, MIT), `kokoro`
(Apache-2.0) and `voices`. Keeping the files locally for development is fine.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/ml/workers/yolo.worker.ts` | One worker for both detectors: letterbox → `session.run` → `decodeYoloOutput` → `standardNms` |
| `apps/desktop/main/shared/media/panelGeometry.ts` | `computeLetterbox`, `decodeYoloOutput` (`[1, 4+nc, N]` cx,cy,w,h layout), `standardNms` |
| `apps/desktop/main/shared/media/rawImage.ts` | `letterboxTensor`: the app's preprocessing (resize, pad, RGB 0-1, CHW) |
| `apps/desktop/main/features/chunking/chunk.ts` | Sliding 4000 px windows, 2000 px stride; `pickPanels` across windows |
| `apps/desktop/main/features/cast/faceMatch.ts` | Face pass through `getFaceDetectorPool` |
| `apps/desktop/main/core/config.ts` | `chunkerConfig`; `faceImgsz` 1280, `faceConf` 0.5, `faceIou` 0.5, `faceMargin`, `minFacePx` |
| `apps/desktop/main/ml/workerPool.ts` | `MODEL_FILES`, the pools, the `ModelSource` resolver |
| `apps/desktop/tools/training/` | `export_panels.py`, `colab_train_panels.ipynb`, `README.md`, the Python 3.10.14 venv |
| `apps/desktop/tools/eval-out/chunk/score_all.py`, `*/detect.cjs` | The panel golden-set scorer: extra, missed and edge error |
| `apps/desktop/tools/evals/` | `eval:grouping`, `eval:identify` (cast grouping and identity evals) |
| `apps/api/scripts/publish-model.ts`, `docs/INFRA.md` "Publishing models" | How a model version reaches production |
| `docs/LICENSING.md` §5.1 | The model inventory, which gets a provenance column |

Background from earlier sessions: the user's own retrain recommendations are kept in the project memory
(`panel-model-training-plan`, `chunk-merge-audit`). They cover:
- labelling panels whole;
- training on reviewed chapters only;
- holding out a test set;
- keeping negative windows.

They apply unchanged here. Only the framework changes.

## Stages

| Stage | Who | Scope | Done means |
|---|---|---|---|
| R0 | orchestrator + user (+ counsel) | Pick the framework and the pretrained weights; check the licence of code, weights **and** data | a "Decision" section in this file names the framework, checkpoint and dataset, each with its licence and a link; the user signs off |
| R1a | agent (desktop lane) | A per-chapter "panels reviewed" flag: schema column + `db:generate` + a toggle in the chapter editor + a `chapters.setReviewed` mutation | `db.check.ts` covers the column; the toggle persists across restart; typecheck, check, lint green |
| R1 | agent (Python, `tools/training` only) | Dataset export in the format R0's framework needs: panels, faces, held-out test split | the export script runs on the user's `app.db` (a **copy**) and prints counts per split; the held-out chapters are never in train or val |
| R2 | user (Colab GPU) + agent (notebook) | Training notebook and ONNX export with a fixed input | an ONNX file per detector plus a short model card (training data, epochs, metrics) |
| R3 | agent | Evaluate through the **app's own preprocessing and decoder** on the held-out set | the new models match or beat the current ones on the held-out set (thresholds below); results are written into this file |
| R4 | agent (desktop lane) | Desktop decoder for the new output layout; retune the thresholds; replace the old decoder | `panelGeometry.check.ts` (or the existing `pickPanels.check.ts`) passes on a recorded output fixture; smoke green; one local chunk and one castId run on a held-out chapter match the R3 numbers |
| R5 | user publishes, agent writes docs | Publish the new versions; provenance in LICENSING.md; notices | `/v1/models` (read-only check) lists only permissive models; LICENSING.md §5.1 carries framework, weights, data and licence per model |

R1a is small and joins the desktop lane early, since the user needs time to review chapters before R1 can export
anything. R1 and R2 touch only `tools/training/` and Colab, so they may run alongside any desktop stage. R4 joins
the desktop lane.

### R0: framework, weights and data (decide before any code)

Every part must be permissive, or the problem just moves:

| Part | Must be | Notes |
|---|---|---|
| Training code | Apache-2.0 / MIT / BSD | Not Ultralytics (AGPL). A code licence doesn't reach the weights, but Ultralytics claims its AGPL covers models trained with it. That claim is why O-1 exists |
| Pretrained checkpoint | Released under a permissive licence by its authors | Prefer **COCO-only** pretraining. Objects365-pretrained variants (common for RT-DETR and D-FINE) need that dataset's terms checked first |
| Fine-tuning data | Ours to use for training | Our panels and faces are cut from third-party manhwa. That is a copyright question about training data, not a code licence. **Take it to counsel** (audit NC-8) |

Candidates to evaluate. Resolve each licence at the source (the LICENSE file and the weights' release page);
don't trust this table:

- **Panels (single class, tall 800×4000 windows letterboxed to 512²):**
  - YOLOX-S/M (Megvii, Apache-2.0, COCO weights);
  - RTMDet-S/M (OpenMMLab, Apache-2.0);
  - RT-DETR / RT-DETRv2 (lyuwenyu, Apache-2.0);
  - D-FINE (Apache-2.0).
  - YOLOX and RTMDet keep an NMS output close to today's pipeline. RT-DETR and D-FINE are NMS-free, with fixed
    query outputs.
- **Faces:** the same frameworks, one class. The dataset is the harder part:
  - **(a)** faces the user has reviewed and tagged in the cast editor, exported from `app.db`;
  - **(b)** a public anime-face dataset with a permissive licence (CC-BY-4.0 is fine with attribution);
  - **(c)** today's AGPL detector's boxes as pre-labels, then human-corrected. Model output is generally not
    covered by the model's licence, but confirm with counsel before relying on it.
  - (a) + (c) is the likely route. R0 records which one was chosen.
- **Measure the model size too.** Today's face model is 390 MB (YOLOv8x6) and the panel model 80 MB. A smaller
  model that holds recall cuts the first-run download (O-17).

Output: a "Decision" section at the end of this file, and a line in LICENSING.md §5.1 marking the old models
"not distributable, dev only".

### R1: dataset export (`tools/training/` only)

- **Panels:** extend `export_panels.py` per the memory plan:
  - reviewed chapters only, read from the R1a flag;
  - a panel is labelled only when its window holds it whole;
  - panel-free windows are kept as negatives;
  - the user's editorial trims are excluded;
  - 2-3 golden chapters are held out **entirely** as the test set.
- **Output format:** whatever R0's framework wants (usually COCO JSON). Keep the YOLO txt output too, so the
  current model can still be scored on the same split.
- **Faces:**
  - `export_faces.py` reads the cast face boxes from `app.db` (resolve the table and columns from
    `main/shared/db/schema.ts`);
  - one image per panel crop;
  - a held-out chapter set that is disjoint from the panel test set is fine, but it must never be trained on.
- **Rules:**
  - read a **copy** of `app.db` (`cp` it to the scratch dir first). The live DB belongs to the running app;
  - no network;
  - print the counts per split.
- **Not in scope:** training, labelling UI, and the "bubble" class (later work, per the memory plan).

### R2: training and ONNX export

- The agent writes `tools/training/colab_train_<framework>.ipynb` and the matching README section. The user
  runs it on a Colab GPU (this machine has no GPU).
- **Export contract:**
  - **fixed input**: `[1,3,512,512]` for panels, `[1,3,1280,1280]` for faces, unless R3 shows a smaller face
    input holds recall;
  - opset supported by the installed `onnxruntime-node` (check the version in `apps/desktop/package.json`);
  - decoded boxes in input-pixel space where the framework can export them (YOLOX `decode_in_inference`,
    RT-DETR's postprocessor), so the app decoder stays trivial;
  - **write down the preprocessing the model was trained with**: RGB or BGR, the 0-1 or 0-255 range, mean and
    std, letterbox or stretch, pad value. It becomes the app's contract.
- **Model card** (markdown next to the notebook): framework and commit, checkpoint and licence, dataset and
  splits, epochs and hyper-parameters, validation metrics.

### R3: evaluate through the app, not the framework

- **The trap:** a framework's own eval uses its own preprocessing. If the app's `letterboxTensor` differs (BGR
  vs RGB, 0-255 vs 0-1, pad colour), accuracy collapses in the app while the notebook looks fine. So evaluation
  runs the ONNX through the **app's** preprocessing and a candidate decoder, in Node (`detect.cjs`-style), and
  `score_all.py` scores the result.
- **Panel gate:** on the held-out chapters, extra, missed and edge error must each be **≤** the current
  `best.onnx` on the same split, and the same scorer runs both.
- **Face gate:**
  - recall and precision at IoU 0.5 on the held-out faces, within 2 points of today's detector or better;
  - then `pnpm -C apps/desktop eval:grouping` on a held-out chapter must not regress. Face boxes feed CLIP
    grouping, so a box that is shifted but still "correct" can still break identity.
- **If a gate fails:** report the numbers and stop. The user decides between another training run and another
  framework.
- Write the numbers into this file ("Results").

### R4: desktop integration (desktop lane)

- **Decoder:** add the new model's decoder to `panelGeometry.ts` (pure, with a check against a recorded ONNX
  output fixture). Match preprocessing in `rawImage.ts` to the R2 contract.
- **Replace, don't branch.** No AGPL model was ever distributed, so no installed app needs the old decoder.
  - delete `decodeYoloOutput` when the new decoder lands, along with any YOLO-only NMS path that goes unused;
  - replace the dev files in `resources/models/` with the new ones;
  - Git LFS: update `.gitattributes` if the file names change.
- **Worker:** keep one worker for both detectors if the output layouts match; otherwise pass the decoder kind
  in `workerData`, next to `label`.
- **Thresholds:** retune `chunkerConfig` and the `face*` config values from the R3 sweep. Record the chosen values
  with the measurement in a one-line comment, the way `faceImgsz` already does.
- **Model names and versions:** check how `MODEL_FILES` and the manifest name models (`features/models`,
  `apps/api` `model_versions`). A new version of the same name is enough, since the app that ships with the new
  decoder is the first release. Set `min_app_version` to that release's version.
- **Verify:**
  - smoke green;
  - one local chunk and one castId run on a held-out chapter match the R3 numbers (both local models, no paid
    call);
  - `pnpm check`: `pickPanels.check.ts` and the cast checks still pass.

### R5: publish and record

- The **user** runs `publish-model.ts` for the two new versions (commands in `docs/INFRA.md` "Publishing
  models"), and confirms with the read-only D1 query that no row points at an Ultralytics model.
- LICENSING.md §5.1 gets a provenance column for every model: framework and licence, checkpoint and licence,
  training data, and the date.
- Plan 02 R3's notices file gets a models section: attribution for CC-BY data, if any.
- Audit O-1 is marked resolved, with the commit.

## Open questions for the user

1. Counsel on training data (NC-8), before R2 at the latest.
2. Which face data route (a, b or c above).
3. How many chapters can be reviewed for the panel golden set. The memory plan targets 10-15 from 3 or more
   series; 4 exist today (Mafia Nanny ch37-40).

## Decision (R0 fills this in)

**DRAFT, awaiting the user's sign-off.** Researched 2026-09-30. Every licence claim links to a primary source
(list at the end). "Unclear" means the source does not settle it. Nothing here is legal advice.

### 1. Candidate frameworks

Speeds are the projects' own numbers on different GPUs and are **not comparable across rows**. Size is params
(fp32 file is about 4 bytes/param; fp16 half). Today: panels 80 MB, faces 390 MB.

| Framework | Code licence | Checkpoint to start from | Pretraining data | ONNX export | App decoder needs | S / M scale | Fine-tune ergonomics | Fit: panels 512² / faces 1280 |
|---|---|---|---|---|---|---|---|---|
| **YOLOX** (Megvii) | Apache-2.0 [S1] | `yolox_s.pth` / `yolox_m.pth` from GitHub release 0.1.1rc0 [S2]. Weights licence: **unclear** (no separate statement; README and LICENSE only cover code) | COCO per README [S2]. Whether a backbone is ImageNet-pretrained: **unclear** from README (my recollection is from scratch; check the exp file at R2) | `tools/export_onnx.py`, opset 11 default, fixed input from `test_size`, flag `--decode_in_inference` [S3] | `[1,N,5+nc]`: cx,cy,w,h in input px, obj, cls; **needs NMS** (app already has `standardNms`). N = 5376 at 512, 32000 at 1280 | S 9.0M / 40.5 AP; M 25.3M / 46.9 AP [S2] | exp-file Python classes, COCO JSON; dated repo (last release 2022), so pin torch and numpy on Colab | Panels: fine (stride-8 head, boxes are big). Faces: stride 8 at 1280 handles small faces; conv FPN, no query cap |
| **RTMDet** (OpenMMLab) | Apache-2.0 [S4] | mmdet model zoo checkpoints [S5]. Weights licence: **unclear** (README silent) | COCO detector on an **ImageNet**-pretrained CSPNeXt backbone [S5] | Only via MMDeploy, a heavy extra toolchain; README says speeds are measured "without NMS" [S5] | NMS output when exported with post-processing (per-config) | S 8.9M / 44.6 AP; M 24.7M / 49.4 AP [S5] | Config system plus mmcv/mmengine version pinning on Colab: highest friction | Good accuracy, worst export path. Not recommended |
| **RT-DETR / RT-DETRv2** (lyuwenyu) | Apache-2.0 [S6] | COCO-only v2 S/M/L/X, plus separate Objects365 variants [S7] | COCO (v2 table is "COCO-only"); the R18/R50/R101 "+Objects365" ones are excluded [S7] | `tools/export_onnx.py --check`; postprocessor can be baked in [S7] | Fixed-query outputs, NMS-free | v2-S 20M / 48.1 AP; v2-M 36M / 51.9 AP [S7] | README has no custom-dataset guidance [S7]; ResNet backbone is ImageNet-pretrained (unverified detail) | Larger than D-FINE at equal AP. Viable, no reason to prefer over D-FINE |
| **D-FINE** (Peterande) | Apache-2.0 [S8] | `dfine_{n,s,m}_coco.pth` [S9]. **Not** `*_obj365` / `*_obj2coco`. Weights licence: maintainers say Objects365-derived ones "should not be assumed to be commercially cleared" [S9]; two issues asking for clarity closed **with no maintainer reply** [S10] | COCO for the `_coco` files; HGNetv2 backbone (ImageNet, see risks) | `tools/deployment/export_onnx.py`: opset 16, inputs `images` + `orig_target_sizes`, outputs `labels, boxes, scores`; postprocessor inside the graph [S11] | NMS-free: boxes `xyxy` absolute px (scaled by `orig_target_sizes`), 300 top-k, sigmoid scores [S12] | N 4M / 42.8 AP; S 10M / 48.5 AP; M 19M / 52.3 AP [S9] | COCO-format fine-tuning documented [S9]; YAML configs; train pipeline has no Mosaic, uses zoom-out/IoU-crop [S13] | Panels: good box quality (FDR regression). Faces at 1280: transformer decoder is fine but encoder tokens grow; must be measured in ORT-CPU |
| **DEIM** (D-FINE/RT-DETRv2 recipe) | Apache-2.0 [S14] | DEIM-D-FINE N/S/M COCO checkpoints [S14] | COCO; the 59.5 AP X model is Objects365-pretrained [S14] | Same tooling as D-FINE | Same as D-FINE | N 4M / 43.0; S 49.0; M 52.7 AP [S14] | Same as D-FINE, needs Python 3.11.9 per README; Google-Drive checkpoint hosting [S14] | Marginal gain over D-FINE for a single class; adds a dependency |
| **RF-DETR** (Roboflow) | Apache-2.0 for N..L; XL/2XL are "PML 1.0" (proprietary) [S15] | Nano-Large only | DINOv2 backbone "carries its own licensing requirements" [S15] (not resolved here) | Not researched in depth | NMS-free | n/a | Very easy training API | Licence chain has an extra unresolved link (DINOv2). Parked |
| **YOLO-NAS** (Deci) | n/a | n/a | n/a | n/a | n/a | n/a | n/a | **Excluded**: "you may not use the Software for any commercial use" [S16] |

Also excluded on sight: Ultralytics YOLOv5/8/11/12 (AGPL, the problem), YOLOv10 (Ultralytics-based). Not checked
here: YOLOv6/7/9 (I recall GPL-3.0; not verified, so not relied on).

### 2. Face data

| Option | Licence / terms | Verdict |
|---|---|---|
| Data behind `yolov8x6_animeface`: "10 000 images manually annotated from safebooru", 70/20/10 [S17] | Dataset **not published** in the repo or model card [S17]; model is AGPL-3.0 | Unusable as data. Safebooru images are third-party art |
| `deepghs/anime_face_detection` (HF) [S18] | Card says MIT. Images: auto-annotated with `hysts/anime-face-detector`, plus a Roboflow set; image origin not stated | **Unclear**: MIT can only cover the labels, and the image copyright and the Roboflow set's terms are not shown |
| Manga109-s, 87 volumes, boxes for frames, faces, bodies, text [S19][S20] | Commercial use of ML results is explicitly allowed; redistribution of the dataset forbidden; author credit "courtesy of ..." required; application form needed [S19][S20] | **Best-documented permissive source**, and it has **panel frames as well as faces**. Domain gap: Japanese B/W manga, not colour manhwa or anime. Good as a supplement or pretraining set, not a replacement |
| Manga109 (non-s) [S21] | Academic, non-commercial only | Excluded |
| iCartoonFace detection (60k images, 109k faces) [S22] | Repo is MIT; that is the code. Dataset terms **unclear**, and the challenge text says its training data "and the models trained with these data" are non-commercial [S22] | Treat as non-commercial until proven otherwise |
| Danbooru2021 [S23] | No licence; the maintainer's own page says it contains copyright-infringing material at scale [S23] | Excluded |

**Routes from the plan**

- **(a) Reviewed faces from `app.db`.** Cleanest ownership story: our own labels on pages we hold. Volume is the
  unknown (4 chapters exist). Also tied to the same third-party-page copyright question (NC-8) as the panels. Not
  measured here (no DB access in R0).
- **(b) Public permissive set.** Only Manga109-s qualifies with confidence, and its domain differs. Use it to add
  volume, not as the only source.
- **(c) AGPL model's boxes as pre-labels.** The GPL FAQ says: "when a program translates its input into some other
  form, the copyright status of the output inherits that of the input", and you only have a say over output if
  "substantial parts of the output are copied (more or less) from text in your program" [S24]. AGPL-3.0 §2: output
  "is covered by this License only if the output, given its content, constitutes a covered work" [S25]. Reading
  these plainly, bare boxes from a detector are not a covered work. **That is my reading of two texts, not a
  legal conclusion.** Ultralytics' own claim that its AGPL reaches trained models is the reason O-1 exists, and no
  court has ruled on it as far as I found. **This needs counsel before use.** Cheaper mitigation: human-correct
  every box, so the labels are ours, and note the pre-label source in the model card.

### 3. RECOMMENDATION (the user decides)

| Item | Pick | Why |
|---|---|---|
| Panels | **YOLOX-M**, `yolox_m.pth`, input 512² | Cleanest provenance found: Apache-2.0 code, COCO-only weights, no Objects365, no ONNX-only toolchain. Keeps an NMS-style output close to today's `decodeYoloOutput` + `standardNms`, so R4 is small. ~25M params (about 100 MB fp32, 50 MB fp16) versus 80 MB today. YOLOX-S (9M) is worth trying first for size |
| Faces | **YOLOX-M at 1280** (start from the same `yolox_m.pth`; try S) | One framework, one decoder, one worker. Stride-8 head suits small faces. Cuts 390 MB to roughly 100 MB fp32 |
| Fallback (if R3 gates fail on box edges) | **D-FINE-S / M, `dfine_*_coco.pth` only** | Better COCO AP per parameter and an NMS-free graph, but its weights-licence position is unconfirmed by maintainers [S10] |
| Face data | **(a) reviewed faces, topped up with Manga109-s (b)**; hold (c) until counsel answers | (a) and (b) have the best-documented terms. (c) is the fastest labeller but the only route with an open legal question. The plan's own "(a)+(c)" is fine if counsel clears (c) |

**Risks**

- **ImageNet backbones.** ImageNet access is "for non-commercial research and educational purposes" [S26]. D-FINE, RT-DETR and RTMDet start from ImageNet-pretrained backbones, so their chain touches it. YOLOX may not (unverified; confirm in its exp files). Industry practice treats this as accepted, but nothing I found is a licence grant. **Counsel item.**
- **YOLOX weights carry no separate licence statement.** Code is Apache-2.0; the release page lists 24 assets and states no terms [S2]. Ask counsel whether Apache-2.0 on the repo is enough, or email Megvii.
- **YOLOX is dated.** Pin torch and numpy on Colab; ONNX opset 11 default works with `onnxruntime-node ^1.27.0` (`apps/desktop/package.json`) but re-check the export runs.
- **R3 gates are the arbiter**, not this table. The AP figures are COCO, not tall-page panels or 1280 faces.

**Counsel checklist**

1. Training on third-party manhwa pages (audit NC-8), panels and faces alike.
2. Whether a model trained on those pages, and shipped, is a derivative work.
3. Route (c): AGPL-model output as training labels.
4. ImageNet-pretrained backbones under a non-commercial ImageNet grant (matters only if the fallback is used).
5. Weights licensing for YOLOX (or D-FINE `_coco`) given only a code licence.
6. Manga109-s: the attribution and no-redistribution conditions if used.

### 4. ONNX preprocessing contract

The app today (`rawImage.ts`): RGB, `/255`, mean 0 / std 1 for these detectors, **centered** letterbox, pad `114,114,114`, CHW.

**Trick that removes most of the trap:** R1 exports every training image **already letterboxed to the final square
(512 or 1280) with the app's exact `computeLetterbox` and pad 114**. The framework's resize is then an identity, and
the app's own letterbox is the only geometry the model ever sees. Only channel order and range remain.

| | YOLOX (recommended) | D-FINE (fallback) |
|---|---|---|
| Channel order | **BGR** (cv2) [S27] | RGB |
| Range | **0-255 float**, no mean/std (default `legacy=False`); `legacy=True` would be RGB, /255, ImageNet mean/std [S27] | **0-1** (`ConvertPILImage scale: True`), **no Normalize** [S13] |
| Geometry in framework | letterbox, ratio-preserving, **top-left** aligned, pad **114** [S27] | plain `Resize` to 640² (a stretch, no letterbox) [S13] |
| Input | `images` `[1,3,S,S]`, fixed | `images` `[1,3,S,S]` + `orig_target_sizes` `[1,2]` (pass `[S,S]`) [S11] |
| Output | `output` `[1,N,5+nc]`, cx,cy,w,h in input px; score = obj * cls [S3] | `labels [1,300]`, `boxes [1,300,4]` xyxy px, `scores [1,300]` [S12] |
| App change (R4) | swap R/B, skip `/255`; new decode; keep `standardNms` | skip NMS; just threshold |

Open items for R3 to settle on a recorded fixture, since I could not settle them from the sources:
- whether YOLOX's exported head already applies sigmoid to obj and cls (the head code I read did not show it in the concat lines);
- YOLOX was trained top-left padded, the app pads centered. Pre-letterboxed training images make this moot, but confirm on a held-out page.
- The D-FINE eval size is set in its YAML; a 512 export needs `eval_spatial_size` changed.

### Sources

- [S1] YOLOX LICENSE: https://github.com/Megvii-BaseDetection/YOLOX/blob/main/LICENSE
- [S2] YOLOX README and release 0.1.1rc0: https://github.com/Megvii-BaseDetection/YOLOX , https://github.com/Megvii-BaseDetection/YOLOX/releases/tag/0.1.1rc0
- [S3] YOLOX export and head: https://github.com/Megvii-BaseDetection/YOLOX/blob/main/tools/export_onnx.py , https://github.com/Megvii-BaseDetection/YOLOX/blob/main/yolox/models/yolo_head.py
- [S4] mmdetection LICENSE: https://github.com/open-mmlab/mmdetection/blob/main/LICENSE
- [S5] RTMDet README: https://github.com/open-mmlab/mmdetection/tree/main/configs/rtmdet
- [S6] RT-DETR LICENSE: https://github.com/lyuwenyu/RT-DETR/blob/main/LICENSE
- [S7] RT-DETR and RT-DETRv2 READMEs: https://github.com/lyuwenyu/RT-DETR , https://github.com/lyuwenyu/RT-DETR/blob/main/rtdetrv2_pytorch/README.md
- [S8] D-FINE LICENSE: https://github.com/Peterande/D-FINE/blob/master/LICENSE
- [S9] D-FINE README (model zoo, Objects365 caveat): https://github.com/Peterande/D-FINE
- [S10] D-FINE issues #162 and #357: https://github.com/Peterande/D-FINE/issues/357
- [S11] D-FINE ONNX export: https://github.com/Peterande/D-FINE/blob/master/tools/deployment/export_onnx.py
- [S12] D-FINE postprocessor: https://github.com/Peterande/D-FINE/blob/master/src/zoo/dfine/postprocessor.py
- [S13] D-FINE dataloader config: https://github.com/Peterande/D-FINE/blob/master/configs/dfine/include/dataloader.yml
- [S14] DEIM: https://github.com/Intellindust-AI-Lab/DEIM
- [S15] RF-DETR: https://github.com/roboflow/rf-detr
- [S16] YOLO-NAS licence: https://github.com/Deci-AI/super-gradients/blob/master/LICENSE.YOLONAS.md
- [S17] yolov8_animeface: https://huggingface.co/Fuyucchi/yolov8_animeface , https://github.com/Fuyucch1/yolov8_animeface
- [S18] deepghs anime_face_detection: https://huggingface.co/datasets/deepghs/anime_face_detection
- [S19] Manga109-s (HF): https://huggingface.co/datasets/hal-utokyo/Manga109-s
- [S20] Manga109 project site: https://manga109.github.io/manga109-project-website/en/index.html
- [S21] Manga109 academic terms (paper): https://arxiv.org/abs/2005.04425
- [S22] iCartoonFace: https://github.com/luxiangju-PersonAI/iCartoonFace
- [S23] Danbooru2021: https://gwern.net/danbooru2021
- [S24] GNU GPL FAQ, "GPLOutput": https://www.gnu.org/licenses/gpl-faq.en.html
- [S25] AGPL-3.0 text, section 2: https://www.gnu.org/licenses/agpl-3.0.txt
- [S26] ImageNet terms: https://image-net.org/download
- [S27] YOLOX preprocessing: https://github.com/Megvii-BaseDetection/YOLOX/blob/main/yolox/data/data_augment.py
- Objects365 terms ("available for the academic purpose only"; images under Flickr terms; no distribution of images): https://www.objects365.org/download.html (why `*_obj365` checkpoints are excluded)

## Results (R3 fills this in)

_Empty until R3 runs._
