# Speaker assignment model

This document defines the planned local model that assigns each speech bubble in a **panel** to its visible speaker. It is a design decision, not an implemented model or a training run.

**Current direction (2026-10-16): [speaker-model.md](speaker-model.md).** One facebubble model that learns tails, the speaker (a Magi-style pair head) and the frame, in rounds. Tail labels and the MagiV2 measurement: [tail-detection.md](tail-detection.md).

The stage deliberately covers only detection and bubble-to-character assignment. OCR, dialogue text, chapter-wide character naming, narration, and transcript generation remain existing, separate concerns.

## Key files

| Path | Role |
|---|---|
| `training/facebubble/` | Current RF-DETR-S detector kit; the starting weights and training infrastructure for this work |
| `apps/desktop/main/ml/facebubble.ts` | Runtime preprocessing and one forward pass for the current detector |
| `apps/desktop/main/ml/rfdetrDecode.ts` | Current RF-DETR output decoding contract |
| `apps/desktop/main/features/cast/faceMatch.ts` | Current face and bubble detection consumer |
| `apps/desktop/main/features/cast/faceEmbedding.ts` | CLIP use for cast-reference embeddings; not speaker assignment |
| `apps/desktop/main/ml/workerPool.ts` | Local model registration and worker-pool lifecycle |

## Decision

Build one **relation-aware RF-DETR** model, initialised from the current `facebubble` RF-DETR-S weights. Given a panel image, it will jointly:

1. detect faces and speech bubbles;
2. classify each bubble as spoken dialogue, internal thought, or narration;
3. assign one or more detected characters to each bubble; and
4. report when no visible speaker can be assigned.

It replaces the face-and-bubble detector for this stage once it passes its evaluation gates. It is not a generic ViT, a separate relation transformer, an XGBoost ranker, or a full Magi transcription system.

```text
panel image
  -> RF-DETR visual backbone + object-query decoder
  -> detections: face | bubble | text_free
  -> bubble semantic head: spoken | thought | narration
  -> relation head over contextual bubble and face queries
  -> bubble-to-face links + visible/offscreen/none speaker status
  -> (decode) low confidence on either head -> UNCERTAIN / UNRESOLVED
```

RF-DETR already creates a variable-length, context-aware set of object queries. The relation head reuses those query features; it does not require a second image encoder. A small pairwise MLP scores every eligible bubble-to-character pair, following the useful narrow idea in Magi without importing its OCR, character-bank, clustering, or transcript features.

## Consumer and gate

The model exists to take speaker matching away from the vision LLM. Wrong character assignment was the main pain with the current vision model, and it is the reason the vision call needs the full lettered panel.

With speakers assigned locally, the vision stage changes shape:

```text
bubble -> face link (this model)
face   -> cast name (CLIP, castId)
bubble -> text      (OCR of the bubble crop)
=> "Name: text" lines, passed to the vision model as TEXT
vision image = the cleaned, framed crop (features/cleaning + effectiveTrim): art, expression, motion only
```

The vision model then gets a smaller image with no lettering, no speaker task, and can be a cheaper model.

Two things this depends on that are not part of this model:

- **The dialogue text needs a reader.** A cleaned crop has no words in it, so the vision model can no longer read them. The PP-OCRv3 recognizer already ships for cleaning (`ml/workers/cleaning.worker.ts`), but only as a confidence score; whether it reads manhwa lettering well enough is unmeasured.
- **The name comes from CLIP.** A correct link to a face CLIP names wrongly is still a wrong speaker.

Gate, measured on the held-out benchmark before any training:

1. **Baseline:** named-speaker accuracy of the current vision model on the same bubbles. This is the number to beat.
2. **End to end:** share of bubbles whose final NAME is right (link x CLIP), not link accuracy alone.
3. **Offscreen rate:** share of bubbles with no visible speaker in their panel. The chunk stage keeps gutter bubbles inside a panel, so this is expected to be low; the benchmark confirms it.

## Scope and non-goals

### In scope

- Per-panel speaker assignment from image evidence and visual layout.
- Face detections as speaker candidates.
- Bubble classification: spoken dialogue, internal thought, or narration.
- Multiple bubbles and multiple visible characters in any panel.
- Shared speech: a bubble may link to more than one character.
- Explicit low-confidence outcomes: `UNKNOWN`, `NARRATOR`, and `OFFSCREEN`.
- Whole-panel context, including bubble shapes, tails, poses, and nearby characters.

