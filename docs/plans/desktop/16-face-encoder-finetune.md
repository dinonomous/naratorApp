# 16. Fine-tune the cast face encoder

> Written 2026-10-12 from the user's direction, after the literature read and four bench experiments of the same
> day (memory `clip-finetuning-research`; results in `apps/desktop/tools/evals/face-bench/README.md`).
> Revised the same day with the user's data decisions and the first pilot pull. No model is trained yet.

## Why

castId names a face by comparing its CLIP ViT-B/32 vector with the vectors of faces already named. Stock CLIP
was trained to match pictures to captions, so it treats pose, expression, lighting and lettering as part of
"what this image is". On the frozen face bench it names 69.3% of known faces, gives 23.8% of new characters an
existing character's name, and groups same-person faces at F1 54.

Four cheaper fixes were measured on that bench and rejected on 2026-10-12: squaring the crop, embedding
references like page faces, painting out bubbles, and stock ViT-B/16. Input preprocessing and a bigger stock
model are exhausted. Training the encoder for identity is the open lever.

## Objective

One general model, usable on a series it has never seen, where two crops of the same character give close
vectors and crops of different characters give distant ones.

| Must not change the vector | Must change the vector |
|---|---|
| pose, head angle, expression | a different character, including lookalike family members |
| scale and crop margin | a character nobody has enrolled (must stay unnamed) |
| lighting, colour tint, greyscale flashbacks | a faceless background figure (must match nobody) |
| cosmetic changes: lipstick, hairstyle, glasses, outfit | |
| background, speech bubbles and lettering in the crop | |
| art drift over a long series | |
| chibi form of the same character (measured as an option, see Run D) | |

Out of scope: a character drawn as a different person (child flashback, full disguise, transformation).

## User decisions (2026-10-12)

- General model, not per-series.
- Encoder first. The enrolment rules (leaning references, first-come reference slots) wait until it lands.
- Keep the base model: CLIP ViT-B/32, improved by fine-tuning, not replaced.
- Accuracy is the only primary goal. Size and speed may be traded either way.
- **Training data is Danbooru, filtered.** The user treats training an encoder on it as non-expressive use
  (the model outputs vectors and cannot regenerate the images) and has settled the rights question. What
  matters for the pull is a stable, good dataset. Sources and post ids still go in the model card.
- **No Manga109.**
- **Own labelled data: Mafia Nanny only, chapters 20 to 39.** Later chapters are not verified.
- **Test data: Mafia Nanny chapters up to 39, plus a held-out Danbooru set the user looks at.** No other series.
- **The user checks a sample of the pulled characters** before the full pull is used.

## Targets (Mafia test chapters, each model at its own dev-tuned thresholds)

| Measure | Stock CLIP (`pnpm bench:run clip --max-chapter=39`, measured 2026-10-12) | Target |
|---|---|---|
| Known faces named right | 69.6% | ≥ 85% |
| Known faces named wrong | 3.1% | ≤ 2% |
| New characters given someone's name | 25.2% | ≤ 10% |
| Cold start (references only) named right | 51.8% | ≥ 70% |
| Grouping F1 | 56.0 | ≥ 75 |

The targets are proposals, not known limits. A candidate ships only if it beats stock CLIP on both test sets and is no worse
on wrong names.

## Test data (never trained on)

1. **Mafia test chapters: 22, 24, 26, 28, 30, 32, 34, 36, 38.** These are the frozen bench's existing test
   split, cut at chapter 39 (chapter 40 drops out, with its 35 faces). 253 verified faces.
2. **Danbooru held-out set: 100 characters from series that have no character in training.** Scored three ways:
   same-or-different on face pairs, naming against a gallery of 4 references per character (the cold-start
   case), and refusing characters that are not in the gallery. The user checks the contact sheets for these
   characters; a wrong label here would cost more than in training.
3. **V, for choosing checkpoints only:** another 300 held-out Danbooru characters, also split by series.
   The two test sets above are run once per finished candidate, so repeated runs don't quietly fit them.

## Training data

A model that should ignore pose and makeup for ANY character has to see thousands of characters, each in many
drawings. A handful of characters would teach it those characters, not the skill.

### Danbooru

**Who is who comes from the tags.** A post is used only when it carries exactly one character tag and the
`solo` tag, so the one face in it is that character. Nothing is guessed from the image.

