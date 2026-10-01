# Plan 08: Face recognition — why the threshold is wrong for everyone at once

Two symptoms reported from the Characters UI:

- **davina** has many references. Her faces show `(davina)` in parentheses — the matcher's best guess
  is right, but it abstains.
- **Yakovlevna** ("the old lady") has two references. Any white-haired character gets *confidently*
  named as her.

They look like opposite problems, so "the threshold is too high" and "the threshold is too low" are
both true at once. They are not opposite. They are the same bug: **the score scale is different for
every cast member, and the thresholds are global.**

There are then two further, independent problems in the same feature, found while measuring: a
poisoned gallery, and reference crops that do not carry identity.

Everything below is measured on the live dev DB (`the-mafia-nanny-legacy`, 122 references over 20
members, 29 human-resolved face groups = 96 hand-labelled faces, 23 ignored groups = 33 strangers).

---

## 1. Root cause: a member's score ceiling is set by their reference count, not their face

Matching is `cos(q, centroid)` where the centroid is the **renormalized mean of the member's centred
references** (`centroidOf` in `main/features/cast/faceVector.ts`). Take a member with `k` references
whose average pairwise centred similarity is `ρ`. Before renormalizing, the mean vector has length

```
|mean| = sqrt( (1 + (k-1)·ρ) / k )
```

and that length is exactly the cosine a *typical own reference* scores against its own centroid. So
a member's own-score ceiling is a closed-form function of **how many references they have and how
varied those are** — and carries no information about how recognizable they are.

Measured on the live gallery — the `ownMedian` column is the member's median self-similarity, and it
matches the formula to three decimals in every row:

| member | k | ρ | predicted `sqrt((1+(k-1)ρ)/k)` | measured ownMedian |
|---|---|---|---|---|
| Yakovlevna | 2 | 0.496 | 0.865 | **0.865** |
| Lavigne | 3 | 0.590 | 0.853 | 0.853 |
| Eva Angelini | 4 | 0.470 | 0.776 | 0.776 |
| mr. angelini | 8 | 0.326 | 0.640 | 0.640 |
| Wiz | 6 | 0.061 | 0.467 | 0.467 |
| **davina** | **23** | 0.174 | **0.458** | **0.458** |

A perfect self-match is worth 0.865 if you are Yakovlevna and 0.458 if you are davina. Against that,
the code applies three global constants:

- `MIN_GAP = 0.15` (faceVector.ts) — accept a name if best beats runner-up by this
- `EXISTING_MIN_SCORE = 0.48`, `NEW_MAX_SCORE = 0.28` (`triageFace`)

davina's *expected score on her own face* is 0.458 — below the 0.48 gate that means "this is an
existing member". Measured by leave-one-out over her own references: **19 of her 23 references fail
that gate**. She is structurally excluded from being recognized, and every reference the user adds
lowers her ceiling further. Yakovlevna at 0.865 clears every gate she meets, including on faces that
are not her.

This is the whole of symptom 1 and most of symptom 2.

### Measured consequence

Leave-one-out over the 122 references (hold out a ref, keep the member; and hold out whole members
as strangers), current rule:

| member | k | rank-1 correct | actually named | mean top score |
|---|---|---|---|---|
| **davina** | 23 | **20/23 (87%)** | **8/23 (35%)** | 0.405 |
| mr. angelini | 8 | 8/8 | 4/8 | 0.513 |
| Niccolo (Nico) | 9 | 5/9 | 2/9 | 0.356 |
| mikey | 6 | 5/6 | **0/6** | 0.413 |
| Yakovlevna | 2 | 2/2 | **2/2** | 0.502 |

davina is identified correctly 87% of the time and named 35% of the time. That gap *is* the
`(davina)` in parentheses. The user's read — "it's perfectly able to identify but not crossing the
threshold" — is exactly right, and the ranking is not the broken part.

On the 96 hand-labelled faces, the shipping rule (`centroid`, per face, gap ≥ 0.15) names
**7.3%** of them correctly. 91.7% abstain.

---

## 2. The fix: normalize each score by that member's own scale

Divide the similarity by the member's own ceiling before comparing members:

```
rel(q, m) = cos(q, centroid_m) / |mean_m|
```

