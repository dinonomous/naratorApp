# 17. Results: fine-tuned face encoder in the app (True Beauty)

Run 2026-10-14 by an agent, following `17-arcface-app-test.md`, with a scope addition from the user (two more
encoders: arc-1.0 16-bit and 8-bit). Per-face tables, `ground-truth.json` and contact sheets are in `/tmp/plan17/`
(listed at the end). No paid stage ran (checked, see "Cost check").

## Setup that was actually used

- Series `true-beauty` added from Webtoons (external id 1436), 8 chapters scraped. **App chapter N = Episode N-1**
  (chapter 1 = Episode 0 ... chapter 8 = Episode 7). Panel counts 65 / 83 / 84 / 91 / 71 / 72 / 80 / 84; panels
  looked sane on the contact sheets (no chapter was badly cut).
- Naming chapter: Episode 1 (chapter 2), 73 faces. Enrolled by hand with `characters.assignDetectedFace`,
  Jugyeong from four **bare-faced** Episode 1 crops only (6494, 6497, 6510, 6519), Mother (6550, 6555), Heegyeong
  (6546, 6554), Juyoung (6551). Semi Lee was not enrolled (could not identify her face with confidence).
  Heegyeong's Episode 1 references are the hairband sister in the family scene; the wiki's adult Heegyeong has short
  hair, so this is moderate confidence. Full list with reasons: `/tmp/plan17/enrollog.md`.
- Phase D "second pass": Suho (6760, 6789, 6791), Sua (6834, 6836, 6816), Chaerin (6815, 6822, 6802) enrolled from
  Episode 4 (chapter 5).
- Ground truth: 526 faces from Episodes 0 and 2 to 7 labelled by eye from the crops (box drawn on the crop), blind to
  the app's names. 479 scored, 47 `__unsure__` left out. Counts: Jugyeong 243 (139 makeup, 103 bare, 1 half-and-half),
  Suho 47, Sua 32, Juyoung 21, Chaerin 9, Joonwoo 5, Mother 3, Heegyeong 2, extras 58, non-faces 59.
  "makeup" includes Jugyeong's clumsy Episode 2 attempts (red lips, eyeliner, glasses on); "bare" is no makeup.
  Episode 1 faces are not in the scored set (they are where the references come from).
- The 18 hand-enrolled faces are excluded from every score.

## IMPORTANT protocol deviation, and why

The plan's Phase D/E assume `reidentifySeries` re-names faces. It does not: **it only gives a verdict to faces
that have no name yet** (`castIdentify.ts`, "Only an unnamed face gets a new verdict"). After enrolling Suho, Sua and
Chaerin, `reidentifySeries` named 141 more faces but left the 8 non-enrolled Suho faces named Juyoung. Also, names
that castId gave earlier feed `knnVote` as examples, so wrong names spread (Juyoung ended on 178 faces).

So for a fair, repeatable comparison every encoder was run the same way, with no code change:
`refreshEmbeddings` (re-encode every stored face and reference with the file in place), then
`characters.removeAll` (this also clears every face name, my test series only), then re-enrol the same faces, then
`reidentifySeries`, then copy the DB. Two passes per encoder: **A** = the 4 Episode 1 members only; **B** = the
7 members. The castId-as-run numbers (original embeddings, not refreshed) are kept as the extra column `arc-1.0
as run`.

One more thing to know: re-encoding arc-1.0 after the stock/fp16/int8 swaps did not reproduce the original
embeddings exactly (A: 358 faces named originally, 342 after refresh; B: 327 vs 326). The primary arc-1.0 column
uses the refreshed embeddings so all four encoders went through the same path.

## Results

Sizes: 470 scored faces over Episodes 0 and 2-7 (all-episode tables), 221 over Episodes 5-7 (the plan's scope for the
second pass). A difference of a handful of faces is noise at this size. All four encoders use the same boxes, the same
ground truth, the same enrolment and the same constants (MIN_GAP 0.4, k-NN settings); nothing was re-tuned per encoder.

### Pass B, 7 members, Episodes 5-7 (plan primary)