### Not in scope

- OCR. Reading the bubble text is a separate step (see Consumer and gate).
- Assigning free/styled text to a speaker. The `text_free` class is still detected, unchanged, because cleaning masks it.
- Character naming or cross-panel identity clustering.
- Panel detection; the existing chunk stage supplies panel crops.
- A fixed tail-keypoint representation.
- Replacing the existing CLIP cast-reference encoder.
- Shipping Magi or MagiV2 weights/code.

## Why this model

The current facebubble model is RF-DETR-S at 768px and detects `face`, `bubble`, and `text_free`. The product needs a relation between its detections, not an unrelated second vision model.

Keeping detection and assignment in one model has three benefits:

- the same full-panel features serve localisation and speaker evidence;
- object queries naturally support a variable number of bubbles and characters; and
- desktop deployment maintains one model for this stage rather than a detector plus a separate visual relation encoder.

Version 1 deliberately assigns bubbles only to faces. The full-panel visual features can still use body pose, composition, and tail direction as evidence, but a speaker whose face is not detected has no target node and is reported as `OFFSCREEN` or `UNRESOLVED`.

`character_body` is deferred. It becomes a version-2 class only if a held-out error slice shows that face-not-visible/body-visible panels are a material source of unresolved assignments. Do not add that annotation and relation burden speculatively.

## Inference contract

### Input

At inference the model accepts only an RGB **panel image**. It uses the existing 768px square preprocessing initially; a later size change must be measured and reflected in the app/runtime contract.

The caller does not supply face boxes, bubble boxes, tail points, or a fixed object count.

### Output

```ts
type SpeakerAssignment = {
  faces: Array<{
    id: string
    kind: 'face'
    bbox: { x: number; y: number; width: number; height: number }
    confidence: number
  }>
  bubbles: Array<{
    id: string
    kind: 'bubble'
    bbox: { x: number; y: number; width: number; height: number }
    confidence: number
    utteranceKind: 'SPOKEN_DIALOGUE' | 'INTERNAL_THOUGHT' | 'NARRATION' | 'UNCERTAIN'
    speakerStatus: 'VISIBLE_CHARACTER' | 'OFFSCREEN' | 'UNRESOLVED' | 'NONE'
    speakerStatusConfidence: number
  }>
  links: Array<{
    bubbleId: string
    faceId: string
    probability: number
  }>
}
```

The relation output is a variable-size bubble-by-face score matrix. It uses an independent sigmoid score per candidate edge, rather than a one-face softmax:

- one high-confidence edge means ordinary dialogue;
- multiple high-confidence edges permit shared speech;
- no accepted edge produces an explicit unresolved state.

Candidate pairs are restricted to faces in the panel. A calibrated confidence threshold and a top-score margin decide whether a speaker is emitted; low-confidence guesses are never silently converted into a name.

The two output axes are independent:

| Axis | Values | Meaning |
|---|---|---|
| `utteranceKind` | `SPOKEN_DIALOGUE`, `INTERNAL_THOUGHT`, `NARRATION`, `UNCERTAIN` | What the bubble means |
| `speakerStatus` | `VISIBLE_CHARACTER`, `OFFSCREEN`, `UNRESOLVED`, `NONE` | Whether and how its owner is represented in this panel |

`NARRATION` always has `speakerStatus: NONE`. `OFFSCREEN` means the model regards the bubble as character speech or thought but finds no visible owner.

`UNCERTAIN` and `UNRESOLVED` are **decode outcomes, not trained classes**. The heads train on three bubble kinds and on `VISIBLE_CHARACTER` / `OFFSCREEN` / `NONE`; the decoder emits `UNCERTAIN` or `UNRESOLVED` when the calibrated confidence or the top-score margin is below threshold. A panel the annotator cannot decide is marked `ignore` and left out of the loss, never labelled as a class.

## Training annotation contract

The new supervision is the speaker relation itself. It is intentionally smaller and more direct than relabelling every existing detector example.

For every selected panel, annotate:

