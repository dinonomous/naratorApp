# Character Recognition Prototype — Handoff Doc

Status: **the cascade works end-to-end and has been human-verified once.** All
four stages run (YOLO panels -> yolov8x6_animeface -> CLIP ViT-B/32 -> centred
cosine vs. gallery). 42 faces across all 18 chapters were hand-checked by the
user; results and the raw verdicts are in `samples/verify.tsv`. See
[README.md](README.md) for usage. This doc stays as the background/rationale —
read it for *why*, README for *how to run*.

**The cascade is now also live inside the app** (`main/features/cast/`:
`faceVector.ts`, `faceEmbedding.ts`, `faceMatch.ts`), against `cast_members` +
`cast_member_refs` which replaced `characters`/`character_references`. Verified
end to end over CDP on 2026-08-25: 10 references embedded, 10 centroids written,
re-run embeds 0, and three panels reproduced the hand-verified names
(ch11 p20 -> mr. angelini + mikey, ch2 p55 -> davina + mr. angelini,
ch18 p22 -> Niccolo). Cross-character centroid cosine came out -0.354..0.154,
versus the 0.83..0.88 raw CLIP gives — the centring finding, confirmed in
production code. This prototype stays the place to measure changes before
they reach the app.

Both models live in the repo's existing `resources/models/`, so they inherit the
app's existing static packaging (`extraResources` + `main/ml/onnx.ts::modelPath`) —
no HuggingFace cache, no runtime download, no `@huggingface/transformers`
dependency. Rationale in README's "Models" section.

## Verified result (2026-08-25, 42 faces, 36 panels, 18 chapters)

Hand-checked by the user against the actual comic. Raw verdicts:
`samples/verify.tsv`. Not every row was checked — 18 of 42 were, the other 24 are
marked `unverified` and must not be counted as either successes or failures.

- **Detection: no errors found.** Every crop was a real face, including profile,
  occluded, and heavy-expression shots. This settles the "should we train our own
  face model" question from below: **no.** `Fuyucchi/yolov8_animeface` raw is
  good enough, no fine-tune, no distillation.
- **Identification, accepted band (gap >= 0.15): 12 correct, 1 wrong, 5
  unchecked.** The one confirmed error (row 11, gap 0.253 — third-highest in the
  band) predicted a blond boy for an adult woman, so a high gap does *not*
  guarantee correctness.
- **It survives hard cases.** Confirmed correct through a heavily distorted
  expression (row 20) and with half the face occluded (row 23).
- **The gap threshold at 0.15 is too strict.** Of 5 checked abstentions, 3 were
  correct predictions thrown away (gaps 0.126, 0.085, 0.039) and 2 were correctly
  rejected. Do not tune this on 5 samples — it needs the bigger labelled set.

## Phase 0 result: multiple references per character (`phase0.check.js`)

Leave-one-out over the 15 hand-verified faces, 5 characters, against the 10-entry
gallery. **Only 3 characters had extra references available (mikey 5, davina 3,
angelini 2) while 7 kept a single one, so the gallery is deliberately imbalanced —
that imbalance is a confound, not a control.** 15 samples is small; treat this as
a go/no-go, not a tuning curve.

Rank-1 is **uninformative here and must not be quoted**: every label came from a
row the user confirmed *correct*, so the baseline scoring them correctly is close
to tautological. All four configurations score 15/15. The honest metric is how
many faces clear `matchMinGap`, since these are all known-correct answers that
were sometimes abstained for want of margin.

| scoring | clears the 0.15 bar |
| --- | --- |
| single reference (today) | 13/15 |
| **max** over references | **12/15 — worse than one reference** |
| mean of per-reference similarities | 13/15 |
| **centroid** (average the vectors, compare once) | **14/15** |

- **`max` is a trap and was my first proposal.** The maximum of N samples grows
  with N, so a character with 5 references outbids one with 1 on chance alone.
  It made easy faces easier (row 8: 0.279 -> 0.560) while pushing row 20 *below*
  the bar. Net regression. Had this gone straight to a schema change it would
  have silently degraded matching.
- **Centroid wins and is also the cheapest to store**: one vector per character,
  not N. It rescued row 30 (0.107 -> 0.181) and improved row 20 (0.222 -> 0.359).
- **Row 23 stays unmatched under every scheme** (0.005-0.068). Half the face is
  occluded; extra references don't reach it.

So: extra references help, but only with count-neutral scoring, and the win is
margin (fewer needless abstentions), not correctness. Nothing here justifies
touching the schema before the encoder question is settled.

### The two real edge cases (user's own summary)

