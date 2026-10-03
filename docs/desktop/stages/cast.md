# Cast: castId and castResolve

The cast feature finds and names faces in every panel (`castId`, first stage, with a review stop) and later names the unnamed ones from the story prose (`castResolve`, last stage), so a recurring character keeps one identity across chapters. Part of the [pipeline](../pipeline.md); the ONNX runtimes are described in [ml-and-models](../ml-and-models.md).

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/cast/castIdentify.ts` | `castIdStage`, `groupChapterFaces`, cached-vector reuse. |
| `apps/desktop/main/features/cast/faceMatch.ts` | `loadGallery`, `detectAndEmbedFaces`, `nameFace`, `identifyPanel`, `MIN_GAP`. |
| `apps/desktop/main/features/cast/faceEmbedding.ts` | CLIP ViT-B/32 vision tower embeddings; `refreshSeriesEmbeddings` recomputes centroids. |
| `apps/desktop/main/features/cast/faceVector.ts` | Pure vector maths: mean/centre, `centroidOf`, `matchAgainstGallery`, `admissibleRefs`, `pickReferenceFaces`, `triageFace`. |
| `apps/desktop/main/features/cast/faceGroups.ts` | Pure average-linkage clustering of a chapter's unnamed faces. |
| `apps/desktop/main/features/cast/castResolve.ts` | `nameGroup` (the ONE naming path), `autoResolveChapter`, `castResolveStage`. |
| `apps/desktop/main/features/narration/enrollment/{resolveGroups,state,prompts}.ts` | The text-only model call that names groups. Lives under narration so cast never imports narration text; cast applies the decisions. |
| `apps/desktop/main/features/cast/castRegistry.ts` | `upsertCharacterFace`: crop a 512 square reference, upsert the member, alias handling. |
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

**Runs first, ahead of vision**, because it depends on nothing upstream (panels from chunking, gallery from earlier chapters) and going first lets vision and narration *consume* names rather than guess. It is the only stage in `REVIEW_AFTER`: the run pauses so a human can fix faces before vision/narration are told these names.

**Never fails the pipeline.** Identification is additive: an unreadable panel is logged and skipped; a missing model or empty gallery must not block narration.

Step by step:

1. `refreshSeriesEmbeddings(slug)` (cheap when current; embeds only references missing a vector, always recomputes every centroid because the corpus mean shifts). Errors are warnings.
2. `loadGallery(slug)` returns null unless there are **2+ members with centroids from the current `embeddingModel` and all centred against the same mean** (a gap needs a runner-up, and centroids from different means live in different spaces). No gallery is **not** a reason to skip: detection and embedding do not need one, only naming does. Returning early here used to deadlock new series (no detection -> no gallery -> forever; verified as six stages, 0 `panel_faces`, 0 cast).
3. `openChapter` decodes the raw image once; panels are processed with at most `CAST_PANEL_CONCURRENCY` (2) in flight (the detector holds its worker thread for the whole forward pass, so concurrency only overlaps crop/encode with inference).
4. Per panel: **reuse cached vectors** if rows exist for the panel and every row has the current `embeddingModel` (a re-run against a grown gallery then needs only the naming step: 123 s cold vs 27 s on an 85-panel chapter). Otherwise `detectAndEmbedFaces`: anime-face YOLO at `faceImgsz` 1280 (`faceConf` 0.5, `faceIou` 0.5), expand each box by `faceMargin` 0.28 (hair carries identity; measured better than 0.12), skip encoding under `minFacePx` 32 (kept as an unnamed box, never named), and encode all crops of the panel in one batched CLIP pass (8 crops cost a quarter of 8 singles).
5. Naming, `nameFace`: centre the vector against the gallery mean, cosine against each centroid, accept the top name only if **gap to the runner-up >= `MIN_GAP` (0.15)**. Not an absolute similarity: after centring, absolute cosine still barely separates identities but the gap does (measured over 42 hand-verified faces). Precision-biased: an unknown answer is cheap, a confidently wrong name poisons everything downstream. A cached row that already carries a name (a human's, or an earlier confident match) survives a re-run untouched.
6. `panelFacesRepo.replaceForPanel` writes the rows.
7. `groupChapterFaces`: cluster the chapter's *still-unnamed embedded* faces by **average-linkage agglomerative clustering in centred space** (`groupSim` 0.45; complete linkage is too strict for varied angles; the old greedy pass depended on panel order and chained A~B, B~C into A~C). Null embeddings are dropped; singleton groups are kept (size is the significance signal). Written with `faceGroupsRepo.replaceForChapter`. Never throws. Also reachable as `characters.groups.regroup` on cached vectors.

Known limitation (`ponytail` comment): a panel where the detector found nothing has no rows to check, so it is re-detected every run (19 of 85 panels; all of the 27 s re-run). A per-panel "detector ran" marker is the fix; inferring it from the chapter having any rows is unsafe because a cancelled run would look complete.

`triageFace`/`EXISTING_MIN_SCORE`/`NEW_MAX_SCORE` (existing / new / defer decision) are exported and documented from measurement but are only used by `apps/desktop/tools/evals`, not by the app flow.

## Naming groups: `nameGroup` (the one path)

Humans clicking (`groups.name`), the model on demand (`groups.autoResolve`) and the `castResolve` stage all land in `nameGroup(input, 'human' | 'model')`, so a model-written member is built exactly like a hand-written one and only `resolvedBy` differs.

1. Load the group's embedded faces and the gallery (mean falls back to the group's own mean when there is no gallery).
2. References are **admitted** by `admissibleRefs` (a face looks more like this identity than like any rival) and then **chosen for spread** by `pickReferenceFaces`: one face per panel, farthest-point sampling from the medoid, up to `REFS_PER_IDENTITY` (4). A known member is topped up, not re-enrolled. Rationale for the discriminative admission test: a fixed cosine floor (0.62) admitted 1 of 17 faces of a character; no absolute threshold works when the same person spans 1.00 down to -0.08.
3. Each pick is cut (shifted from panel-crop to raw-image space) and written by `upsertCharacterFace` with `mode: 'add'`.
4. Set `panel_faces.name` for every face in the group and `faceGroupsRepo.resolveAsNamed`.

`upsertCharacterFace` rules: automated writes default to `'replace'` (a wrong guess self-corrects) and human writes to `'add'`; an explicit `castMemberId` wins over name lookup; a known face called something new is recorded as an **alias** rather than forking a member (`findByNameOrAlias`); descriptions are only *filled*, never overwritten; the cached centroid, its mean and model tag are nulled and `refreshSeriesEmbeddings` runs best-effort (a missing encoder must not fail an enrolment).

## castResolve (narration's side step)

Not a stage of its own since 2026-10-01: it runs at the end of the narration stage (`pipeline/run.ts`), inside narration's per-series turn, and never fails it — a resolver error is logged and toasted, and tts/video carry on. What it did (a new character, a description filled, groups named or ignored) reaches the person as toasts via `ctx.onNotice` → the `notice` pipeline event → `useActiveRuns`. It runs `autoResolveChapter`:

- `resolveChapterGroups` (`features/narration/enrollment/resolveGroups.ts`): **one text-only call per chapter** on the `general` slot with thinking forced **off**, listing every unresolved group (its panels, solo panels where the prose refers to that one person unambiguously), the known cast, and per-panel narration, vision scene/dialogue and already-named faces. Only panels containing a group are included (accuracy falls as irrelevant state grows). Refuses with an error if no narration or vision text exists for those panels (it would return plausible invented names). Groups are decided *against each other* because co-presence (two groups in one panel are two people) is invisible to a per-group call.
- `reconcileDecisions` forces the answer onto the group list: a skipped group becomes `ignore`, duplicates are dropped, a `name` action without a name is an ignore. "Decide nothing" is the safe outcome (an unnamed group costs one rerun; a wrong name is permanent). A short answer is logged as a warning.
- In `castResolve.ts`: `isDescriptor(name)` rejects descriptors ("the doctor", "older man", "man in a yellow jacket", "NPC", "IGNORE"...) so they never become identities (they reached the live registry once and taught the naming model that descriptors are acceptable). Whether a name is new or known is decided by `findByNameOrAlias`, **never by the model**, which answered "attach" for every name against an empty registry. A guard failure leaves the group unresolved, not ignored.
- The prompt deliberately contains **no example answers** (an earlier draft leaked one chapter's answer key).

A chapter with no unresolved groups makes no model call.

## Config (`castConfig`, env-backed)

`CAST_FACE_IMGSZ` 1280, `CAST_FACE_CONF` 0.5, `CAST_FACE_IOU` 0.5, `CAST_FACE_MARGIN` 0.28, `CAST_GROUP_SIM` 0.45, `CAST_MIN_FACE_PX` 32, `CAST_PANEL_CONCURRENCY` 2, `CAST_EXECUTION_PROVIDERS` (default cuda -> webgpu -> cpu cascade, with runtime fallback to cpu), `CAST_ONNX_THREADS` (cores-2), `CAST_GPU_BREATH_MS` 150 (idle gap after each cast inference so the GPU that draws the desktop is handed back). `MIN_GAP` (0.15) and `REFS_PER_IDENTITY` (4) are code constants. See [configuration](../configuration.md).

## tRPC (`characters.*`)

CRUD: `list`, `get`, `create`, `update` (aliases replaced wholesale), `remove` (also un-names its faces so they can be regrouped), `removeAll`, `merge` (moves references, keeps loser name + aliases, renames faces), `descriptorCandidates` / `purgeDescriptors` (dry run first), `registryStats`. References: `addReference`, `listReferences`, `removeReference`, `refreshEmbeddings`, `createFromChapterBbox`. Faces: `identifyPanel`, `identifyChapter` (re-runs `castIdStage` alone), `assignDetectedFace` (click-to-correct, the only way to tag a face from the renderer now), `unassignDetectedFace` (label only). Groups (`characters.groups.*`): `list`, `staleCount`, `name`, `autoResolve`, `ignore`, `reopen`, `regroup`, `exportVectors`.

## What the user reviews in the UI

- Chapter workspace, Cast ID view (`FaceGroupsSection`, `FaceGroupCard`): unresolved groups with face thumbnails, the solo-panel narration/scene lines, co-present names; actions Name (pick existing or new), Ignore, Reopen, Auto-resolve, Regroup. Single-face groups are collapsed by default. Clicking a panel opens `PanelCard` with `FaceBoxOverlay` and `FaceTagMenu` (left-click a box to re-tag; even confident names can be wrong).
- Series Cast tab: `CharactersSection`, `CharacterCard` (references, aliases, merge, delete) and `RegistryHealthCard` (descriptor purge, refresh embeddings).
- After a face is re-tagged the chapter page shows a "Character names changed" notice with "Re-run from Cast ID".

## Gotchas

- Changing the encoder must change `embeddingModel()` (it is `face-embed@<remote version>` or the fixed dev string), or stale vectors silently produce plausible-but-wrong names. `modelVersion()` throws while the model is downloading instead of falling back.
- A centroid is only comparable against the exact mean it was computed with; any reference change invalidates every member's centroid, hence the unconditional recompute.
- `panels.updateBbox` deletes that panel's `panel_faces` (boxes and vectors describe the old crop), its `panel_bubbles`, and clears `bubbles_model` and `auto_trim_bbox`.
- castId also stores each panel's bubbles (`panel_bubbles`, `bubbles_model` null = not detected) and the auto video frame from `framing.ts` (`auto_trim_bbox`, null = not computed); see [data and storage](../data-and-storage.md).
- `castMaintenance.ts` still says "the next `castEnroll` run"; `castEnroll` no longer exists.
- Cast inference is serialized process-wide (`ml/inferenceQueue.ts`).