| Rule | Value (`training/faceid/config.yaml`) |
|---|---|
| Rating | general only |
| Required | exactly one character tag, and `solo` |
| Dropped (the tag would name someone the face is not, or there is no face) | cosplay, genderswap, crossover, personification, age progression/regression, photo, 3d, real life, faceless, from behind, head out of frame, no humans, character doll, character print, multiple views |
| Kept on purpose | alternate hairstyle, alternate costume, glasses, makeup: these ARE the cosmetic changes |
| Chibi | kept and marked, so Run D can leave them out |
| Per character | 20 to 40 posts, at most 5 from one artist |
| Characters | 4,000 |
| Face | cut by our own facebubble detector with the app's margin (0.2); exactly one face must be found, at least 64 px |

**Where the bytes come from.** The Danbooru site refuses scripted access (bot challenge), so nothing is
scraped from it. Tags come from the `isek-ai/danbooru-tags-2024` table and images are fetched by post id from
the `deepghs/danbooru2024-sfw` mirror on Hugging Face. Both are fixed snapshots, which is what makes the
dataset reproducible: the manifest lists every post id and the sha256 of every crop.

**What the table holds (measured):** 8.6 million posts; 900,599 pass the filter; 5,895 characters have at
least 20 such posts.

### Pilot pull (2026-10-12, `build_dataset.py --pilot`)

8 characters, 2 from each of 4 series, 278 posts chosen.

| Result | Count |
|---|---|
| Faces kept | 246 (88%) |
| Post not in the image mirror | 18 |
| Dropped: no face found | 5 |
| Dropped: more than one face found | 9 |

- Each character came from 22 to 31 different artists.
- Every character had chibi posts (2 to 6 each).
- 274 MB downloaded for 260 images, 15 MB of crops kept.

Contact sheets are in `training/faceid/datasets/pilot/sheets/`, one per character, for the user to check.

**Speed (measured on the first batches):** about 2 posts a second, roughly 20 hours for the whole pull. The
face detector is the limit (2.3 s an image on this CPU, six processes), not the download.

**The full pull is download, crop, delete** (user, 2026-10-12): a background downloader fetches chunks of 400
posts without waiting for the face detector and pauses only while 5 GB of originals wait on disk. A chunk's
originals are removed as soon as its faces are cut. Only the crops are kept and uploaded to Kaggle. Posts are
taken round-robin over the characters, so a pull stopped half way is still balanced, and a re-run continues
where it stopped.

**Sizing, from the pilot:** about 1 MB downloaded per post and 60 KB kept per face. 4,000 characters at up to
40 posts is roughly 170 GB of transfer and 9 GB of crops. 40 per character, down from 60: more characters
teach more than more drawings of one.

**Rejecting bad data:** a `reject.txt` of post ids or character names that the build skips. It is filled from
the user's sheet review and from an automatic pass that flags faces far from their own character's mean.

### Mafia Nanny, chapters 20 to 39

- Identity is the name stored on each face (aliases folded into one name). Unnamed faces and faces in ignored
  groups are not used. Where the bench holds a verified label for a face, it wins.
- Only the chapters that are NOT test chapters: 20, 21, 23, 25, 27, 29, 31, 33, 35, 37, 39.
- **Exported 2026-10-12** (`build_dataset.py --mafia <COPY of app.db>`, into `datasets/mafia/`): 793 faces of
  17 characters, 190 of them bench-verified. Very uneven: davina 310, mr. angelini 192, mikey 113, and seven
  characters with under 10. The batch sampler draws characters, not faces, so davina does not dominate.
- This is under 1% of the training faces. Its job is to show the model real manhwa crops, not to carry the
  identity signal.
- **One caveat:** the same cast is then in training and in the Mafia test chapters, so that test measures
  "more chapters of a series it has seen". The Danbooru held-out set is what measures a series it has never
  seen. Run B trains without the Mafia faces to show how much of the Mafia gain is memory.

## Method

- **Model:** OpenAI CLIP ViT-B/32 vision tower plus its projection. Output stays `image_embeds`, 512 numbers,
  same input. The trained file is a drop-in for `vision_model.onnx`.