`|mean_m|` is already computed inside `centroidOf` and then thrown away — it is the length of the
mean before `l2Normalize`. Store it as one REAL column on `cast_members` beside the centroid, and
divide by it in `matchAgainstGallery`. That is the entire change.

It is per-identity score calibration, the standard answer to this failure in biometrics (Z-norm /
AS-norm), but derived from the enrollment set itself rather than an impostor cohort — so it needs no
cohort pass and no extra data.

Measured on the 96 hand-labelled faces + 33 strangers:

| rule | named right | named WRONG | strangers claimed |
|---|---|---|---|
| `centroid`, gap ≥ 0.15 (**shipping**) | 7.3% | 1.0% | 0.0% |
| `centroid`, gap ≥ 0.10 | 33.3% | 2.1% | 12.1% |
| `rel`, gap ≥ 0.20 | **50.0%** | 1.0% | 18.2% |
| `rel`, gap ≥ 0.25 | **39.6%** | 1.0% | **12.1%** |

`rel` at 0.25 beats `centroid` at 0.10 on all three numbers at once. Rank-1 also improves, 70.8% →
83.3%, because the calibration changes *who wins*, not just whether it is accepted.

It also answers "is having more references a problem?" — **under `rel`, no.** More references
strictly improve ranking; it is only the uncalibrated score that they depress. Today's behaviour
punishes the user for doing the right thing.

### Decide per group, not per face

The chapter's faces are already clustered into identity groups by `groupChapterFaces`, and that
grouping is only used for the text-based `castResolve`. The vector matcher never uses it — it names
each face alone. Averaging a group's faces into one query before matching is free and large:

| rule (29 known groups / 23 stranger groups) | groups named right | WRONG | stranger groups claimed |
|---|---|---|---|
| `centroid` + per-face, 0.15 (**shipping**) | 6/29 (21%) | 0 | 0/23 |
| `rel` + group mean, gap ≥ 0.25 | **15/29 (52%)** | **0** | 3/23 (13%) |
| `rel` + group mean, gap ≥ 0.30 | 13/29 (45%) | 0 | 2/23 (9%) |