| measure | arc-1.0 32-bit | arc-1.0 16-bit | arc-1.0 8-bit | stock CLIP | arc-1.0 as run |
|---|---|---|---|---|---|
| known faces (Jugyeong, Mother, Heegyeong, Juyoung, Suho, Sua, Chaerin) | 176 | 176 | 176 | 176 | 176 |
| named right | 123 (70%) | 121 (69%) | 127 (72%) | 133 (76%) | 123 |
| named WRONG | 1 (0.6%) | 1 | 4 (2.3%) | 6 (3.4%) | 1 |
| left unnamed | 52 | 54 | 45 | 37 | 52 |
| new-character faces named (Joonwoo, 2 faces) | 1 of 2 | 1 of 2 | 1 of 2 | 1 of 2 | 1 of 2 |
| extras named | 3 of 13 | 3 of 13 | 3 of 13 | 7 of 13 | 3 of 13 |
| non-faces named | 21 of 30 | 21 of 30 | 21 of 30 | 22 of 30 | 21 of 30 |
| makeup Jugyeong named right (of 46) | 4 | 2 | 5 | 27 | 4 |
| makeup Jugyeong named wrong | 0 | 0 | 0 | 0 | 0 |
| makeup Jugyeong left unnamed | 42 | 44 | 41 | 19 | 42 |
| bare Jugyeong named right (of 70) | 67 | 67 | 66 | 66 | 67 |
| faces with a DIFFERENT name than arc-1.0 32-bit (of 250 incl. unsure) | - | 2 | 11 | 65 | - |

### Pass B, 7 members, all episodes (0 and 2-7)

| measure | arc-1.0 32-bit | 16-bit | 8-bit | stock CLIP | as run |
|---|---|---|---|---|---|
| known faces | 348 | 348 | 348 | 348 | 348 |
| named right | 212 (61%) | 210 (60%) | 227 (65%) | 210 (60%) | 210 |
| named WRONG | 4 (1.1%) | 5 | 8 (2.3%) | 10 (2.9%) | 4 |
| unnamed | 132 | 133 | 113 | 128 | 134 |
| new-character faces named (Joonwoo 5) | 2 of 5 | 2 of 5 | 2 of 5 | 4 of 5 | 2 of 5 |
| extras named | 10 of 58 | 10 | 11 | 14 | 12 |
| non-faces named | 32 of 59 | 32 | 39 | 39 | 31 |
| makeup Jugyeong right (of 139) | 34 (24%) | 32 | 40 | 65 (47%) | 32 |
| makeup wrong | 2 | 3 | 3 | 0 | 2 |
| makeup unnamed | 103 | 104 | 96 | 74 | 105 |
| bare Jugyeong right (of 103) | 96 | 96 | 95 | 94 | 96 |
| faces with a different name than arc-1.0 32-bit (of 517 incl. unsure) | - | 6 | 43 | 159 | - |

### Pass A, 4 members (before Suho, Sua, Chaerin are enrolled), all episodes

This is the "new characters must stay unnamed" test. Note it is poor for every encoder.

| measure | arc-1.0 32-bit | 16-bit | 8-bit | stock CLIP | as run (castId) |
|---|---|---|---|---|---|
| known faces (Jugyeong, Mother, Heegyeong, Juyoung) | 269 | 269 | 269 | 269 | 269 |
| named right | 148 (55%) | 153 (57%) | 127 (47%) | 174 (65%) | 152 |
| named WRONG | 5 (1.9%) | 4 | 7 | 27 (10%) | 4 |
| unnamed | 116 | 112 | 135 | 68 | 113 |
| new-character faces given someone's name (Suho, Sua, Chaerin, Joonwoo; 84 faces) | 68 (81%) | 50 (60%) | 69 (82%) | 72 (86%) | 72 |
| extras named | 17 of 58 | 18 | 13 | 33 | 19 |
| non-faces named | 36 of 59 | 36 | 29 | 53 | 33 |
| makeup Jugyeong right (of 139) | 30 (22%) | 33 | 14 | 75 (54%) | 34 |
| makeup wrong | 4 | 3 | 5 | 16 | 3 |
| bare Jugyeong right (of 103) | 95 | 96 | 89 | 97 | 96 |
| faces with a different name than arc-1.0 32-bit (of 517) | - | 46 | 82 | 277 | - |

