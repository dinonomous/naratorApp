# Face bench

A frozen, human-verified set of faces for comparing face encoders **the way the app uses them**.
Built 2026-10-01 for the CLIP-vs-alternatives bake-off (docs/plans/desktop/08-face-recognition.md).

```bash
pnpm bench:build                 # snapshot the DB -> crops, CLIP vectors, review page (tools/eval-out/face-bench/)
pnpm bench:check-crops           # prove the crops are the pixels castId encoded (re-embeds with the shipped CLIP)
#   open tools/eval-out/face-bench/review.html, fix/fill labels, Export
pnpm bench:freeze <review.json>  # -> tools/evals/face-bench/bench.json (commit it)
pnpm bench:run [encoder ...]     # score every tools/eval-out/face-bench/vectors/<encoder>.json
pnpm bench:run --draft           # same on the unverified pre-filled labels (harness check only)
pnpm bench:run clip --max-chapter=39   # score only faces up to that chapter (plan 16's test set)
```

## What is in it

650 candidate faces in 358 panels: every Morgana face (another art style, hand-labelled in
September) plus Mafia panels picked greedily against coverage quotas — every cast member (leads
capped), 150 faces castId could **not** name, every face in an ignored group, solo and crowded
panels, small, truncated at the panel edge, dark, desaturated, early and late chapters, and at least
12 faces from every chapter. Whole panels, so multi-face panels arrive with all their faces.

**Selection never looks at an encoder's scores.** Picking by CLIP confidence or CLIP diversity
would quietly build a set CLIP is good at. The faces castId could not name are the counterweight:
they are exactly where CLIP fails, and they only get labels through the review.

The review adds `hard angle` and `occluded` tags, and three "must come back unnamed" labels:
`__new__` (a real character nobody enrolled), `__extra__`, `__nonface__`.

## How an encoder is scored

`run.ts` runs **production's own decision functions** (`matchCentred`, `groupFaces`,
`centroidWithScale`), imported from `main/features/cast/faceVector.ts` — not copies.

| Scenario      | What the app is doing                                                                                                                                                  | Scored on                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| main          | castId meeting a chapter in the pipeline: nothing in it named yet; gallery = the other chapters' enrolled reference crops only; per face, then leftovers by group mean | known right / wrong / abstain, extras claimed |
| new character | each supporting member removed from the gallery, as if never enrolled                                                                                                  | % of their faces given someone's name         |
| cold          | references but no named faces (a young series)                                                                                                                         | known right / wrong                           |
| grouping      | a series' first chapters (no gallery at all), and every face that can't be named                                                                                       | same-person pair precision / recall / F1      |

Fairness rules:

- **Per-encoder thresholds.** CLIP's shipped numbers were tuned for CLIP. Each encoder gets its own
  `minGap`/`minScore`/`groupSim`, tuned on DEV chapters, reported on TEST chapters (split by chapter,
  alternating, so both halves span the art drift). CLIP-as-shipped is printed as a reference row.
- **No leakage.** A chapter's own references are excluded while it is identified — they are only
  enrolled after it is resolved, and a reference IS a crop of one of its faces. Before this rule the
  baseline read 85.5% right; after, 79.0%.
- **Utility** = right − 4·wrong − 2·claimed (percentage points). Wrong names poison the
  gallery and the narration; a stranger named is a wrong name on a face that matters less; an
  abstention costs nothing irreversible.

## Adding an encoder

Write `tools/eval-out/face-bench/vectors/<name>.json` (`common.ts` `writeVectors`) with one vector
per face AND per reference, keyed like the snapshot, embedding the crops in
`tools/eval-out/face-bench/crops/` with that model's own preprocessing. Then `pnpm bench:run`.

## Preprocessing variants (2026-10-12)

`pnpm bench:variants <COPY of app.db>` writes more CLIP rows: same decision code, different pixels in (and
CLIP ViT-B/16 when its file is in `tools/eval-out/face-bench/models/clip-b16/`). All four ideas were
measured and NOT shipped (TEST, known right / wrong / new characters claimed / cold-start right / utility):

| Row              | What changes                                             | Result                                    |
| ---------------- | -------------------------------------------------------- | ----------------------------------------- |
| clip             | shipped                                                  | 69.3 / 2.8 / 23.8 / 50.0 / +16.8          |
| clip-refq        | references embedded like page faces (no 512px JPEG)      | 67.3 / 2.4 / 23.1 / 50.8 / +17.6: a tie   |
| clip-square      | box grown to a square instead of centre-cropped          | 64.2 / 6.3 / 32.3 / 53.1 / -15.9: worse   |
| clip-square-refq | both                                                     | 64.6 / 4.3 / 31.5 / 44.9 / -7.6: worse    |
| clip-mask        | bubble and free-text boxes in the crop painted mean grey | 69.3 / 3.1 / 25.4 / 48.0 / +11.6: no gain |
| clip-b16         | CLIP ViT-B/16, stock                                     | 65.4 / 2.4 / 30.8 / 35.4 / +5.9: worse    |
| clip-b16-mask    | both                                                     | 67.7 / 2.0 / 35.4 / 40.6 / +0.1: worse    |

Growing a tall box sideways lets in background and neighbours, which costs more than the hair and chin
the centre crop cuts. Masking touched 617 of 1,856 faces (157 of the 616 scored). 73 faces no longer
matched their bench crop and 42 of 128 references could not be traced to a face; those kept their
unmodified vectors. One known face is 0.4 points, one stranger 2.9.

## Known gaps

- Chapters 2, 19, 20, 21 have faces but **no stored vectors** (castId ran there before vectors were
  cached), so they are not in the snapshot — their old boxes may use a different crop margin, and
  re-cutting them would not be what today's castId does.
- Crops and vectors live in the gitignored `tools/eval-out/`; `bench.json` holds keys, labels and
  tags. Re-detecting a bench chapter changes its boxes, so keep `eval-out/face-bench/` around.
