# Speaker model: one facebubble model that finds tails, picks the speaker and draws the frame

Status: **plan** (2026-10-16), the user's chosen direction: follow MagiV2's design inside our own detector, and
improve it in small rounds. It replaces steps 4 to 8 of [tail-detection.md](tail-detection.md); that doc's steps 0
to 3 (licence, Magi tail labels, review) stay as they are. Background and earlier attempts:
[speaker-assignment.md](speaker-assignment.md).

## The goal

One model, run once per panel in castId, outputs:

| Output | What | Labels from |
|---|---|---|
| `face`, `bubble`, `text_free` | as today (v11) | the existing teachers |
| `tail` | the bubble's tail | MagiV2 as teacher (author's permission, 2026-10-14) |
| `system` | game-system windows ("[Quest accepted]") | the user, boxed in the editor |
| `frame` | the video frame of the panel | the user's hand frames (`panels.trim_bbox`) |
| bubble -> speaker | for each bubble, which face says it, or "nobody visible" | Manga109Dialog, then the user's speaker labels |
| bubble -> tail | which tail belongs to which bubble | MagiV2 as teacher |

The **model** decides the speaker. The rule "follow the tail tip to the nearest face" is built only as a
yardstick the model must beat; it is never a label and never a fallback. No XGBoost.

## How MagiV2 does it (from its released code)

MagiV2 (Sachdeva, Shin, Zisserman, "Tails Tell Tales", 2024) is a Conditional DETR:

- **One detector for everything.** Panels, texts, characters and tails are object queries, decoded together.
- **Speakers are a pair head.** A small MLP scores every (text, character) pair from the two queries' decoder
  features, plus one extra learned decoder token (`t2c`) that has also looked at the whole page. Sigmoid; the best
  character above 0.35 is the speaker, otherwise nobody.
- **Tails are a second pair head:** (text, tail) from the same features. Tails are an OUTPUT, not an input to the
  speaker score: the speaker head learns the tail cue itself, because the features it reads were trained to find
  tails.
- **A text-kind head** says whether a text is dialogue or a sound effect.
- **Training:** Hungarian matching pairs ground-truth boxes with queries (as in detection); the pair heads are
  trained with binary cross-entropy on the matched queries' affinity matrix, jointly with the detection loss.

Our earlier attempt failed for the reason this design avoids: the detector was frozen, so its features had never
been asked to notice tails.

## Our version, on RF-DETR

Checked in `rfdetr==1.11.1`'s source:
- `LWDETR.forward` computes the decoder features `hs` and then `class_embed(hs)`;
- `SetCriterion.loss_labels` (the IA-BCE default) computes its loss per query and per class before summing;
- the matcher returns which query matched which target.

So nothing here needs a new detector, only a training loop of our own around rfdetr's model, criterion and matcher.

### Heads (new, small)