The castId-as-run first pass (names spreading as castId ran chapter by chapter, plan-style) was much worse:
known right 123, wrong 65, unnamed 81; new characters named 91 of 93; makeup right 10 of 139. Most of that damage is
the self-reinforcing k-NN, not the encoder: after one clean re-identify the same arc-1.0 gets 148 right, 5 wrong.

Plan 16's yardsticks on the clean pass B (all episodes), arc-1.0 32-bit: known right 61% (target 85%, missed),
wrong 1.1% (target <= 2%, met), new characters claimed 2 of 5 (the pass-B figure rests on only 5 faces; pass A is 81%,
target <= 10%, missed badly). Extras claimed 10 of 58.

### Makeup (headline)

Jugyeong enrolled from bare-faced Episode 1 only; made-up Jugyeong named right:

| | arc-1.0 32-bit | 16-bit | 8-bit | stock CLIP |
|---|---|---|---|---|
| all episodes, 7 members (of 139) | 34 (24%) | 32 (23%) | 40 (29%) | 65 (47%) |
| Episodes 5-7, 7 members (of 46) | 4 (9%) | 2 (4%) | 5 (11%) | 27 (59%) |
| pass A, 4 members (of 139) | 30 (22%) | 33 (24%) | 14 (10%) | 75 (54%) |

**The fine-tuned encoder is worse than stock CLIP on made-up Jugyeong from bare-faced references, and it abstains
rather than being wrong** (2 wrong vs 0 for stock in pass B, 4 vs 16 in pass A). Stock names more of them right but
also names more of everything else wrongly in pass A (27 wrong known faces, 33 extras). Bare-faced Jugyeong is
easy for all four (94-97 of 103). The mistaken makeup names in arc-1.0 are all "Heegyeong" (e.g. 6614, 6718, 6817).
Caveat: the 139 includes Episode 2's clumsy makeup, and the abstain threshold was not re-tuned for any encoder, so
this says nothing about what arc-1.0 would do with a threshold set for it.

### Suho in Episode 4 (8 non-enrolled Suho faces; 3 others were the enrolments)

| | arc-1.0 32 | 16-bit | 8-bit | stock |
|---|---|---|---|---|
| pass A (Suho not enrolled) | all 8 named Juyoung | all 8 Juyoung | all 8 Juyoung | all 8 Jugyeong |
| pass B (Suho enrolled from Ep 4) | 8 named Suho | 8 Suho | 8 Suho | 8 Suho |

Suho does **not** stay unnamed before he is enrolled: every encoder names all of his Episode 4 faces as someone
(arc-1.0: Juyoung, the single-reference member; stock: Jugyeong). Grouping of unnamed Suho faces could not be
measured, because none were left unnamed. In pass A arc-1.0 claimed Suho for Juyoung on all 11 Suho Episode 4 faces
(incl. the 3 later enrolled) in the as-run pass too. Pass B being 8 of 8 right is partly trivial (enrolled from the
same episode).

### Worst mistakes (pass B, all episodes; contact sheets `sheets/worst-arc32r-1.png`, `sheets/worst-stock-1.png`)

arc-1.0 32-bit (16 wrong names in total, ranked by margin):
1. 6696, Ep3, extra (red-jacket bob girl), named Sua (Sua-like hair and cardigan).
2. 6614, Ep0, Jugyeong, hairband and no makeup, named Heegyeong (the hairband sister in the references).
3. 6718, Ep3, Jugyeong (made-up, close-up), named Heegyeong.
4. 6817, Ep4, Jugyeong (made-up), named Heegyeong.
5. 6875, Ep5, Heegyeong (adult, bob), named Mother (two older women with dark bobs).
6. 6598, Ep0, extra (black bob with glasses), named Sua.
7. 7049 and 7037, Ep7, extras (older man, laughing man), named Jugyeong (small margin 0.11).
8. 6650, Ep2, extra (black-haired schoolgirl), named Sua.
9. 6729, Ep3, extra (glasses boy in profile), named Jugyeong.

Pattern: black bob hair gets "Sua", long dark hair with hairband gets "Heegyeong"; the encoder is partly following hair.

