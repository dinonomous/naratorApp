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

`run.ts` runs **production's own decision functions** (`decideName`, `groupFaces`,
`centroidWithScale`), imported from `main/features/cast/faceVector.ts` — not copies.

| Scenario | What the app is doing | Scored on |
|---|---|---|
| main | castId meeting a chapter in the pipeline: nothing in it named yet; pool = every other chapter's named faces + references; per face, then leftovers by group mean | known right / wrong / abstain, extras claimed |
| new character | each supporting member removed from gallery AND pool, as if never enrolled | % of their faces given someone's name |
| cold | references but no named faces (a young series) | known right / wrong |
| grouping | a series' first chapters (no gallery at all), and every face that can't be named | same-person pair precision / recall / F1 |

Fairness rules:
- **Per-encoder thresholds.** CLIP's shipped numbers were tuned for CLIP. Each encoder gets its own
  `minGap`/`minShare`/`groupSim`, tuned on DEV chapters, reported on TEST chapters (split by chapter,
  alternating, so both halves span the art drift). CLIP-as-shipped is printed as a reference row.
- **No leakage.** A chapter's own references are excluded while it is identified — they are only
  enrolled after it is resolved, and a reference IS a crop of one of its faces. Before this rule the
  baseline read 85.5% right; after, 79.0%.
- **Utility** = right − 4·wrong − 2·claimed (percentage points). Wrong names poison the pool, the
  gallery and the narration; a stranger named is a wrong name on a face that matters less; an
  abstention costs nothing irreversible.

Not simulated: castResolve (the LLM naming groups from narration) — text-only, identical for every
encoder, so it cannot change the ranking.

## Adding an encoder

Write `tools/eval-out/face-bench/vectors/<name>.json` (`common.ts` `writeVectors`) with one vector
per face AND per reference, keyed like the snapshot, embedding the crops in
`tools/eval-out/face-bench/crops/` with that model's own preprocessing. Then `pnpm bench:run`.

## Known gaps

- Chapters 2, 19, 20, 21 have faces but **no stored vectors** (castId ran there before vectors were
  cached), so they are not in the snapshot — their old boxes may use a different crop margin, and
  re-cutting them would not be what today's castId does.
- Crops and vectors live in the gitignored `tools/eval-out/`; `bench.json` holds keys, labels and
  tags. Re-detecting a bench chapter changes its boxes, so keep `eval-out/face-bench/` around.