- **Loss: two candidates, run side by side** (decided 2026-10-13; the literature does not settle it for
  drawn faces). Batches are 64 characters × 4 images for both, so the loss is the only difference.
  - *Supervised contrastive* (`train.loss: supcon`). It pulls a character's images together and pushes other
    characters away in the same step. Pulling alone ("train until the vectors are equal") collapses: the
    cheapest way to make all of one character's vectors equal is to make every vector equal.
  - *ArcFace* (`train.loss: arcface`): a classifier over the training characters with an angular margin,
    thrown away after training. Margin 0.3, scale 30, classifier learning rate 1e-3. The encoder gets no
    gradient for the first epoch while the fresh classifier settles, then warms up on its own. No sub-centres:
    they would let a character's chibi faces settle into a cluster of their own.
- **Hard negatives:** half of each batch is drawn from one series, so lookalike characters meet each other.
- **Change the weights as little as possible** (the FT-CLIP result): train the last 6 blocks and the
  projection, layer-wise learning-rate decay 0.7, top learning rate 1e-5 to 3e-5 with warmup, EMA 0.999,
  no mixup, no cutmix, no drop path.
- **Export several blends:** the fine-tuned weights averaged with the stock weights at 0.3, 0.5, 0.7 and 1.0
  (WiSE-FT). Each blend is its own candidate file.
- **Preprocessing is the app's**, unchanged: centre crop (measured better than a squared box) to 224.

### Augmentations, each tied to an objective row

| Objective row | Augmentation |
|---|---|
| scale and crop margin | random box jitter and margin 0.0 to 0.4 before the resize |
| lighting, tint, greyscale | brightness and contrast jitter, a random colour tint over the whole crop, greyscale 15% |
| bubbles and lettering | paste synthetic speech bubbles and text over a corner or edge of the crop |
| background | random erasing outside the central face area; plain-background and scene images of one character both in the data |
| pose | horizontal flip |
| low quality | blur, JPEG, downscale to 48–112 px and back |

Background replacement with a character mask is NOT in the first run. It is added only if the bench's
`crowded panel` and `solo panel` slices still trail.

## Runs

| Run | What | Why |
|---|---|---|
| Smoke | 200 characters, 2 epochs | proves the kit end to end on Kaggle before a long run |
| A | Danbooru + Mafia 20–39, last 6 blocks, supervised contrastive | candidate 1 |
| A2 | Run A with the ArcFace loss, in a second notebook (`KERNEL=narrator-faceid-arcface`) | candidate 2. The Mafia bench picks between A and A2; the loser is dropped and B to D run on the winner |
| B | Run A without the Mafia faces | how much of the Mafia result is memory of that cast |
| C | Run A with LoRA rank 8 on all blocks | fewer changed weights; may generalise better |
| D | Run A with chibi posts excluded | chibi faces drop most identity features; forcing them together may cost lookalike separation. The test sets decide |
| E | Run A with identity classification + triplet loss | the CLIP-ReID recipe, only if A and A2 both miss the targets |

Estimated time on a Kaggle T4: 2 to 4 hours for 20 epochs over 115,000 faces (an estimate; the smoke run
measures it). The free quota is about 30 GPU hours a week, shared by every notebook.

## Stages

| Stage | Work | Where | Needs the user |
|---|---|---|---|
| S0 | Harness: (a) **done:** the public CLIP weights, sent through the kit's own export, reproduce the shipped file exactly (cosine 1.000000 on all 1,984 bench crops, same CPU path); (b) **done:** `pnpm bench:embed <folder>` scores any `tools/eval-out/face-bench/models/<folder>/vision_model.onnx`; (c) **done:** `--max-chapter=39` on `bench:run`, stock CLIP re-measured | local, CPU | |
| S1a | **Pilot pull: done.** `training/faceid/{config.yaml,build_dataset.py}` | local | **check the 8 sheets** |
| S1b | **Full pull: done 2026-10-13.** 131,720 faces of 3,979 characters (median 36 each, 7.7 GB) from 148,280 chosen posts; 8,979 posts are not in the mirror. A stock-CLIP pass over every face (`datasets/full/purity_scan.py`, result in `purity.json`) ranks characters by how alike their faces are: role tags (a job class or player avatar drawn as many different people) sit at the very bottom, but so do real characters drawn in many styles, so `reject.txt` is filled **by name, not by score**: 19 role tags and 18 non-human mascots, 895 faces. Split after rejects: train 114,839 faces / 3,489 characters, V 9,106 / 300, test 4,315 / 127 (31 whole series). Not checked: Pokémon (120 characters) may include creatures | local | **done:** the user looked through 20 to 25 of the 127 test sheets (`datasets/full/sheets-test/`): good |
| S2 | Training kit `training/faceid/` (**written 2026-10-12** and rehearsed end to end on this CPU with the pilot faces: train, export, report). Then the Smoke run and Run A | Kaggle | a go before each push |
| S3 | Score every blend of Run A: V, then both test sets, thresholds re-tuned on the Mafia dev chapters | local, CPU | |
| S4 | Runs B to E as the results call for | Kaggle | a go before each push |
| S5 | Ship: stamp + model card, publish as a new `face-embed` version, set the three thresholds, packaged-app smoke. **In dev since 2026-10-14:** arc-1.0 16-bit (`src.export --fp16`, 176 MB) is `resources/models/vision_model.onnx`; `faceMatch.operatingPoint()` gives it MIN_GAP 0.30 / grouping 0.35 (stock keeps 0.40 / 0.40), chosen on the bench plus True Beauty (plan 17). Left: publish it, then add its `face-embed@<version>` to `FINE_TUNED_TAGS` | local; publish by the user | run the `--remote` publish |
| S6 | Shrink, only after S5 | local | |