stock CLIP (28 wrong names): the largest-margin ones are Joonwoo (teacher, 6914, 6818, 6813) named Suho at margins
up to 0.68, extras 7036/7037 named Jugyeong, 7041 (orange-haired man) named Suho, Juyoung (7027, 7017, headset) named
Jugyeong, Mother 6783 named Jugyeong. In pass A its worst were made-up Jugyeong named Heegyeong at margins up to 0.72.

### 16-bit and 8-bit

Both loaded and ran in the app with no error. 16-bit behaves like 32-bit (2 differing names of 250 on Episodes 5-7,
6 of 517 over all episodes); 8-bit differs more (11 and 43) and is slightly worse in pass A (127 right vs 148, 14
makeup right vs 30) and, in pass B, scores a little better on right names (227 vs 212) but with more wrong (8 vs 4)
and more non-faces named (39 vs 32). Differences of this size are within noise except pass A's 8-bit drop.

### Timing (wall time, refresh = re-encode 599 faces plus the references of this series; dev machine, CPU)

| | refreshEmbeddings | reidentifySeries pass A | pass B |
|---|---|---|---|
| arc-1.0 32-bit (restore) | 99.4 s | 0.50 s | 0.54 s |
| arc-1.0 16-bit | 92.0 s | 0.52 s | 0.55 s |
| arc-1.0 8-bit | 251.1 s | 0.76 s | 0.80 s |
| stock CLIP | 100.7 s | 0.47 s | 0.50 s |

The int8 file is about 2.5x slower to encode here (no int8 acceleration on this CPU path); re-identify is cheap
because it reuses stored vectors. Single runs, no repeat; machine load was not controlled.

## What broke or looked wrong

- The dev app was already running when I started (started 18:23 that day, not by me, no active runs). I backed up the
  live DB with the SQLite backup API (live file opened read-only, copy at `app.db.before-plan17` in the userData
  folder and `/tmp/plan17/before-plan17.db`) and kept using that instance for Phases A to C; I restarted it by PID for
  the encoder swaps.