1. face and whole-bubble bounding boxes;
2. the bubble's `utteranceKind`;
3. one or more `bubble -> face` links; or
4. `OFFSCREEN` or `NONE` speaker status when no visible speaker link is appropriate; or
5. `ignore` on a bubble the annotator cannot decide, which drops it from the loss.

Labels are drafted by a teacher (MagiV2) and corrected by hand; the held-out benchmark is labelled by hand only, so the teacher's mistakes cannot leak into the gate. MagiV2's licence (checked 2026-10-10) allows "personal, research, non-commercial, and not-for-profit" use and asks anyone else to email the author for a licence; the GitHub README says "academic research purposes only". Drafting labels for a model that ships in a paid product is commercial use of the weights, whatever our architecture is, so **get the author's written permission first**. (Done for MagiV2: the author agreed by email on 2026-10-14; see tail-detection.md step 0.) Magi v1 carries the same terms. Never ship either.

Teachers that need no permission, in order of preference:

1. **Manga109Dialog** (132,692 speaker-to-text pairs; annotations CC BY 4.0, https://github.com/manga109/public-annotations) to pretrain the relation head. The images are separate: companies must apply for **Manga109-s** (87 of the 109 volumes), whose terms per the Manga109 paper let a company use the trained result commercially. Read the current terms on manga109.org when applying. It is black-and-white Japanese page manga, so it pretrains; it does not replace manhwa labels.

   Measured 2026-10-10 on the downloaded copy (`~/datasets/manga109-s`, join script beside it): the 87 Manga109-s books hold **101,724 pairs**. Every speaker is a **body** box and every text is a text region, not a bubble. 83,945 pairs (83%) have that character's face on the page; **69,966 (69%) have the face in the same frame as the text**, which is the set usable as per-panel examples. The pair ids resolve only against `annotations.v2021.12.30/`; the 2026 `annotations/` folder renumbered everything and matches none. Still to do before training on it: text region -> our detected bubble, and frame -> panel crop.

   Detector check, same day (`detector_check.py` beside the dataset; 348 frames, 4 per book, shipped facebubble.onnx at the app's thresholds): **81.8%** of labelled faces have a detected face centred inside them, **80.7%** of labelled texts sit inside a detected bubble (another 8.2% inside a `text_free` box), and **66.7%** of same-frame pairs keep both ends, so roughly 47,000 usable pairs. Match faces by centre, not IoU: our face boxes are about 2.5x the area of Manga109's (IoU>=0.5 finds only 15.8% of the same faces). The frozen detector is good enough on this art to pretrain the heads.
2. **A geometric draft** (nearest face, weighted toward the bubble's tail side) pre-filled in the annotation UI and corrected by hand. Free, and its accuracy on the benchmark is the zero-training baseline anyway.
3. **The vision LLM** (numbered boxes in, `bubble -> face` pairs out), last, because it is paid and this task is its known weak spot.

The training data uses a graph format:

```json
{
  "image": "series/chapter/panel-0042.jpg",
  "nodes": [
    { "id": "bubble-1", "class": "bubble", "bbox": [120, 90, 270, 140] },
    { "id": "character-1", "class": "face", "bbox": [430, 220, 90, 100] }
  ],
  "bubbleKinds": [{ "bubbleId": "bubble-1", "kind": "SPOKEN_DIALOGUE" }],
  "speakerEdges": [{ "bubbleId": "bubble-1", "faceId": "character-1" }]
}
```

The current detector's safe-booru data remains useful as weight initialisation and for detection training, but it does not provide speaker-edge truth. It must not be mistaken for manhwa relation data.

### Tails

Do **not** require fixed `base`, `mid`, and `tip` annotations before starting.

Tails are valuable visual evidence, but a fixed three-keypoint schema is not general enough: bubbles can have no tail, curved tails, several tails, or several text regions sharing one tail. If error analysis later proves tail localisation is the main failure mode, add a variable-number auxiliary task:

- detect a tail bounding region or mask; and
- predict bubble/text-to-tail links.

This auxiliary task must not replace the direct bubble-to-character label.

### Data splits

Split by complete chapter, never random panels. Keep each held-out chapter out of detector fine-tuning, relation training, threshold selection, and error-driven relabelling. Report results separately for new series/art styles where possible.

## Training plan

1. **Create an annotation UI and schema** for nodes, bubble kinds, and speaker edges, including unresolved states and multiple speakers.
2. **Build a clean held-out benchmark** before model training.
3. **Initialise from `facebubble`** and add the bubble-kind and face-relation heads.
4. **Train multi-task losses:** standard RF-DETR detection loss on labelled nodes, classification loss for bubble kind, binary loss for valid speaker edges, and classification loss for speaker status (`VISIBLE_CHARACTER` / `OFFSCREEN` / `NONE`). First attempt: **freeze the detector** and train only the new heads on its query features, so `face` / `bubble` / `text_free` detection and its TS parity stay exactly as shipped. Unfreeze only if the frozen features miss the gate.
5. **Fine-tune on corrected manhwa panels.** Existing detector data may support detection retention but cannot replace relation annotations.
6. **Calibrate output thresholds** on validation chapters only.
7. **Export to ONNX**, update the runtime decoder and model registry, create parity fixtures, and benchmark on supported desktop providers.

Do not train locally or push to Kaggle without the owner's explicit approval. Follow the shared training runbook for dataset copies, preflight runs, output preservation, and model publication.

## The kit: `training/speaker` (first step: heads on the frozen detector, pretrained on Manga109)

Same shape and driver as the other kits ([README.md](README.md)); run from `training/speaker`:

```bash
./kaggle_run.sh build              # Manga109-s -> one JPEG per frame + manifest, plus the shipped facebubble.onnx
./kaggle_run.sh upload             # private dataset <you>/narrator-speaker-data
./kaggle_run.sh push --preflight   # 900 frames, 2 epochs: proves install, GPU inference, training, export
./kaggle_run.sh push --full && ./kaggle_run.sh watch
```

- **Nothing in the detector is retrained.** `src/features.py` adds one output to the shipped ONNX, the 256-d feature
  per object query (`/transformer/decoder/norm/LayerNormalization_output_0`, the tensor the class head reads). Boxes
  and scores stay byte-identical; phase A checks that on every run. The v11 checkpoint is not needed (and is not on
  disk: `out/full11` kept only the ONNX).
- **Phases** (`src/pipeline.py`): A = detector over every frame, Manga109 labels moved onto our detections
  (`src/pairs.py`); B = two heads, one with the features and one on box geometry only, so the run shows whether the
  features earn their place; C = held-out BOOKS against the nearest-face baseline, then export.
- **Outputs** (`out/<run>/out/exports`): `speaker_head.onnx` (about 1.3 MB; inputs are the detector's own feature rows
  and `dets` rows, outputs `link [B,F]` and `none [B]`), `facebubble_feat.onnx` (the detector with the extra output)
  and `report.json`.
- **This first kit trains links and "nobody visible" only.** Manga109 has no spoken / thought / narration labels, so
  the bubble-kind head waits for our own manhwa labels.
- **Local checks before any push:** `../.venv/bin/python -m src.pairs`, then a rehearsal of the rendered notebook
  under `SP_KAGGLE_ROOT` (the facebubble runbook's "Local dry run", with `SP_` in place of `FB_`).
- **Preflight v3 (Kaggle `narrator-speaker` version 3, 2026-10-10) passed:** detector on the T4 at **0.08 s/frame**
  (CPU: 1.05), so the 54,860 frames take about 1.2 h. GPU vs CPU on 20 frames: 69 of 69 objects matched, worst score
  gap 0.012, worst feature cosine 0.9997. Two traps it took v1 and v2 to find:
  - **`onnxruntime-gpu` is pinned to 1.26.0**, the newest CUDA 12 build. From 1.28 the wheels need CUDA 13 while
    Kaggle's torch is cu128; an unpinned install ran the detector on CPU without failing. Phase A now stops at once
    when the detector is not on the GPU.
  - **Never compare the detector's raw outputs row by row.** It picks its 300 queries with a TopK, and float noise
    reorders them: the same model on one CPU with optimisations off vs on differs "by 3.05" that way while finding
    the same objects. `features.agreement` compares detections as sets.
- **Full run: Kaggle `narrator-speaker` version 4, 2026-10-10, 1.6 h** (`out/full4`). 54,860 frames gave 35,900
  samples (57,135 labelled bubbles). On the 11 held-out books, 5,067 bubbles with a visible speaker, 2,808 of them in
  frames with 2+ faces (margin of error there about ±0.7 points):

  | | top-1, all | top-1, 2+ faces | "nobody visible" P / R |
  |---|---|---|---|
  | nearest face (no training) | 0.885 | 0.792 | n/a |
  | head, box geometry only | 0.905 | 0.828 | 0.62 / 0.44 |
  | head, geometry + detector features | 0.909 | 0.836 | 0.60 / 0.47 |

  What it says:
  - A learned head beats nearest-face by about 4 points where the choice is real (validation books: 0.755 vs 0.702).
  - **The frozen detector's features add nothing measurable** over the boxes (+0.8 points, inside the margin of
    error). They encode what and where an object is, not where a tail points. So "heads on frozen features" is not
    the relation-aware model this document wants: visual speaker evidence needs the detector fine-tuned with the
    relation loss, or an explicit tail signal.
  - "Nobody visible" is too weak to use for abstention.
  - Scored only on bubbles whose two ends the detector found (the easier two thirds), and only on manga. Whether any
    of it holds on manhwa is unmeasured: the hand-labelled manhwa benchmark comes next.
- **Fine-tune on our own labels: Kaggle `narrator-speaker` version 5, 2026-10-11** (`out/finetune5`;
  `./kaggle_run.sh build-manhwa`, `upload-manhwa`, `push --finetune`). 575 hand-labelled panels, 903 bubbles, four
  series; the last labelled chapter of each series held out (203 panels), the one before it for validation. On the
  held-out chapters, 220 bubbles with a visible speaker, **119 in panels with 2+ faces (margin of error about ±4.5
  points, so only large gaps mean anything)**:

  | | top-1, all | top-1, 2+ faces |
  |---|---|---|
  | nearest face (no training) | 0.777 | 0.588 |
  | Manga109 heads, as trained | 0.791 | 0.613 |
  | our labels only, from scratch | 0.727 | 0.496 |
  | Manga109 heads fine-tuned on our labels | 0.809 | 0.647 |
  | same, box geometry only | 0.782 | 0.597 |

  - **No variant beats the nearest-face rule by more than the noise.** The best is 7 bubbles ahead out of 119, and
    the same experiment on CPU (the local rehearsal) picked another epoch and scored 0.605. Per series it goes both
    ways (Morgana and Oz 0.79 -> 0.92, Raising Villains 0.58 -> 0.55).
  - Training on our labels alone overfits: 216 usable panels are too few to start from nothing.
  - A series never seen in training (the other three train, all of this one tests): mixed again. The largest sample,
    The Mafia Nanny (182 bubbles), goes 0.511 -> 0.593.
  - "Nobody visible" stays unusable (precision 0.38, recall 0.22).
  - Same cause as on Manga109: the heads see box positions and frozen detector features, not where a tail points.
    More labels of this kind will not move it; a detector trained on the relation is what would.
  - **The labels' lasting value is as a benchmark.** Nearest face is right for 59% of the hard bubbles on manhwa
    (79% on Manga109), so the room is large; resolving a 5-point gain needs well over a thousand hard bubbles, against
    119 now.
- **Licence duties, both built in:** the dataset upload is private (Manga109-s may not be passed on) and `collect`
  deletes the per-frame features from the output; the exported ONNX metadata states that Manga109-s was used.

## Labelling manhwa in the app

Cast ID view -> **All panels** -> **Label speakers**. The tab becomes a labelling pass: large cards, only panels that
have a bubble, and a count of panels done in the chapter.

- Each bubble starts with a dashed guess: the nearest face (`features/labelling/speakers.ts`, no model). The trained head is
  not wired in: on manhwa it was no better than this rule.
- Click a bubble, then the face that says it, or **Off-panel** / **Narration**. **Thought** marks an inner monologue:
  it still belongs to a character, so it keeps its link. **Confirm** saves every bubble on the panel, guesses
  included, and the lines turn solid.
- **Face** and **Bubble** draw a box where the detector found nothing: a missed bubble, or a speaker whose head is
  turned away and was never a "face". A drawn face is linked like any other. Drawn boxes exist only as label geometry
  (never a `panel_bubbles` / `panel_faces` row), so framing, cleaning and castId are untouched, and they double as
  examples of what the detector misses.
- Labels live in `speaker_labels` with their OWN box coordinates, not ids of `panel_bubbles` / `panel_faces`: those
  rows are replaced when the detector is re-run or retrained, which is exactly when the labels are needed. The card
  matches a label back onto today's boxes by overlap (`resolveLabels`); a box with no detection behind it comes back
  as a drawn one. Only a moved crop (`panels.updateBbox`) clears them.
- Not built yet: two speakers on one bubble, hiding the guesses (the held-out benchmark should be labelled without
  them), and the export from `speaker_labels` into `training/speaker`.

## Evaluation

Detection quality and speaker assignment quality must be measured separately.

| Area | Required measures |
|---|---|
| Detection | Per-class precision/recall and AP for `face` and `bubble` |
| Bubble kind | Per-class precision/recall for spoken dialogue, internal thought, and narration; `UNCERTAIN` rate |
| Speaker links | Edge precision/recall/AP; top-1 speaker accuracy on single-speaker bubbles |
| Named speaker | Share of bubbles whose final cast NAME is right (link x CLIP), against the current vision model on the same bubbles |
| Abstention | Precision of accepted links, unresolved rate, and false-assignment rate |
| Shared speech | Set precision/recall for bubbles with multiple visible speakers |
| Generalisation | Entire held-out chapters and unseen series/art styles |
| Product errors | Breakdown for tail-less, crowded, offscreen, narration, occluded, and face-not-visible/body-visible cases |
| Runtime | ONNX model size, cold-start time, p50/p95 panel latency, and memory on CPU, WebGPU, and CUDA where available |

The acceptance criterion is not only a high average score. A model that abstains on ambiguous panels is preferable to one that assigns plausible but incorrect names.

## CLIP and other existing models

Keep CLIP for cast-reference embeddings and character grouping. The current CLIP vision tower turns 224px crops into one 512-dimensional embedding; it is useful for appearance similarity but not precise spatial assignment or thin-tail localisation. It should not be a mandatory runtime dependency of the relation head.

Free and styled text gets no speaker and no kind from this model. `text_free` stays a detection class only because cleaning passes those boxes to its text mask (`features/cleaning/clean.ts`); framing ignores it. Since the vision stage will see a cleaned crop, a sound effect that should affect narration has to reach it as text too, or be judged from the art alone. That is an open question for the vision-stage change, not for this model.

The existing panel detector remains separate because it operates on long chapter strips, while this model operates on an already-cropped panel. There is no justified reason to merge these two different input domains.

## Alternatives considered

| Option | Decision | Reason |
|---|---|---|
| XGBoost on hand-designed tail geometry | Rejected | Requires a rigid tail representation and loses visual context; it is not the desired product architecture |
| Fixed three tail keypoints | Rejected as the primary representation | Cannot express zero or multiple tails and adds costly labels before their value is measured |
| Character-body detection | Deferred to version 2 | Add only if held-out face-not-visible/body-visible errors materially limit coverage |
| Separate ViT/CLIP relation model after detection | Deferred | Duplicates an image encoder when RF-DETR query features can be reused |
| ConvNeXt/FPN relation model | Fallback | Consider only if extending RF-DETR fails measured accuracy or runtime gates |
| Swin transformer relation model | Deferred | Plausible for high-resolution context but adds training and ONNX complexity without evidence it is needed |
| Full Magi/MagiV2 | Research baseline only | It solves a much broader chapter-transcription problem and its released models are not licensed for commercial use |

## Research basis

- Sachdeva and Zisserman, *The Manga Whisperer: Automatically Generating Transcriptions for Comics* (CVPR 2024): whole-page DETR graph generation with text-to-character edge scoring. https://arxiv.org/abs/2401.10224
- Sachdeva, Shin, and Zisserman, *Tails Tell Tales: Chapter-Wide Manga Transcriptions with Character Names* (ACCV 2024): adds variable tail regions and text-to-tail associations; tail-aware speaker association improves over Magi on its manga benchmark. https://arxiv.org/abs/2408.00298

These results are evidence for the architecture, not a transfer guarantee: the benchmark is English-translated, black-and-white, page-based manga, whereas Narrator processes coloured vertical manhwa.