1. **Side/profile viewing angles.** The gallery holds one frontal reference per
   character, so a profile query is compared against a face it doesn't resemble
   geometrically. Multiple references per character is the obvious fix, and
   `character_references` is already a one-to-many table — only
   `getPrimaryReference` assumes a single row.
2. **Unregistered characters must come back as unknown, and currently don't.**
   Row 19 is a character with no gallery entry at all, and it scored gap 0.1439 —
   near the top of the abstained band, above three predictions that were correct.
   So the gap does *not* separate "wrong character" from "not in the gallery":
   it's an open-set problem, and it's unsolved here. This is the same NPC issue
   parked below, now with evidence that it bites the named-cast path too.

### Other things the verification surfaced

- **Multi-character panels are fine — the detector found every named character.**
  Checked after the fact against `samples/verify.tsv`: the "also in the panel"
  notes on rows 4, 5 and 7 refer to faces that *were* detected and scored, just
  reported as separate rows. ch2 p55 -> rows 5+10 (angelini, davina), ch11 p20 ->
  rows 7+9 (angelini, mikey), ch17 p41 -> rows 4+30+41 (Valentine, mikey, and a
  third face). No detection miss. 10 of the 36 sampled panels were
  multi-character and all faces in them were scored.
- **Row 41 is the clearest single illustration of both the failure and the
  safeguard.** It's the third face of ch17 p41, predicted `Wiz` — and the user
  confirmed Wiz is not in that panel (the panel holds mikey and angelini). So the
  identification was wrong, but its gap was 0.0056, the lowest of all 42, and the
  gap rule rejected it. Wrong answer, correctly withheld.

## The idea

Today, character identification in this app happens entirely inside the LLM vision/
narration calls (Gemini looks at a panel and free-text describes who's in it — see
"How it works today" below). The user wants to prototype a classic CV pipeline as an
alternative/complement, based on this cascade:

```
Full page image
  -> (1) YOLO (already built, main/ml/workers/yolo.worker.ts) -> panel bboxes
  -> (2) face detector (candidate: hysts/anime-face-detector) -> face bboxes, per panel
  -> (3) anime-tuned CLIP/embedding model -> per-face embedding vector
  -> (4) cosine similarity vs. a gallery of known character embeddings -> identity + score
```

Panel bbox extraction (step 1) is **already solved** in this app. The new ground is
steps 2-4: face-in-panel detection, embedding, and matching against enrolled cast.

**This is a standalone prototype, built outside `main/`/`renderer/`**, in this new
`cv-character-id/` folder. It reads the app's real SQLite DB and storage directory
read-only. It is not wired into the Electron app or the pipeline — that's a later
decision, after the prototype proves (or disproves) the approach.

## Why prototype this at all (vs. training a bespoke YOLO face model)

The user's own instinct was: could they train their own model instead of relying on
`hysts/anime-face-detector`, given Mafia Nanny's art style is narrow and consistent?
Two ways to get there:

- **Train from scratch** on hand-labeled Mafia Nanny faces — most work, no data yet.
- **Distill from hysts** — run hysts on all panels, treat its output as pseudo-labels,
  fine-tune a smaller/faster model on those. Standard teacher→student bootstrap.