- `reidentifySeries` does not re-name named faces (see "protocol deviation"). This is by design in the code
  (castIdentify.ts) but contradicts the plan's expectation, and model-made names acting as k-NN examples is what turns a
  few wrong names into hundreds (Suho's faces all went to Juyoung, a member with one reference). Worth a look: a
  "clear model names, keep hand tags" action does not exist in the UI/tRPC; I used `characters.removeAll`.
- After the first castId run on each chapter, `app named`: 91 of 93 never-enrolled faces named in the first pass.
- Re-encoding with the same arc-1.0 file after the swaps did not reproduce the original castId embeddings (names differ
  on a few faces, see above).

## Not done / limits

- Episode 1 faces (the reference chapter) are not scored. Semi Lee not enrolled. Bullies, cafeteria guy unenrolled.
- Grouping of unnamed faces (measure 5) was not measurable (nothing unnamed to group for Suho).
- I did not compare the pass A numbers of the stock encoder by "re-adding references" beyond the remove-and-re-enrol
  protocol above; the plan's wording about pass 1 was replaced by it.
- Ground truth is one labeller (me), by eye, with `__unsure__` for 47 faces; some labels rest on hair and outfit
  continuity (Sua/Chaerin gossip scenes in Episode 4, Heegyeong's student look in Episode 1, the Episode 0 black-bob friend
  left unsure because the wiki does not list Sua there). Faces labelled `__nonface__` (59: lips, eyes, backs of heads,
  posters) are reported as "non-faces named", not scored as errors. The wiki gives no appearance text for Taehoon, so
  boys possibly Taehoon were labelled `__unsure__` or `__extra__`. A comic-shop boy in Episode 3 who looks like Suho
  was left `__unsure__`.
- Small sample: 470 scored faces, 5 to 9 faces for Chaerin, Joonwoo and Heegyeong, so those per-character numbers are
  anecdotes. Thresholds were not re-tuned per encoder, so a gap-threshold sweep might change the ranking.

## Cost check

Jobs table for the series after the run: `chunk` done 8, `castId` done 8, nothing else. `llm_calls` has no rows since
the start of the run. No vision, narration, tts, clean, video, thumbnail or castResolve ran. Encoder restored:
`apps/desktop/resources/models/vision_model.onnx` hash starts `89caf3f994baec4f`, `refreshEmbeddings` run under it
(the last refresh in the arc32r run), app stopped by PID, ports 8888 and 5858 free. The series was left in the pass-B
state (7 enrolled members). No code edited, nothing committed.

## Files (scratch folder `/tmp/plan17/`)

`ground-truth.json` (`{faceId: {label, chapter, episode, tags}}`), `labels.txt` (source of it),
`pf-<encoder>-{A,B,ep57}.json` (per-face names, label, group, margin: `arc32r`, `fp16`, `int8`, `stock`, and the
original `arc32`; `pf-arc-p1.json` = castId-as-run first pass), `c-*.json` (counts), `wrong-*.json`, DB copies
`s5-<encoder>-{A,B}.db`, `sheets/` (blind sheets `b<chapter>-*.png`, Episode 1 sheets `e1-*.png`,
`worst-*.png`), scripts `score.mjs`, `cmp.mjs`, `sheet.mjs`, `protoA.js`, `protoB.js`, `runenc.sh`.

## Follow-up: equal-error comparison and the threshold (2026-10-14)

Offline, on the same True Beauty faces and `ground-truth.json`, with each encoder's vectors from its pass-B DB copy.
The gallery is the hand-enrolled references only: no auto-named faces in the matching pool, so this measures the
encoder, not the app's name spreading. Rule: `faceVector.matchCentred` (the gap test) swept over `minGap`; scored
faces exclude Episode 1, the enrolled faces and `__unsure__`. 346 to 348 known faces; "errors" = known faces named
as someone else + extras, non-faces and never-enrolled characters given a name. Scripts were one-offs in the
session scratchpad (`sweep.js`).

**Threshold-free: nearest other face is the same character** (362 labelled faces): stock 341 (94.2%), arc-1.0
357 (98.6%), 16-bit 356 (98.3%). The fine-tuned encoder groups characters better. But made-up Jugyeong is closer
to a bare-faced Jugyeong than to any other character for only 62 of 139 faces (stock 69): makeup is still a
different "look" to both.

**Bare-faced Jugyeong references only (the plan's setup), 7 members:**

| minGap | stock right / errors / made-up Jugyeong | arc-1.0 right / errors / made-up Jugyeong |
|---|---|---|
| 0.20 | 160 / 48 / 26 | 168 / 58 / 10 |
| 0.25 | 148 / 33 / 22 | 150 / 37 / 10 |
| 0.30 | 131 / 18 / 18 | 128 / 29 / 9 |
| 0.40 (shipped) | 94 / 8 / 10 | 85 / 10 / 8 |

At equal errors stock is as good or better, and much better on made-up Jugyeong. No threshold rescues arc-1.0 here.

**Plus two made-up Jugyeong references** (faces 6569 and 6570, the first two made-up faces of Episode 0, what a
user would correct first; both removed from scoring):

| minGap | stock right / errors / made-up Jugyeong | arc-1.0 right / errors / made-up Jugyeong |
|---|---|---|
| 0.15 | 219 / 72 / 81 | 258 / 40 / 78 |
| 0.20 | 209 / 51 / 79 | 237 / 21 / 63 |
| 0.25 | 193 / 37 / 74 | 209 / 13 / 53 |
| 0.30 | 179 / 25 / 67 | 175 / 9 / 38 |
| 0.40 (shipped) | 141 / 12 / 45 | 121 / 8 / 20 |

Now arc-1.0 wins clearly at equal errors: about 13 errors buys 209 right faces with arc-1.0 at 0.25, against 141
with stock at 0.40 (12 errors); about 21 errors buys 237 against stock's 179 (25 errors).

**What this says about the threshold.** arc-1.0's best operating point is a LOWER `MIN_GAP`, about 0.25 to 0.30,
than stock's 0.40: its errors stay flat from 0.40 down to 0.30 while right names grow. That only holds when the
references cover the looks being matched; with bare-only references, lowering it adds errors as fast as for stock.
The Mafia bench tuned 0.40 for arc-1.0, but on characters it had trained on. One series, two hand-picked extra
references and 0.05 steps: a direction to test, not a value to ship.
