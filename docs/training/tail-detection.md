# Tail detection: build plan

Status: steps 0 to 3 stand. **Steps 4 to 8 are replaced by [speaker-model.md](speaker-model.md)** (2026-10-16): the model itself learns the speaker, Magi-style, instead of a rule or a ranker. Goal: say who speaks each bubble by following its tail, the cue
MagiV2 uses ("Tails Tell Tales", Sachdeva, Shin, Zisserman, 2024). Background and earlier attempts:
[speaker-assignment.md](speaker-assignment.md).

## Why the tail

Measured 2026-10-15 on 80 hand-labelled panels spread over all four labelled series (`training/speaker/teacher.py`
+ `score_teacher.py`, MagiV2 off the shelf on CPU, panels read in greyscale as its model card does):

| Bubbles in panels with 2+ faces | n | nearest face | Magi's speaker pick | face at the tail tip |
|---|---|---|---|---|
| all | 36 | 0.667 | 0.750 | 0.611 (no answer without a tail) |
| Magi found the tail | 26 | 0.654 | 0.769 | **0.846** |

- When a tail is found, following it beats every other rule by about 20 points. The sample is small (about ±15
  points), so this is a direction, not a measurement.
- Magi found a tail for 65 % of all bubbles and 72 % of the hard ones. It was trained on black-and-white
  Japanese pages, never on coloured vertical manhwa; finding the tails is the part training on our panels fixes.
- Magi said "nobody visible" for 8 of 28 off-panel and narration bubbles. That has to come from somewhere else (step 6).

Our earlier speaker heads saw only box positions and frozen detector features and never beat nearest-face by more
than the noise. The tail was the missing input.

## The approach in one line

Teach the facebubble detector a fourth class, `tail`, using MagiV2 as the **teacher** for it, the same way faces
and bubbles were already taught by older detectors. Then follow each tail to a face with a rule in the app, and
check that rule against the hand labels.

- **No custom training loop:** rfdetr's built-in `train()` already does a new class. That was the blocker for
  "train the detector on the speaker task".
- **Nearest-face is the yardstick only:** it never makes a training label, and never fills in when there is no
  tail. A bubble with no tail and no other evidence comes out UNCERTAIN, and the vision model decides.
- **The 904 hand labels stay a pure test set:** the detector trains on tail BOXES from Magi, never on who speaks.
  So every hand-labelled bubble can be used to test it, not only one held-out chapter. That gives roughly ±5
  points on the hard bubbles instead of ±15.

## Steps

### 0. Licence: done

MagiV2's licence covers personal, research and non-commercial use only. Training a model that ships in a paid
product on its output needed the author's permission, and **the author agreed by email (2026-10-14)**. Keep that
email with the licensing records: it is the only record of the permission. Any condition it sets (credit in the
model card, for example) applies to every model trained on Magi labels. MagiV2's weights and code still never ship.
The face teacher keeps facebubble on hold until a lawyer clears it (AGPL labels, plan 15), and a tail-trained model
inherits that hold.

### 1. More series (you, optional, before step 2)

3,033 of the library's 3,976 panels are The Mafia Nanny. Chunking a few chapters of two or three other series
gives the tail class more art styles to learn from. No labelling: the chunk stage alone is enough.

### 2. Magi tail labels (Kaggle, built 2026-10-15)

Magi runs as one more teacher inside the facebubble kit's data phase (phase A), beside the face and bubble
teachers. Phase A re-labels every image anyway, and the library has grown to 4,710 panels in six series since v11.
`./kaggle_run.sh push --full --labels` runs phase A alone, about 4 to 5 GPU hours. Step 4 then continues from
that output (`--resume-from`), so its own run is shorter by the same amount.

- **Code:** `training/facebubble/src/tails.py`.
- **Magi's own environment:** Magi's code fails to load on the transformers 5.x the kit needs, so it runs in a
  separate venv (the system torch, transformers 4.45.2) as a subprocess.
- **What is stored:** Magi's raw evidence per image goes to `data/tails/<stem>.json`: texts, tails with their
  scores, and text-to-tail scores. The keep rule (`finalize_tails`) can then be re-tuned without re-running Magi.
- **The keep rule:**
  - a tail scoring at least 0.34, linked (at least 0.3) to a text inside one of the bubble teacher's kept bubbles;
  - linked tails scoring 0.2 to 0.34 are ambiguous.
- **Every image, safebooru included:** an image without tail labels would teach the class "never here".
- **Output:** `tail_report` in `state.json`, plus 200 app panels drawn in `out/qa_tails/`: bubbles blue, tails
  red, ambiguous tails yellow.
- **Held out:** the last hand-labelled speaker chapter of each series is now a detector test chapter
  (`split.test_chapters`), so step 7 can score the rule on panels the detector never trained on. True Beauty ch8
  is held out too.

### 3. Check the teacher (you, about 20 minutes)