Group rank-1 reaches 86.2% against 70.8% per face. This matches the published result that **rank-1
consensus across multiple probes predicts gallery membership better than score thresholding**
([arXiv 2607.12903](https://arxiv.org/pdf/2607.12903)); I tested a majority-vote consensus rule too
and the simple mean-of-group query was equal or slightly better here.

**Recommended operating point: `rel` + group-mean query, gap ≥ 0.25.** ~2.5× today's recall at zero
wrong names on this set.

> **Caveat, stated plainly:** those thresholds were swept on the same 29 groups they are reported on,
> so the exact number is optimistic. n is small and the stranger set is mostly *model*-ignored groups,
> not human-verified. The direction and the closed-form cause are solid; the specific 0.25 needs
> confirming on `morgana-and-oz` and one held-out chapter before shipping.

---

## 3. Second problem: 22% of the gallery is poisoned

Independent of any threshold. For each reference, I rebuilt its member's centroid *without* it and
asked whether it still looks more like its own member than like any rival:

**27 of 122 references (22%) sit closer to a rival identity than to their own.**

| member | k | ρ | suspect refs |
|---|---|---|---|
| Wiz | 6 | **0.061** | 5 of 6 |
| Doctor | 6 | 0.161 | 2 (both lean *Lavigne*, one at own=−0.033 vs Lavigne=0.605) |
| adam | 9 | 0.189 | 3 (two lean *Yakovlevna* at 0.400) |
| Niccolo (Nico) | 9 | 0.166 | 3 |
| davina | 23 | 0.174 | 3 |

I looked at the crops. **Wiz's six references are at least three different people** — a brown-haired
character, a blond, a masked dark-skinned character and a silver-haired one. It is not an identity,
it is a bucket, which is why it attracts strangers in every experiment. `ccip-eval.results.txt`
already flagged part of this in September 2026 ("the SAME image is enrolled under more than one
name … Wiz#53 == Raguel Angelini#67"); it was never cleaned up, and it has been dragging the corpus
mean ever since — note `refreshSeriesEmbeddings` recomputes the mean over *every* reference in the
series, so one bad member degrades everyone's vectors.

### The live bug that creates this

`characters.unassignDetectedFace` (`main/features/cast/router.ts`) clears `panel_faces.name` and
**deliberately leaves the reference that tagging enrolled**:

> *"Label only. The reference that tagging enrolled into the character's gallery stays."*

So the sequence "tag a face as Yakovlevna → realize it's wrong → unassign" leaves a wrong reference
in her gallery permanently. With k=2, one bad reference is half her identity. This is the most
likely direct cause of the white-haired false positives, and it is a two-line fix: unassign should
delete the reference that assign created (track it, or match by asset).

---

## 4. Third problem: the reference crops don't carry identity

Yakovlevna's two references are both extreme close-ups of a wrinkled face — one so tight that no
hair, no face outline and no silhouette are visible — and **both contain speech-bubble fragments and
lettering**. CLIP ViT-B/32 is a *text-aligned* encoder and is strongly sensitive to rendered text, so
those crops partly encode "close-up of old skin, with text" rather than "this person". Any old or
white-haired character matches that description. Her ρ = 0.496 is high not because the references are
good but because they are two near-identical crops of the same shot.

Three consequences worth separating:

- **Bubble contamination.** Nothing masks speech bubbles out of a face crop. This is a plausible and
  cheap win (the detector boxes are already there; bubbles are a class the retrain plan in
  `04-detector-retrain.md` was already going to add).
- **Crop margin.** `CAST_FACE_MARGIN` is 0.28 and the note in memory says 0.35–0.50 measured better
  but could not be resolved at n=27. Hair and silhouette carry a lot of anime identity; a face-only
  crop throws that away.
- **The encoder.** CCIP was measured and rejected in September 2026 and that conclusion stands. But
  **DINOv2/DINOv3 was never tested**, and self-supervised encoders are reported to beat text-aligned
  ones specifically on fine-grained *instance* retrieval and near-duplicate matching — which is our
  task, and which would also drop the text sensitivity
  ([Fursee, arXiv 2606.22872](https://arxiv.org/html/2606.22872v1) does exactly this for costume
  identity retrieval). Worth one afternoon on the existing eval harness before any bigger idea.

---

## 5. On unassign as a signal — the user's instinct is right, the obvious use is not

Unassigning a face **is** a labelled negative, and today it is thrown away. But I tested the two
obvious ways to consume it at match time, and both fail:

| use of negatives | named right | strangers claimed |
|---|---|---|
| `rel`, gap ≥ 0.10, no negatives | 66.7% | 51.5% |
| + reject if any *global* ignored face is nearer (1-NN) | 38.5% | 15.2% |
| + reject if a *negative of the winning identity* is nearer | 19.8% | 15.2% |

Both cost far more recall than they save in false positives — a plain higher `rel` threshold gets a
better trade. The reason is that CLIP's space is too coarse for nearest-neighbour vetoes: a
background face of the same art style sits as close to a true cast face as a wrong one does.

So **do not** wire unassignments into the matcher. Use them for the two things they are genuinely
good for:

1. **Eval ground truth.** The open-set side of every experiment in this document is the weak part —
   I had 4 human-verified strangers. Every unassign is a free, human-verified negative, and it is the
   only cheap source of them. Log them (face id, the name that was rejected, timestamp) and the
   stranger set grows by itself.
2. **Reference removal** (§3) — the direct fix, not a scoring signal.

---

## 6. What to do, in order

| # | Change | Where | Status |
|---|---|---|---|
| 1 | Unassign deletes the reference the tag created | `cast_member_refs.sourceFaceId`, `features/cast/router.ts` | **done** |
| 2 | Gallery health audit: flag references that lean to a rival, surface on the Characters page | `faceVector.leaningRefs`, `characters.suspectReferences`, `RegistryHealthCard` | **done** |
| 3 | Clean the existing gallery: split/delete `Wiz`, fix `Doctor`, drop the flagged references | data, one-off | **user** — the audit lists them, removal is one click |
| 4 | Store `\|mean\|` per member; score `cos/\|mean\|` | `cast_members.centroidScale`, `centroidWithScale`, `matchCentred` | **done** |
| 5 | Match at group level (mean of the group's faces) | `faceMatch.matchGroup`, `castIdentify.nameGroupsByVector` | **done** |
| 6 | Re-sweep `MIN_GAP` on the new score, on morgana + a held-out chapter | `tools/evals/` | **open** — after step 3 |
| 7 | Unassign records the removed name; no automated pass puts it back | `panel_faces.rejectedName` | **done** (eval use still open) |
| 7b | castId re-runs update faces IN PLACE, and keep decided groups | `panelFaces.updateVerdicts`, `faceGroups.replaceForChapter` | **done** |
| 7c | "Re-identify chapters": re-name every detected face against the current cast, no detection, no paid call | `characters.reidentifySeries`, `RegistryHealthCard` | **done** |
| 7d | Name from the nearest NAMED faces (kNN vote), centroid only as fallback | `faceVector.knnVote`, `Gallery.pool`, `faceMatch.decide` | **done** |
| 8 | Face bench for the encoder bake-off: frozen, human-verified, scored through the app's own flow | `tools/evals/face-bench/` (README) | **built**, awaiting review |
| 9 | Then, separately: bubble masking, crop margin, encoder trials (on the bench) | — | open |

Do not tune any threshold before step 3: every constant measured against a gallery where a fifth of
the references are wrong is measuring the wrong thing.

**Names are written when castId runs**, so none of this reaches a chapter castId already finished
until it is re-identified. Before 7c nothing in the UI could do that without re-running the paid
stages. Previewed read-only on 2026-10-01: re-identifying chapters 2–37 names 144 more faces per face
(77 davina) before group matching; re-judging the 1,122 already-named faces, the new rule agrees with
the existing name on 99.6% of the 963 it commits on.

Re-running castId used to undo work: it deleted and re-inserted every face (new ids, so the
`sourceFaceId` link expired), re-clustered faces in IGNORED groups as unresolved (castResolve then paid
to ask again), and put back names a person had removed. 7, 7b fix that; `db.check.ts` pins it.

### 7d: name from the faces you already named, not from one average per character

A centroid is one point per character; CLIP puts a character's profile and front view far apart, so
the average fits none of her poses. A long series already has well over a thousand named faces
covering almost every pose — the nearest of them is usually the same character from the same angle,
often in the same scene. So the first decision is now a k=10 similarity-weighted vote over every named
face in the series (plus reference crops, plus faces in IGNORED groups voting "nobody"); the centroid
margin only decides what the vote leaves, which is also what keeps a brand-new series working.

This is the "if some faces in the group are confirmed, the rest are them too" idea, generalized: a
confirmed face in the same chapter is usually a nearest neighbour, and it votes.

Measured on 126 hand-labelled faces, 16 human-verified strangers, own group held out:

| rule | named right | wrong | strangers claimed |
|---|---|---|---|
| centroid (7c state) | 37.3% | 0.8% | 0/16 |
| kNN only | 81.0% | 0.8% | 3/16 |
| **kNN, then centroid (shipped)** | **83.3%** | 1.6% | 3/16 |
| new series, references only: kNN | 2.4% | 0% | — |
| new series, references only: kNN → centroid | 42.9% | 0.8% | — |

The 3 claimed "strangers" (and 11 more in LLM-ignored groups) were inspected: most look like the
character they were given, i.e. the ignore decisions are noisy, not the vote. Previewed read-only:
re-identifying the series names 242 of 373 eligible faces — **76% → 90% of all faces**, before group
naming — davina +137.

**After updating, the gallery needs one rebuild.** `centroid_scale` is null on existing rows and
`loadGallery` requires it, so matching stays off until "Rebuild face vectors" is pressed on the
series page — or until any `castId` run starts, which calls `refreshSeriesEmbeddings` itself.

## Reproducing

The closed form and the calibration are pinned by `tools/checks/castScoring.check.ts`: it builds a
well-enrolled member and a thin one, asserts `scale` equals the mean own-reference similarity, and
asserts that uncalibrated the WRONG member outranks the right one and nothing is named — the exact
reported failure. `leaningRefs` is pinned there too, including the leave-one-out case a naive audit
would miss.

The measurement scripts that produced the tables above ran read-only against the dev `app.db` and
are not landed; the re-sweep in step 6 is what belongs in `tools/evals/`, and it should follow the
cleanup rather than precede it.
