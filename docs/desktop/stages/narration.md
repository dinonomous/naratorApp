# Narration

Turns vision facts into prose, assigns that prose to artwork, resolves names, and records chapter memory. It runs after vision in the [pipeline](../pipeline.md).

## Files and responsibilities

Paths below are relative to `apps/desktop/main/features/narration/`.

| Folder/file | Responsibility |
|---|---|
| `generation/narration.ts` | Stage orchestration, overlapping model calls, publication and name rerendering |
| `generation/phases.ts` | Independent prose and attribution calls, with strict output validation |
| `generation/batches.ts` | Batches meaningful facts while retaining text-only material |
| `generation/stylePreview.ts` | Unsaved preview using the same batching, budget and prompt builders |
| `memory/storyMemory.ts` | Chapter memory reads, generation, rebuilding and manual edits |
| `memory/context.ts` | Pure formatting for memory and character cards |
| `memory/prompt.ts` | Chapter-memory prompt and schema |
| `editing/refresh.ts` | Save one panel's text and regenerate its audio; text-only corrections |
| `editing/activity.ts` | Series ownership for manual edits and memory rebuilds; pipeline admission gate |
| `pacing/pacing.ts`, `pacing/config.ts` | Delivery math and calibrated defaults, consumed by TTS |
| `prompts/` | Prose contract, house style, person policy, continuity and attribution messages |
| `prompts/personality/` | Built-in voices and their sampling settings |
| `enrollment/` | Cast-resolution evidence, prompt and decision validation |
| `tags.ts` | Pure entity-template parsing and rendering, shared by generation and consumers |
| `router.ts` | tRPC inputs and dispatch |

Repositories under `main/shared/db/repository/` own persistence. `narrationResults.ts` publishes narration and tags together and invalidates audio when text changes. `chapterSummaries.ts` publishes complete chapter-memory snapshots. These functions run under plain Node in the database checks.

## Generation

1. Require vision results for every panel. Missing vision is an error, not an empty successful stage.
2. Batch meaningful facts with a target of `config.narrationBatchSize` (20). Text-only facts stay with adjacent artwork, including long leading/trailing sequences. They are not offered as video clips. A chapter containing story text but no eligible artwork is rejected explicitly.
3. Build prose messages from the contract, selected style/person, series context, earlier chapter memory, character cards, lookback facts and the current batch. Memory that is constant during a run is loaded once.
4. Generate prose and normalize TTS-hostile markup once. Empty generation fails. Repeated sentences and names are not silently deleted.
5. Attribute numbered prose segments to panels. The model supplies one decision per eligible panel: a segment range, emotion and intensity. A `0/0` range explicitly cuts a panel. The model does not rewrite prose.
6. Validate known unique panel IDs, integer bounds, ordered contiguous ranges, complete panel decisions and exactly-once segment coverage. Emotion must be in `EMOTIONS`; intensity must be 0–1. Invalid output fails before publication. There is no guessing of units or automatic reassignment of missing text.
7. Publish narration and entity tags in one transaction, deleting obsolete audio rows. A failed publication restores the previous state.
8. The pipeline runs cast resolution and chapter memory after narration. Incomplete cast answers leave identities unresolved rather than converting omissions into explicit ignores.

Attribution for batch N can overlap prose generation for N+1. These are ordinary async functions with injected model dependencies, not state graphs. Pending rejections are observed immediately and propagated when collected. Logging never decides success or failure.

`NARRATION_WORDS_PER_PANEL` (default 13) is passed to both production and preview. It is an editorial target, not a guaranteed duration or hard cutoff. Actual and target word counts are logged; prose is not truncated to meet a number.

## Identity and memory

Vision identifies unnamed faces with chapter-local `#N` labels. Narration uses `{#3|the scarred man}`, then `{#3}`; a person without a face group can use `{n1|...}`. Templates retain these identities while rendered text uses decided names or descriptions. Narration previews render templates directly; only bare vision text uses bare-tag normalization.

Name rerendering invalidates affected audio metadata and creates pending TTS/video work in the same transaction. The TTS cache cannot treat the old WAV as current without matching metadata. Synthesis checks the current narration before publishing bytes and metadata, so an obsolete result cannot become current after a text edit.

Memory is chapter-scoped: earlier chapters supply summary/line/thread snapshots and character notes. The end-of-chapter memory call owns thread tracking; attribution has no second thread tracker. A new memory snapshot replaces the summary, line, threads and the complete set of that chapter's note changes atomically. Omitted notes remove obsolete changes from an earlier run.

**Regenerating a chapter's memory replaces manual edits stored at that chapter too.** Manual edits are not a separate override layer. Earlier and later chapter rows are not deleted by that replacement.

Rebuilding processes chapters oldest first under a series reservation. It uses a series-level narration job, supports `narration.memory.cancelRebuild`, and retains terminal status with attempted (`done`), total, failed and unattempted chapters. It stops at the first failed chapter instead of building later memory on a mixed snapshot. Pipeline starts and conflicting manual edits are refused while rebuilding.

## Panel editing

`narration.refreshPanel` reserves the series, saves the edited text with pending TTS/video work, and regenerates only the edited panel. If synthesis fails, the text remains saved, the TTS job records failure, and the error states that distinction. Retry policy belongs to the TTS transport/engine; there is no second blanket retry loop in narration.

A panel edit cannot mark an already-incomplete chapter's entire TTS stage done. Video rendering remains a separate action. Marking a panel text-only replaces its narration with an empty row; turning the flag off does not restore deleted narration.

## Styles and pacing

| Mode | Default narrative person | Temperature / topK / topP |
|---|---|---|
| Ghost | third | 0.75 / 40 / 0.90 |
| Herald | third | 0.80 / 50 / 0.92 |
| Witness (default) | interior peaks | 0.87 / 65 / 0.95 |
| Descent | third | 0.82 / 50 / 0.90 |
| Riot | third | 0.95 / 80 / 0.97 |

Custom styles use the default sampling and may omit the house style. The selected person block owns grammatical person; individual styles do not override it. The general model's configured thinking setting is respected by cast resolution.

TTS derives speed, tension and pause from the current voice profile. Narration does not duplicate that computation or persist stale derived values. `EMOTIONS` and calibrated defaults remain in `pacing/config.ts`; numerical calibration is domain data, not a repair for malformed model output.

## Checks and limits

- `graph.check.ts`: the independent phases, strict attribution, cancellation and text-only batching.
- `narration.check.ts`: schemas, pacing, styles, prompt assembly and word-budget propagation.
- `nameTags.check.ts`, `resolveGroups.check.ts`: rendering and complete identity decisions.
- `narrationActivity.check.ts`: exclusive ownership and release after failures.
- `db.check.ts`: rollback, stale-audio invalidation, edit scheduling and memory replacement against SQLite.
- `storyMemory.check.ts`: temporal context formatting.

These checks do not establish subjective narration quality. Voice changes still need evaluation on representative chapters. Entity identity across batches remains model-assisted; there is no new entity-resolution framework in this refactor. Very long text-only runs can enlarge a batch to keep all story facts with artwork.