**Recommendation: don't build either yet.** Run hysts raw on a sample of Mafia Nanny
panels first and measure how good it already is. The "accuracy might not be up to
mark" concern is currently a hunch, not a finding — this app's art style is fairly
standard webtoon/manhwa, which is closer to what hysts's training data covers than,
say, heavily painterly or chibi-only styles. If hysts is already good enough raw,
skip training entirely. If it fails in a specific, identifiable way (e.g. one
character's hairstyle silhouette), that tells you exactly what to fine-tune for
instead of guessing at a full retrain.

## What already exists in the app (read before building)

### Data model (`main/shared/db/schema.ts`)

- `series` / `chapters` — one row per chapter; `chapters.rawImageAssetId` points at
  the full uncropped chapter image (an `assets` row).
- `panels` — `bboxX1/Y1/X2/Y2` (integers, pixel space of the raw chapter image),
  `chapterId`. **No panel crop is stored on disk** — every consumer cuts it live
  from the raw image + bbox (see below). Hundreds of these across 18 Mafia Nanny
  chapters is the panel test set.
- `characters` — `id`, `seriesSlug`, `name`, `description` (free text, LLM-written —
  see prompts below), `firstSeenChapter`, `firstSeenPanel`.
- `character_references` — one (today, always exactly one — see
  `getPrimaryReference` in `main/shared/db/repository/characterReferences.ts`) face
  crop asset per character, `label` field unused beyond `'face'`. This is the
  **gallery**: named character -> reference face image.
- `assets` — `id` (uuid), `relPath` (relative to storage root), `kind`, `mime`. Every
  image referenced above is one of these rows.

**Important — there is currently no structured ground truth of "this face in this
panel is character X."** `vision_results.characterDialogue` is free text written by
the LLM, not a box-to-name mapping. Any eval of the prototype's accuracy will need a
small hand-labeled validation set (a few hundred faces across a handful of chapters)
built separately — this doesn't exist yet and isn't derivable from the DB as-is.

### Where the real files live

- DB: `<userData>/app.db` (SQLite, opened by `main/shared/db/index.ts`). On Linux,
  `userData` for this Electron app is typically
  `~/.config/naratorApp/app.db` (adjust if the actual `app.getPath('userData')`
  differs on this machine — confirm before writing the export script).
- Storage root: `<userData>/storage/` by default (relocatable, see
  `main/shared/storage/paths.ts`), containing `media/`, `cache/`, `tmp/`.
  `assets.relPath` is relative to this root; `absFromRel()` in that file shows the
  join. An asset's real path is simply `path.join(storageRoot, asset.relPath)`.
- Panel crop logic to replicate in the prototype (Python, but mirror this exactly so
  results are comparable to what the app itself would produce):
  `main/shared/media/panelImage.ts::panelCropBuffer` — crop `[bboxX1,bboxY1,bboxX2,bboxY2]`
  out of the raw chapter image, clamped to image bounds (`sharp().extract()`).

### How character identification works today (for contrast, not to replicate)

- `main/features/cast/castEnroll.ts` + `prompts.ts`: after a chapter's narration
  pass, the narrator LLM flags candidate panels for a name it believes is a new
  character. `enrollCharacterFromPanels` sends all candidate panel crops to Gemini
  in one call, asks it to pick the best face, box it (`box_2d`, normalized 0-1000,
  Gemini's own convention), and write an `appearance` description ("face shape, eye
  shape and colour, hair colour... any permanent marker"). `found: false` is a valid
  and expected answer — the prompt is deliberately conservative because a wrong face
  attached to a name "poisons every future identification" permanently.
- `main/features/cast/castRegistry.ts::upsertCharacterFace` then crops that box out
  (with a 12% margin, `FACE_MARGIN`, min 24px face, `MIN_FACE_PX`), resizes to
  512x512 (`FACE_REFERENCE_SIZE`), and stores it as the character's one reference
  image, replacing any prior one.
- Later chapters' vision pass is given the character registry (name + description +
  presumably the reference image inlined — see `getPrimaryReference`'s comment) and
  free-text identifies who's in each panel from that.
- **This is 100% LLM-vision-driven today — there is no embedding/vector matching
  anywhere in the codebase currently.** The CV pipeline in this doc would be new
  ground, not a replacement of existing infra (until/unless it's proven better).

## NPC handling (parked, but a recommendation)

Only build the embedding gallery from **enrolled named cast** (i.e. `characters` +
`character_references`, exactly what `castEnroll` already populates). Anything a
query face doesn't match above threshold is just "unmatched" — don't try to cluster
or track recurring-but-unnamed faces as a v1 feature. That's a separate, harder
open-set problem layered on top of a pipeline that isn't validated yet. Revisit once
steps 2-4 above are proven to work on named cast.

## Prototype plan — implemented in plain JS, no sidecar process

User constraint: everything runs as plain Node scripts, no Python process, no
sidecar. `better-sqlite3`, `sharp`, and `onnxruntime-node` are already project
dependencies, so a script under `cv-character-id/` resolves them from the repo
root `node_modules` with no separate install. `hysts/anime-face-detector` itself
is a PyTorch/mmdet model — not usable directly under this constraint. The face
detector and embedder stages are ONNX models run via `onnxruntime-node`, same
runtime this app's own YOLO panel detector already uses
(`main/ml/workers/yolo.worker.ts`) — reused, not reinvented (letterbox
preprocessing, YOLO-head box decode, NMS all ported into `geometry.js`).

Built so far (see [README.md](README.md) for usage):

1. **`exportData.js`** — reads `app.db` read-only via `better-sqlite3`, writes
   `manifest.json`: the gallery (character name/description + reference image
   path, resolved through `assets.relPath` + storage root) and the panel test
   set (bbox + parent chapter's raw image path). Tested against the real DB:
   10 characters, 1234 panels for `the-mafia-nanny-legacy`.
2. **`cropPanel.js`** — mirrors `panelCropBuffer`'s clamp logic via `sharp`.
3. **`geometry.js`** — pure, no I/O: box expansion (hair margin), cosine
   similarity, gallery matching, YOLO-head decode, NMS. Has its own
   assert-based self-check (`node geometry.js`), all passing.
4. **`onnxRunner.js` / `faceDetector.js` / `embedder.js`** — ONNX wrappers.
   **Not runnable yet** — no `.onnx` model files are included. See README's
   "Models" section for the exact contract each stage expects and what's
   still unresolved (detector source, embedder choice).
5. **`run.js`** — orchestrates all of the above into `results.jsonl`. Verified
   it fails fast with a clear error when the model files are missing, rather
   than doing anything silently wrong.

6. **`fetchModels.js` / `exportDetector.py`** — model acquisition, both one-time
   and offline. The first downloads CLIP into `resources/models/`; the second
   converts the YOLO `.pt` in a throwaway venv. Neither runs at app runtime.
7. **`embedder.check.js`** — asserts the embedding contract (512-d, unit norm,
   deterministic, a reference beats other characters' references) against the
   real gallery. Passing.

**Still open, blocking a real end-to-end run:**
- Run `exportDetector.py` against `~/Downloads/yolov8x6_animeface.pt` to produce
  `resources/models/anime-face-detector.onnx` (imgsz 1280; AGPL-3.0). Then
  `node run.js` goes end-to-end for the first time.
- ~~Get an embedding model~~ — **resolved**: `Xenova/clip-vit-base-patch32`'s
  `onnx/vision_model.onnx`, downloaded and verified. Note this is *general* CLIP,
  not anime-domain. The first measurement already shows the cost: different
  characters' references sit at 0.83–0.88 cosine, so identity separation is thin
  and `matchThreshold: 0.75` is meaningless as written. The Danbooru-trained
  candidates below stay on the table as the upgrade if separation proves too weak
  on real panels:
  `PrometheusProject/wd14_tagger_with_embeddings` (Danbooru-trained, unverified
  output shape) and `SmilingWolf/wd-vit-tagger-v3` (same base, needs a
  head-stripping re-export).
- **Caching**: user has decided against a flat-file/in-memory gallery cache —
  will move to `sqlite-vec` against the app's real `app.db` once the pipeline is
  validated, rather than `results.jsonl`. Not built yet; current `run.js` still
  re-embeds the gallery every run and writes `results.jsonl`, fine for this
  validation phase.
- **Evaluation**: needs a hand-labeled validation subset (panel/face -> character
  name) since nothing in the DB currently encodes that — build this before trusting
  any accuracy number out of the pipeline. Suggest a few hundred faces across 3-5
  of the 18 chapters, covering the recurring named cast.

## Open questions (unresolved — ask the user, don't assume)

1. **End goal**: replace/augment the real-time LLM character identification during
   pipeline runs, or an offline QA/analytics tool (e.g. auditing whether narration
   attributed dialogue to the right character)? Changes whether latency/cost of the
   CV pipeline matters at all.
2. Was "accuracy might not be up to mark" for a from-scratch YOLO face model based on
   an actual test, or just an instinct given the single-art-style dataset? No test
   has been run yet as of this doc.
3. **Embedding model choice narrowed, not finalized** — candidates found (see
   README "Models"): `PrometheusProject/wd14_tagger_with_embeddings` (Danbooru-domain,
   preferred if its output checks out), `SmilingWolf/wd-vit-tagger-v3` (same lineage,
   needs a head-stripping re-export), `ajaleksa/clip-onnx-models` (general CLIP,
   zero-conversion fallback). Waiting on the user to open these and confirm the
   Prometheus repo's actual output tensor before it's picked as final.
4. ~~Confirm the real `userData` path~~ — resolved: `/home/dineshwar/.config/my-nextron-app (development)/app.db` on this dev machine (app name is still the nextron scaffold default, `my-nextron-app` — not renamed in `package.json`). Hardcoded in `config.js`.
5. **`Fuyucchi/yolov8_animeface`'s AGPL-3.0 license** — fine for a local, unshipped
   prototype; needs a real decision before this model (or its weights) is ever
   bundled into the packaged app.

## Source material

The four-step cascade (YOLO panel -> face detector -> CLIP embedding -> vector
match/rerank) came from user-supplied research citing:
`hysts/anime-face-detector` (GitHub + HuggingFace model card) for step 2, and
general face-recognition-pipeline writeups for the overall shape (cosine similarity
match, voting ensemble across panels for a page-level tracking log) for step 4.
Concrete model candidates for steps 2-3 were researched afterward (see README
"Models") — `hysts/anime-face-detector` itself was ruled out in favor of
`Fuyucchi/yolov8_animeface` because it's mmdet-based and harder to get to ONNX
without a heavier conversion toolchain.