| Head | Input | Output |
|---|---|---|
| speaker | for each (bubble, face) query pair: both 256-d features, both boxes, plus a learned "speaker context" vector pooled from all queries (our stand-in for Magi's `t2c` token) | a link logit |
| nobody | the bubble's feature + the context vector | "no visible speaker" logit |
| bubble -> tail | (bubble, tail) features + boxes | a link logit |
| bubble kind | the bubble's feature | spoken / thought / narration (the `thought` flag is already stored) |

The `frame` and `system` outputs are ordinary detection classes.

### Partial labels

Most images do not carry every label. Only 1,782 panels have a hand frame; system boxes only exist where the user
drew them; speaker links exist only on labelled panels and Manga109. Training would read a missing label as
"nothing here" and learn to never output it.

- **The fix:** every image carries a list of the classes it is labelled for, and the classification loss is masked
  per image and per class. That is the one change inside `loss_labels`.
- **Pair heads:** they are only trained on images that have links.
- **Box loss:** unchanged.

### Training data

| Source | Gives | Notes |
|---|---|---|
| App panels (about 5,400, six series) + 8,000 safebooru | face, bubble, text_free | existing teachers, as v11 |
| Magi on all of the above | tail, bubble -> tail | step 2 of tail-detection.md (built, preflight passed) |
| Manga109-s + Manga109Dialog (87 books, about 47,000 usable pairs) | speaker links (pre-training) | Manga109 speakers are BODY boxes; our face is matched by centre-in-box (`training/speaker/src/pairs.py`). Licence: no redistribution, and a published model must state it used Manga109 |
| The user's speaker labels (904 bubbles now) | speaker links, thought | the held-out chapters are the speaker test |
| Hand frames (1,782 now) | frame | |
| System boxes (none yet) | system | needs the editor tool (below) |

## Rounds

Each round continues from the previous checkpoint and **mixes all old data back in**. Training only on new chapters
makes the model forget. Every checkpoint (`.pth`) is kept with the run output; v11's was lost, which is why round 1
starts again from RF-DETR's own pre-training.

### Round 0: data (now, while the user works through Raising Villains)

- Panel model retrain on Raising Villains ch1-10 (running), so chunking the next 40 chapters needs less fixing.
- Temporary frame model (`training/framing`, running) drafts frames to correct.
- Magi tail labels over every training image (tail-detection.md step 2). Then the user reviews 200 panels (step 3).
- The user labels speakers on 3 held-out Raising Villains chapters.
- **Editor:** a "System text" box tool beside the bubble and face tools, stored like drawn bubbles.

### Round 1: the training loop, detection outputs

- Our loop around rfdetr's model, criterion and matcher, with the per-image class mask.
- **Classes:** face, bubble, text_free, tail, system, frame.
- **First gate, before anything new counts:** with the new classes switched off, the loop must reproduce v11's
  face and bubble scores on the same test chapters. That proves the loop, not the data, before 9 GPU hours are
  spent on the full round.
- About 9 to 10 GPU hours, like v11.

### Round 2: the speaker heads

- Speaker, nobody, bubble -> tail and bubble kind heads, trained jointly with detection from round 1's checkpoint.
- Manga109Dialog first (black-and-white manga, many speakers), then a fine-tune that adds the manhwa labels.
- About 3 to 4 GPU hours. These estimates are scaled from v11 and the speaker kit's runs, not measured.

### Round 3 and on: small rounds

- As the 40 chapters add frames, speaker labels and system boxes: a short fine-tune from the last checkpoint, all
  data mixed in, every gate re-run.
- About 1 to 3 GPU hours each.

## Gates (every round, every output)

| Output | Gate | Measured on |
|---|---|---|
| face, bubble | no worse than v11 (recall 0.968 / 0.985 at its thresholds) | the detector's test chapters |
| tail | recall against Magi's labels; the user's review shows no systematic misses | test chapters |
| frame | beats today's rule (`auto_trim_bbox`) after snapping to the preset ratios | `training/framing/eval_local.py` panels |
| system | precision and recall on held-out boxed panels | once enough boxes exist |
| speaker | on hard bubbles (2+ faces): beats both the tail rule and nearest-face by at least 10 points, and is wrong on no more than 10 % of the bubbles it answers | the held-out chapters' hand labels only (Manga109 never counts) |
| downstream | `eval:facebubble`, `eval:framing`, text removal and cast matching unchanged or better | as today |

One model means one release: a round ships only when every gate passes.

## Export and the app

- **Main ONNX:** the detector as today, plus the classes, plus the 256-d query features as an extra output (adding
  it leaves the boxes and scores byte-identical; measured in the speaker kit).
- **Second, small ONNX: the pair heads.** The app picks detections by threshold, gathers their features and runs
  it, the same split the speaker kit already exports (`training/speaker/src/heads.py`). The pairing stays in
  TypeScript, so the main model needs no dynamic selection.
- **App side:**
  - `ml/rfdetrDecode.ts` and its thresholds; parity fixtures re-made (0.00 px);
  - `panel_bubbles` gets `tail` and `system` kinds;
  - `features/labelling/speakers.ts` reads the model's pick;
  - the editor's dashed guess becomes the model's pick instead of nearest-face.
  - Showing the model's guess while labelling nudges answers toward it. The held-out chapters are labelled with
    guesses hidden.

## Risks

- **The training loop is new code inside rfdetr's internals.** Pin `rfdetr==1.11.1`. Round 1's reproduce-v11
  gate exists for this.
- **Manga109 is black-and-white page manga.** It teaches the idea of a speaker link; only the manhwa fine-tune
  teaches the style. With 904 manhwa labels the speaker gate's noise is about ±5 points; more labelled
  chapters tighten it.
- **Magi's tails are teacher labels.** They miss about a third on colour manhwa. The user's review (step 3) decides
  whether those misses need drawing by hand.
- **One model couples every feature's release.** The per-output gates keep a bad round from shipping.
- **Licences:**
  - MagiV2: weights and code never ship; its labels only, with permission.
  - Manga109: state its use; never redistribute images.
  - The face teacher (AGPL labels) keeps facebubble on hold until a lawyer clears it, and this model inherits that.

## Decisions still open

- Which 3 Raising Villains chapters the user labels speakers on (held out from every round).
- The bubble-kind classes: spoken / thought / narration as today, or more.