Flip through `out/qa_tails/`: 200 app panels in sheets of 12. You are checking two things: tails that are missed, and boxes that aren't tails at all. If the misses are
bad, step 4 learns them as "no tail"; the decision then is whether to raise the threshold or draw the misses by hand.

### 4. Retrain facebubble with four classes (Kaggle, about 9 GPU hours)

- `classes: [face, bubble, text_free, tail]` in `training/facebubble/config.yaml`; the teacher stage merges
  `tails.json`.
- Force the winner (`{"winner": "rfdetr"}`) to skip the 2 h bake-off. Preflight first, as always.
- New gates:
  - `face` and `bubble` must not fall below v11 on the same test chapters. The detector feeds framing, cleaning
    and cast matching, so a speaker gain is not worth losing those.
  - `tail` gets its own recall gate against Magi's labels on the test chapters.
- The v11 checkpoint is not on disk. Starting from the RF-DETR-S pretrain like v11 did avoids needing it.

### 5. App: decode, store, show (local, about a day)

- Output contract: `labels` becomes `[1, Q, 5]` (four classes + background). That touches `ml/rfdetrDecode.ts`,
  `castConfig.facebubble.thresholds`, and the parity fixture (`parity_fixture.py` + `eval:facebubble-parity`,
  still 0.00 px).
- Store tails as `panel_bubbles` rows with kind `tail`. They follow the same "null = not detected" marker, so
  no new table is needed.
- The speaker editor draws the tail boxes, so you can see what the rule followed.

### 6. The tail rule (local, pure TS + a check script)

In `features/labelling/speakers.ts`, beside `nearestFace`:

1. **Bubble to tail:** the tail that touches or overlaps the bubble's edge. Only one tail per bubble; the closest
   wins.
2. **Tail to tip:** the end of the tail box farthest from the bubble's centre.
3. **Tip to speaker:** the face nearest the tip, if the tip falls within a reach set by the face's size.
   Otherwise:
   - a tip pointing past the panel edge means **off-panel**;
   - no face within reach means **UNCERTAIN**.
4. **No tail:** a rectangle-ish box with no tail is often narration, and a cloud with no tail is often a thought.
   Without a bubble-kind class this stays **UNCERTAIN**, and nearest-face is never used as the answer.

`tools/checks/speakers.check.ts` pins it with hand-made boxes.

### 7. Evaluate (local, no paid calls)

`pnpm eval:speakers <copy of app.db>`: for every hand-labelled bubble, compare the tail rule, nearest-face and
UNCERTAIN against the label. Reported as all / hard (2+ faces) / per series, plus:

- **coverage:** how often the rule answers at all;
- **accuracy when it answers:** the number that matters for what reaches the vision model.

**Gate to wire it into castId:** on hard bubbles, at least 10 points above nearest-face, and wrong answers on no
more than 10 % of the bubbles it answers. Everything it won't answer goes to the vision model as UNCERTAIN.

### 8. Only if step 7 plateaus: a small learned ranker

If the rule's own mistakes are the main gap, rather than missed tails, learn the weighing instead of hand-setting it.
Use a gradient-boosted ranker (XGBoost or LightGBM) over a few numbers per bubble-and-face pair:

- the angle between the tail direction (where the tail meets the bubble, to the tip) and the direction to the face;
- the distance from the tip to the face, in face sizes;
- the distance from the bubble to the face, and whether the bubble is above the face;
- how many faces are in the panel, and the face's size;
- whether a tail was found at all.

It trains on the hand speaker labels in seconds and runs in the app in microseconds. The labels decide how much
each number counts; nearest-face is never a label or a fallback. It is still scored on the held-out chapters.

This is not how MagiV2 does it. Magi scores text-and-character pairs with a learned head on its detector's own
features (tails are a separate output, not an input to that score). That needs thousands of labelled pages; we
have about a thousand labelled bubbles. A facing-direction feature needs its own estimator: add it only if
step 7's errors show speakers being missed because of which way they face.

## Effort and quota

| Step | Who | Cost |
|---|---|---|
| 0, 1, 3 | you | an email; some chunking; about 20 min of review |
| 2 | Kaggle | about 4 to 5 GPU hours (all of phase A; step 4 reuses it) |
| 4 | Kaggle | about 8 GPU hours, plus a preflight (about 20 min) |
| 5 to 7 | me, locally | about 2 days |

The GPU estimates are scaled from the v11 run, not measured.

## Risks

- **Magi misses tails on colour art (35 % of bubbles in the sample):** the student learns those misses as "no
  tail". Step 3 measures it before 9 GPU hours are spent.
- **Adding a class costs face or bubble quality:** the step 4 gates catch that, and v11 stays shipped if it does.
- **Tails that point between two characters:** the rule says UNCERTAIN rather than guess; step 8 is the fix if
  these turn out to be common.