### S5 details

- A new `face-embed` version changes the embedding tag by itself, so old vectors read as stale. Each existing
  series needs one "Rebuild face vectors" and one "Re-identify chapters".
- `MIN_GAP`, `KNN_MIN_SHARE` and `CAST_GROUP_SIM` are re-tuned for the new model.
- Whether subtracting the gallery mean is still needed is measured, not assumed.

### S6: making it smaller

Possible, and it comes after accuracy. In order of risk:

1. **Half precision** (float16): the file halves (350 MB to about 175 MB). Expected to cost nothing.
2. **8-bit weights**: about a quarter of the size. Usually costs a little.
3. **Distil into a smaller model**: a small network trained to copy the fine-tuned one. The largest saving and
   the most work.

Each is accepted only if the test numbers do not drop.

## Running it (once the pull has finished)

```bash
cd training/faceid
./kaggle_run.sh build            # stage datasets/full + datasets/mafia (hard links)
./kaggle_run.sh upload           # private Kaggle dataset
./kaggle_run.sh push --smoke     # 200 characters, 2 epochs
./kaggle_run.sh watch            # pulls out/<date>/ when it ends
./kaggle_run.sh push --full      # Run A
KERNEL=narrator-faceid-arcface ./kaggle_run.sh push --full --set '{"train": {"loss": "arcface"}}'   # Run A2, beside A
KERNEL=narrator-faceid-arcface ./kaggle_run.sh watch                                                # its own status and pull
./kaggle_run.sh push --full --set '{"data": {"include_mafia": False}}'   # Run B
./kaggle_run.sh push --full --set '{"data": {"include_chibi": False}}'   # Run D
```

Each run leaves `report.json` (val and test numbers for the stock model and every blend) and one
`blend-<x>/vision_model.onnx` per blend. To score a blend in the app's own flow: copy its folder into
`apps/desktop/tools/eval-out/face-bench/models/<name>/`, then `pnpm bench:embed <name>` and
`pnpm bench:run clip <name> --max-chapter=39`.

**A note from the weights check:** the vectors stored in the dev DB differ slightly from the same model on the
CPU (cosine down to 0.984 on a few faces). That is the app's GPU path, not the weights. Bench comparisons
embed every candidate on the CPU, so they are unaffected.

## Risks

- **Fan art is not manhwa.** Danbooru teaches identity across artists; the Mafia faces and the Mafia test
  chapters are there to catch a model that got better on anime and no better on webtoons. With only one own
  series in the test, a second art style is not covered.
- **Fitting the test sets.** Checkpoint choice on V only, one test run per candidate.
- **Forgetting.** Heavy fine-tuning can lose what stock CLIP already does well. The blend sweep and the
  small-change recipe are the guard; the stock model stays as the fallback file.
- **Label noise in the tags.** The single-character and one-face rules, the per-artist cap, the reject list
  and the user's sheet review keep it bounded.

## What this plan does not cover

- The enrolment rules (leaning references, reference slot allocation), re-measured after S5.
- castResolve, the text model that names groups. In `raising-villains-the-right-way` chapter 2 many wrong
  names carry the `model` source: impure groups being named whole. Better grouping (this plan) removes the
  cause; the resolver itself is unchanged.
