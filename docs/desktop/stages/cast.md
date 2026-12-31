# Cast: castId and castResolve

The cast feature finds and names faces in every panel (`castId`, first stage, with a review stop) and later names the unnamed ones from the story prose (`castResolve`, last stage), so a recurring character keeps one identity across chapters. Part of the [pipeline](../pipeline.md); the ONNX runtimes are described in [ml-and-models](../ml-and-models.md).

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/cast/castIdentify.ts` | `castIdStage`, `groupChapterFaces`, the chapter check, consensus naming, cached-vector reuse, the text-only verdict and the auto frame. |
| `apps/desktop/main/features/cast/faceIndex.ts` | The series' face index, held in memory: `loadGallery` (with hub scores, for naming) and `loadRankingGallery` (without, for the tag picker). Rebuilt only when `faceDataVersion` (`shared/db/repository/faceData.ts`) moves, which every write to the face tables bumps. Raising Villains: 5,195 faces build in ~95 ms; hub scores ~1.7 s, once per change and only when naming asks. |
| `apps/desktop/main/features/cast/faceMatch.ts` | `detectPanel`, `detectAndEmbedFaces`, `nameFace`, `chapterCheck`, `operatingPoint`, `identifyPanel`, `MIN_GAP`. |
| `apps/desktop/main/features/cast/faceEmbedding.ts` | Face encoder embeddings (CLIP ViT-B/32, or a fine-tune); `embeddingModel` tag; `refreshSeriesEmbeddings` re-encodes stale faces and recomputes centroids. |
| `apps/desktop/main/features/cast/faceVector.ts` | Pure vector maths: mean/centre, `centroidWithScale`, `matchAgainstGallery`, `knnVote`, `withHubScores` (CSLS), `passesChapterCheck`, `consensusName`, `admissibleRefs`, `pickReferenceFaces`, `triageFace`. |
| `apps/desktop/main/features/cast/faceGroups.ts` | Pure average-linkage clustering of a chapter's unnamed faces, with the same-panel cannot-link. |
| `apps/desktop/main/features/cast/framing.ts`, `framingPresets.ts` | castId's auto video frame (a scored crop search, no model), used where the frame model wrote nothing. |
| `apps/desktop/main/features/labelling/speakers.ts` | Pure: matches hand-made speaker labels onto today's boxes. Dev builds only (see below). |
| `apps/desktop/main/shared/media/textOnlyPanel.ts` | `isTextOnlyPanel`: the one rule for "this panel is only lettering". |
| `apps/desktop/main/features/cast/castResolve.ts` | `nameGroup` (the ONE naming path), `autoResolveChapter`, `castResolveStage`. |
| `apps/desktop/main/features/narration/enrollment/{resolveGroups,state,prompts}.ts` | The text-only model call that names groups. Lives under narration so cast never imports narration text; cast applies the decisions. |
| `apps/desktop/main/features/cast/castRegistry.ts` | `upsertCharacterFace`: cut the face from the chapter image (`openChapterImage`), encode a 512 square reference (`faceReference.ts`), upsert the member, alias handling. |
| `apps/desktop/main/features/cast/castMaintenance.ts` | `mergeCastMembers`, `purgeDescriptorMembers`. |
| `apps/desktop/main/features/cast/prompts.ts` | `isDescriptor`: the guard on what may become an identity. |
| `apps/desktop/main/features/cast/router.ts` | tRPC `characters.*` and `characters.groups.*`. |
| `apps/desktop/main/features/cast/exportVectors.ts` | Dev tool: dump face vectors for offline evals. |
| `apps/desktop/main/ml/workers/facebubble.worker.ts`, `clip.worker.ts` | Face + speech-bubble detector (RF-DETR, `ml/facebubble.ts`) and CLIP encoder. |
| `apps/desktop/main/shared/db/repository/{castMembers,panelFaces,faceGroups}.ts` | Persistence. |

## Concepts

- **`cast_members`** (per series) with **`cast_member_refs`** (reference face crops as assets, each with an embedding blob). A member has a cached `centroid`, the `centroidMean` it was centred against, and the `embeddingModel` tag; aliases are JSON.
- **`panel_faces`**: one row per detected face per panel, box in the *panel crop's own pixel space*, `name` (null = unnamed), `best`, `gap`, `detectConf`, `embedding` blob, `embeddingModel`.
- **`face_groups`**: a chapter's unnamed faces clustered into identities. Status `unresolved | named | ignored`, `resolvedBy human | model`, `castMemberId`, `simThreshold`, `embeddingModel`.

## castId stage (`castIdStage`)

**Runs first, ahead of vision**, because it depends on nothing upstream (panels from chunking, gallery from earlier chapters) and going first lets vision and narration *consume* names rather than guess. It is one of the two stages in `REVIEW_AFTER` (with vision): the run pauses so a human can fix faces before vision/narration are told these names.

**Never fails the pipeline.** Identification is additive: an unreadable panel is logged and skipped; a missing model or empty gallery must not block narration.

Step by step:

1. `refreshSeriesEmbeddings(slug)` (cheap when current; embeds only references missing a vector, always recomputes every centroid because the corpus mean shifts). Errors are warnings.
2. `loadGallery(slug)` (from the face index, `faceIndex.ts`, built once per change to the face data) returns null unless there are **2+ members with centroids from the current `embeddingModel` and all centred against the same mean** (a gap needs a runner-up, and centroids from different means live in different spaces). No gallery is **not** a reason to skip: detection and embedding do not need one, only naming does. Returning early here used to deadlock new series (no detection -> no gallery -> forever; verified as six stages, 0 `panel_faces`, 0 cast).
3. `openChapter` opens the chapter's region reader (strips are decoded through a bounded shared cache, not the whole chapter at once); panels are processed with at most `CAST_PANEL_CONCURRENCY` (2) in flight (the detector holds its worker thread for the whole forward pass, so concurrency only overlaps crop/encode with inference).
4. Per panel: **reuse cached vectors** if rows exist for the panel and every row has the current `embeddingModel` (a re-run against a grown gallery then needs only the naming step: 123 s cold vs 27 s on an 85-panel chapter). Otherwise `detectAndEmbedFaces`: the facebubble detector (RF-DETR 768: faces, speech bubbles and free text in one pass), expand each face box by `faceMargin` 0.20 on top of the model's own face expansion, skip encoding under `minFacePx` 32 (kept as an unnamed box, never named), and encode all crops of the panel in one batched CLIP pass (8 crops cost a quarter of 8 singles).
5. Naming, `nameFace` → `decideName`: centre the vector against the gallery mean; a **k-NN vote** (`KNN_K` 10, `KNN_MIN_SHARE` 0.9) over every face that already says who it is (named faces, references, ignored faces voting "nobody"), falling back to the centroid **gap rule** (`MIN_GAP`, from `operatingPoint()`). The vote ranks neighbours by **CSLS** (`2·sim − hub`, `withHubScores`): in a long series the most-drawn characters own hundreds of faces in every pose, so every newcomer's nearest named faces were theirs (Raising Villains: two leads took 61 of 124 faces a person had to unassign). Precision-biased: an unknown answer is cheap, a confidently wrong name poisons everything downstream. A cached row that already carries a name (a human's, or an earlier confident match) survives a re-run untouched.
6. `panelFacesRepo.replaceForPanel` writes the rows, and the panel's bubble and free-text boxes go to `panel_bubbles` (`bubbles_model` = the detector tag; null = not detected).
7. **Text-only verdict** (`panels.text_only`, null = not decided): a panel with no face and some text is checked with `isTextOnlyPanel` (no text-free band big enough to hold a drawing, or everything outside the boxes is one flat colour). Vision reads such a panel with OCR and it never becomes a clip ([vision](./vision.md#text-only-panels)).
8. **Auto frame** where `autoTrimBbox` is still null (the frame model did not run): `framing.ts`'s scored crop search over faces and bubbles, always a preset ratio (`keepMin` 0) unless no preset holds the faces; panel borders are found even behind a bubble; the winner is slid so no edge runs through a bubble. A text-only panel gets the full panel.
9. **Chapter check** (`uncheckNewNames`), once every face of the chapter is encoded: a name *this run* gave is withdrawn when the face looks more like its own chapter-mates than like the person it was named (`passesChapterCheck`, `CHAPTER_SLACK` 0.15). That is the newcomer the vote had to call somebody it knew. A human's name or an earlier run's is never touched.
10. `groupChapterFaces`: first **consensus naming** (`nameByConsensus`): cluster the chapter's faces, and where 70% of a cluster's named faces agree and they are at least half of it (`CONSENSUS_AGREE`, `CONSENSUS_VOUCH`), name the rest of the cluster (skipping ignored groups and names a person rejected for that face). Then cluster the *still-unnamed embedded* faces by **average-linkage agglomerative clustering in centred space** (`groupSim` from `operatingPoint()`; complete linkage is too strict for varied angles). **Two faces in one panel are two people** and are never merged (pair precision 96.4 → 97.9 on True Beauty, no recall lost). Null embeddings are dropped; singleton groups are kept (size is the significance signal). Written with `faceGroupsRepo.replaceForChapter`. Never throws. Also reachable as `characters.groups.regroup` on cached vectors.

**Encoder swaps.** `operatingPoint()` returns the naming gap and grouping cut for the encoder whose vectors are loaded (matched by the vectors' tag): stock CLIP 0.40 / 0.40, the fine-tuned arc-1.0 0.30 / 0.20 (plans 16, 17). `refreshSeriesEmbeddings` re-encodes stored panel faces whose tag differs, in place (same boxes, names, groups and rejections), and re-embeds the references when any centroid came from another encoder. The pool only ever holds vectors of the loaded encoder.

`triageFace`/`EXISTING_MIN_SCORE`/`NEW_MAX_SCORE` (existing / new / defer decision) are exported and documented from measurement but are only used by `apps/desktop/tools/evals`, not by the app flow.

## Naming groups: `nameGroup` (the one path)

Humans clicking (`groups.name`), the model on demand (`groups.autoResolve`), the `castResolve` stage and an answered name question (`chapterTags.answer`) all land in `nameGroup(input, 'human' | 'model')`, so a model-written member is built exactly like a hand-written one and only `resolvedBy` differs.

1. Load the group's embedded faces and the gallery (mean falls back to the group's own mean when there is no gallery).
2. References are **admitted** by `admissibleRefs` (a face looks more like this identity than like any rival) and then **chosen for spread** by `pickReferenceFaces`: one face per panel, farthest-point sampling from the medoid, up to `REFS_PER_IDENTITY` (4). A known member is topped up, not re-enrolled. Rationale for the discriminative admission test: a fixed cosine floor (0.62) admitted 1 of 17 faces of a character; no absolute threshold works when the same person spans 1.00 down to -0.08.
3. Each pick is cut (shifted from panel-crop to raw-image space) and written by `upsertCharacterFace` with `mode: 'add'`.
4. Set `panel_faces.name` for every face in the group and `faceGroupsRepo.resolveAsNamed`. A click in the Cast ID view also updates the group's chapter name tag and re-renders the narration (`syncGroupTag`).

`upsertCharacterFace` rules: automated writes default to `'replace'` (a wrong guess self-corrects) and human writes to `'add'`; an explicit `castMemberId` wins over name lookup; a known face called something new is recorded as an **alias** rather than forking a member (`findByNameOrAlias`); descriptions are only *filled*, never overwritten; the cached centroid, its mean and model tag are nulled and `refreshSeriesEmbeddings` runs best-effort (a missing encoder must not fail an enrolment).

## castResolve (narration's side step)

Not a stage of its own since 2026-10-01: it runs at the end of the narration stage (`pipeline/run.ts`), inside narration's per-series turn, and never fails it — a resolver error is logged and toasted, and tts/video carry on. What it did (a new character, a description filled, groups named or ignored) reaches the person as toasts via `ctx.onNotice` → the `notice` pipeline event → `useActiveRuns`. It runs `autoResolveChapter`:

- `resolveChapterGroups` (`features/narration/enrollment/resolveGroups.ts`): **one text-only call per chapter** on the `general` slot with thinking forced **off**, listing every unresolved group by its **tag** (`#3`, the label vision wrote and the narrator used as `{#3|…}`) plus the narrator's **extra tags** (`n1`…: people it tagged who have no face group) (its panels, solo panels where the prose refers to that one person unambiguously), the known cast, and per-panel narration, vision scene/dialogue and already-named faces. Only panels containing a group are included (accuracy falls as irrelevant state grows). Refuses with an error if no narration or vision text exists for those panels (it would return plausible invented names). Groups are decided *against each other* because co-presence (two groups in one panel are two people) is invisible to a per-group call.
- Each tag gets one action: `name`, `ignore`, or `ask` with 2–4 candidate names, for when the story names the person but it is unclear which name is theirs. An `ask` becomes a **name question** (`chapter_tags.status = 'question'`) and the run pauses after narration until a person answers it in the Narration view; an `ask` whose candidates are all descriptors is an ignore. Every decision is written to `chapter_tags`, and the chapter's text is re-rendered ([narration](./narration.md#name-tags-plan-18)).
- `reconcileDecisions` forces the answer onto the tag list: a skipped tag becomes `ignore`, duplicates are dropped, a `name` action without a name is an ignore. "Decide nothing" is the safe outcome (an unnamed group costs one rerun; a wrong name is permanent). A short answer is logged as a warning.
- In `castResolve.ts`: `isDescriptor(name)` rejects descriptors ("the doctor", "older man", "man in a yellow jacket", "NPC", "IGNORE"...) so they never become identities (they reached the live registry once and taught the naming model that descriptors are acceptable). Whether a name is new or known is decided by `findByNameOrAlias`, **never by the model**, which answered "attach" for every name against an empty registry. A guard failure leaves the group unresolved, not ignored.
- The prompt deliberately contains **no example answers** (an earlier draft leaked one chapter's answer key).

A chapter with no unresolved groups and no extra tags makes no model call. An extra tag that is named only names this chapter's text; it enrols nobody.

## Config (`castConfig`, env-backed)

`CAST_FACE_MARGIN` 0.20, `CAST_GROUP_SIM` 0.40 (stock encoder), `CAST_MIN_FACE_PX` 32, `CAST_PANEL_CONCURRENCY` 2, `CAST_EXECUTION_PROVIDERS` (default cuda -> webgpu -> cpu cascade, with runtime fallback to cpu), `CAST_ONNX_THREADS` (half the logical CPUs). The idle gap after each inference, so the GPU that draws the desktop is handed back, is Settings → Performance's (150 ms on Balanced). `MIN_GAP` (0.40), the fine-tuned operating point, `KNN_*`, `HUB_*`, `CHAPTER_SLACK`, `CONSENSUS_*` and `REFS_PER_IDENTITY` (4) are code constants. `castConfig.framing` holds the auto-frame weights. See [configuration](../configuration.md).

## tRPC (`characters.*`)

CRUD: `list`, `get`, `create`, `update` (aliases replaced wholesale), `remove` (also un-names its faces so they can be regrouped), `removeAll`, `merge` (moves references, keeps loser name + aliases, renames faces), `descriptorCandidates` / `purgeDescriptors` (dry run first), `registryStats`. References: `addReference`, `listReferences`, `removeReference`, `refreshEmbeddings`, `createFromChapterBbox`. Faces: `identifyPanel`, `identifyChapter` (re-runs `castIdStage` alone), `assignDetectedFace` (click-to-correct, the only way to tag a face from the renderer now), `unassignDetectedFace` (label only). Groups (`characters.groups.*`): `list`, `staleCount`, `name`, `autoResolve`, `ignore`, `reopen`, `regroup`, `exportVectors`.

## What the user reviews in the UI

- Chapter workspace, Cast ID view (`FaceGroupsSection`, `FaceGroupCard`): unresolved groups with face thumbnails, the solo-panel narration/scene lines, co-present names; actions Name (pick existing or new), Ignore, Reopen, Auto-resolve, Regroup. Single-face groups are collapsed by default. Clicking a panel opens `PanelCard` with `FaceBoxOverlay` and `FaceTagMenu` (left-click a box to re-tag; even confident names can be wrong).
- **Label speakers** (All-panels tab): click a bubble, then the face that speaks it, to build training data for a speaker model (`speaker_labels`, docs/training/speaker-assignment.md). **Check text** (same tab): drop wrong free-text boxes, draw missed ones, mark text-only panels (`text_reviews`/`text_labels`, plan 29). **Dev builds only**, both: the UI is `renderer/components/dev/` (`DEV_TOOLS` compiles it out of the packaged renderer) and every `labelling.*` route refuses when packaged.
- Series Cast tab: `CharactersSection`, `CharacterCard` (references, aliases, merge, delete) and `RegistryHealthCard` (descriptor purge, refresh embeddings, which also re-encodes stale panel faces).
- After a face is re-tagged the chapter page shows a "Character names changed" notice with "Re-run from Cast ID".

## Gotchas

- Changing the encoder must change `embeddingModel()` (it is `face-embed@<remote version>`, or in dev the fixed stock string / `face-embed@dev-<sha256>`), or stale vectors silently produce plausible-but-wrong names. Add a published fine-tune's tag to `FINE_TUNED_TAGS` so it gets its own operating point. `modelVersion()` throws while the model is downloading instead of falling back.
- A centroid is only comparable against the exact mean it was computed with; any reference change invalidates every member's centroid, hence the unconditional recompute.
- `panels.updateBbox` deletes that panel's `panel_faces` (boxes and vectors describe the old crop), its `panel_bubbles` and speaker labels, and clears `bubbles_model`, `text_only` and `auto_trim_bbox` (then the frame model re-frames it).
- castId also stores each panel's bubbles (`panel_bubbles`, `bubbles_model` null = not detected) and the auto video frame from `framing.ts` (`auto_trim_bbox`, null = not computed); see [data and storage](../data-and-storage.md).
- GPU inference is serialized process-wide (`ml/inferenceQueue.ts`, `runGpuInference`).
