# Narration implementation audit — 2026-11-14

Scope: all 25 files in `apps/desktop/main/features/narration/`. External callers, repositories, TTS, pipeline and checks were inspected only to establish the consequences of narration's implementation. This is an audit, not an implementation change. Existing source-provider changes were left alone.

## Verdict

The feature has useful foundations, but it is not yet robust against incorrect model output or partial updates. The most serious problems are silent loss of prose, missing model decisions converted into durable ignores, stale memory on reruns, and inconsistent invalidation after text changes. These matter more than formatting or file size.

There is also patch-driven design: warning messages serve as an error channel, range repair guesses content placement, intensity repair guesses units, and text cleanup removes repeated words without knowing their meaning. More prompt instructions will not fix those contracts.

P1 means content correctness or persisted-state integrity should be addressed first. P2 means a substantive reliability or maintainability problem. Evidence marked “reproduced” was run locally against the compiled code with stubbed model responses; “traced” means the consequence follows from inspected call paths, not a live failure observed in the user's data.

## Findings and recommended fixes

### 1. P1 — Attribution can lose prose and still report success

**Location:** `graph.ts:99`, `graph.ts:122`, `graph.ts:201`, `prompts/narration.ts:24`; publication in `narration.ts:345`.

**Reproduced:** For the draft `The door opens. The guard falls.`, all-zero assignments and unknown-panel-only assignments return zero chunks and zero warnings. Two disjoint ranges assigned to the same panel return only `The guard falls.` because the second `Map.set` replaces the first. Fractional endpoints pass the schema and can also produce zero chunks.

The stage's lost-batch check only observes logger warnings. These responses pass it, and chapter replacement can publish incomplete or empty narration while deleting the prior narration and associated audio rows.

**Fix:** Introduce one validated attribution result at the model boundary: integer indices, unique known panel IDs, legal bounds, ordered ranges, and exactly-once coverage of every source segment for a nonempty draft. Validate before building a map or changing anything. An invalid response should produce a typed validation failure; if a bounded correction attempt is used, it must satisfy the same validator. Preserve the prior chapter when validation fails. An intentional silent batch needs an explicit domain outcome rather than an indistinguishable empty string.

**Tests:** Unknown IDs, duplicate IDs, fractions, inverted/out-of-bounds ranges, all-zero assignments, empty drafts, and whole-draft conservation. Verify failure leaves existing narration/audio untouched.

### 2. P1 — An omitted cast decision becomes a durable “ignore”

**Location:** `enrollment/state.ts:108`, especially line 135; `enrollment/resolveGroups.ts:111`.

**Reproduced:** An empty decisions list for an expected `#1` becomes `{action: 'ignore', evidence: 'no decision returned'}`. The downstream cast resolver marks such face groups ignored and tags nameless. A missing or truncated answer is therefore treated as affirmative story evidence. The warning checks raw array length, so duplicate or unknown entries can conceal incomplete coverage too.

**Fix:** Distinguish unresolved/invalid output from an explicit ignore. Validate exact expected-tag coverage and unique tags before applying decisions. Preserve unresolved state for missing decisions and surface the incomplete operation; retry only the unresolved work if desired. Use a discriminated output schema for name/ask/ignore so required fields are structural, not comments.

**Tests:** Missing, duplicate, unknown and conflicting decisions; confirm none silently mark an unresolved group ignored. Current tests that expect missing decisions to become ignores need to change.

### 3. P1 — Memory reruns retain notes the new result no longer contains

**Location:** `storyMemory.ts:119`–`139`; checked against `shared/db/repository/characterNotes.ts`.

**Traced:** A run writes a character note at chapter N. On a rerun, the model omits that character, or returns the same note as N−1. The loop skips the write, but the old N note remains. `notesAsOf` subsequently returns that obsolete note. Characters removed from the chapter can retain their old N notes too. This contradicts the promise that rerunning replaces this chapter's memory.

The summary, line, threads and each note are also written in separate transactions. Failure midway can leave mixed generations of memory.

**Fix:** Publish a complete chapter-memory result through one repository transaction: replace summary, line, thread snapshot, and the entire set of generated character-note changes for that chapter. Define whether human edits are separate overrides before deleting generated notes. Validate and prepare everything before publication.

**Tests:** Rerun omits a formerly changed character, returns the previous chapter's note, removes a character from the chapter, or fails during publication. Verify no obsolete generated notes and no partial snapshot survive.

### 4. P1 — Name rerendering can leave old spoken names in audio

**Location:** `narration.ts:397`; checked against `narrationResults.updateTexts`, `cast/castResolve.ts:syncGroupTag`, and `tts/ttsSynth.ts:ensurePanelAudioWithStatus`.

**Traced:** Rerendering changes text in place without invalidating its audio. The audio cache checks WAV presence and voice profile, not text revision. The chapter-question route separately schedules TTS, but group-name synchronization calls the same renderer without that scheduling. Even scheduling a future stage does not invalidate immediate audio preview.

**Fix:** Make text revision and downstream invalidation part of the same narration update operation, regardless of caller. Audio validity must include the narration content/revision, not just voice settings. Return affected panels so callers can schedule rendering, while correctness of the stored state stays centralized.

**Tests:** Rename through both question answering and Cast ID, then request audio without restarting. The old name must not be served. Check failed synthesis cannot resurrect old audio as current.

### 5. P2 — Logger warnings are a hidden control-flow protocol

**Location:** `graph.ts:180`, `graph.ts:218`, `narration.ts:163`–`188`.

**Traced:** Graph nodes catch failures and return empty results. The caller discovers failure by intercepting `logger.warn` and later parsing its message. A diagnostic warning can become fatal, and a failure without a warning becomes success. Comments and graph tests describe “degrade to empty,” while the stage actually intends to fail without saving.

**Fix:** Return a small discriminated success/failure result or throw a typed batch error. Keep logging observational. When overlapping narration and attribution, observe pending promises immediately and collect their results explicitly; the scheduler should own cancellation and failure policy. Keep the useful concurrency without the warning-message coupling.

**Tests:** Swapping or disabling the logger must not change behavior. Verify a failed concurrent phase cannot publish, leak an unhandled rejection, or leave an unobserved task.

### 6. P2 — Text-only facts can disappear at batch boundaries

**Location:** `narration.ts:245`; `prompts/continuity.ts:DEFAULT_LOOKBACK`.

**Traced:** A 20-panel batch with meaningful text-only panels but no assignable artwork is skipped entirely. Its dialogue is not added to the spoken context. The next batch gets at most five preceding panels; earlier facts in the skipped batch are no longer presented as current source material. A trailing text-only batch gets no later opportunity at all. The local comment says these facts are heard by the narrator, but this branch bypasses narration.

**Fix:** Separate fact consumption from artwork assignment. Build narration units that carry all meaningful facts and attach text-only material to an adjacent eligible artwork unit according to an explicit policy. For an entirely text-only chapter, report a specific unsupported/no-artwork result rather than silently succeed. Do not solve this by merely increasing the lookback constant.

**Tests:** Leading, middle, and trailing text-only batches longer than the lookback window; all-text-only chapters; ensure every meaningful fact reaches a narration unit.

### 7. P2 — Manual edits have an incomplete failure and concurrency lifecycle

**Location:** `narrationRefresh.ts:36`–`85`.

**Traced:** The new narration replaces the previous row and removes its audio before synthesis starts. If all attempts fail, the API throws after the edit was already committed, and the video-pending job is never created. The initial edit gate checks existing pipeline runs but does not reserve the chapter during asynchronous synthesis. Two edits, or an edit followed by a newly started run, can overlap. Both synthesis calls target the same panel WAV.

**Fix:** Choose and implement one explicit edit contract. Either commit the text together with pending/failed audio and stale-video state, or synthesize a candidate before an atomic revision-checked publication. Use the existing job/locking infrastructure to serialize conflicting chapter/panel work and reject obsolete synthesis results. Do not hold a database transaction open across model/network calls. Apply retry policy at the transport/engine boundary, where permanent failures and cancellation can be distinguished.

**Tests:** Permanent TTS failure, cancellation, two rapid edits completing out of order, and a pipeline start during an edit. The UI/API must accurately report whether the text was saved.

### 8. P2 — Rebuild has neither shared ownership nor an accurate terminal result

**Location:** `storyMemory.ts:161`–`202`; callers in `router.ts` and MCP `actions.ts`.

**Traced:** The module-global flag prevents only another rebuild. It does not participate in pipeline ownership, and the feature is already exposed beyond the tab through MCP despite the comment treating that as a future trigger for locking. Hand edits and narration can interleave with rebuild writes. Cancellation is not threaded into the rebuild. After two failures it stops, but returns the total eligible chapter count without identifying the unattempted tail, then clears the status.

**Fix:** Run rebuilding as an existing managed job with series-level ownership shared by conflicting operations, cancellation, and a retained terminal result. Report attempted, succeeded, failed and unattempted chapters explicitly. Treat provider/authentication failures by error class rather than inferring them from “two failures.” Use the atomic memory publication from finding 3.

**Tests:** Concurrent rebuild/run/edit, cancellation, provider failure, and stopping before the last chapter; status must remain accurate after completion.

### 9. P2 — Style preview corrupts already-braced tags

**Location:** `stylePreview.ts:67`, `tags.ts:88`.

**Reproduced:** Rendering `{#1|the mage} opens the door.` through `renderBareTags` with the name Alan yields `Alan|the mage opens the door.` The function wraps the `#1` inside an existing tag, creating nested braces. Narration is explicitly instructed to produce those existing tags, so preview is using the wrong representation boundary.

**Fix:** Render narrator output as narration templates through `renderTags`. Keep vision's bare-tag normalization at the vision-input boundary. If mixed input is deliberately supported, parse existing spans once and normalize only plain-text spans; do not stack another global replacement onto this path.

**Tests:** Braced tags with descriptions, bare tags, repeated mentions, `n1`, resolved/unresolved tags and mixed inputs if supported.

### 10. P2 — Repetition repair deletes meaning without provenance

**Location:** `prompts/narration.ts:90`, `narration.ts:75`, `tags.ts:80`.

**Reproduced:** With prior speech `Stay with me. She does not answer.`, the next batch `Stay with me. He begs again.` loses its first sentence. The code cannot distinguish an actual repeated plea from accidentally repeated generation. Name rendering also collapses `{#1}, Alan! Listen!` into `Alan! Listen!`, deleting a potentially intentional repetition.

`finalizeChunks` also blanks repeated consecutive lines and silently overwrites duplicate panel entries. Such repairs can conceal invalid upstream results.

**Fix:** Make generation units refer to explicit source fact ranges and keep context-only facts distinguishable from new material. Detect suspect duplication and validate/review the affected unit instead of silently deleting prose by text equality. Render entity mentions structurally; remove the blanket repeated-name rewrite. Reject duplicate panel publication unless an explicit replacement operation authorizes it.

**Tests:** Repeated dialogue, deliberate callbacks, stuttering/vocatives, legitimate identical beats on different panels, and true accidental overlap. Preserving intentional repetition is part of correctness.

### 11. P2 — Intensity normalization guesses units and is discontinuous

**Location:** `graph.ts:78`, `prompts/narration.ts:40`.

**Reproduced:** `1` remains `1`, while `1.01` becomes `0.101`. A slightly above-maximum answer becomes a low-intensity delivery. The schema accepts unconstrained numbers, then a rule based on one observed model response guesses that some values use a ten-point scale.

**Fix:** Define one unit at the output contract: bounded 0–1 intensity, or an explicit ordinal delivery level mapped once to calibrated values. Reject/correct invalid values at the boundary. If a provider truly uses another unit, declare and convert that provider's scale explicitly, not based on each number's magnitude. Preserve the useful calibrated pacing table.

**Tests:** Boundary values, invalid units, and monotonicity across accepted intensities.

### 12. P2 — Production ignores the word-budget setting and relies on self-check instructions

**Location:** `prompts/narration.ts:215`, `narration.ts:264`, `stylePreview.ts:46`; configuration at `core/config.ts:200`.

**Traced:** Production narration and preview never pass `config.narrationWordsPerPanel`; the prompt defaults to hard-coded 13. The A/B evaluation does pass the setting, so evaluation and production can use different budgets. Repeated “count your words” instructions are not followed by any programmatic budget check.

**Fix:** Use one request-preparation function for production, preview and evaluation, passing the effective budget explicitly. Decide whether the budget is a target or a hard product requirement. Measure the actual output and record deviations. If strict, use bounded revision with coverage checks and a visible failure result; do not truncate prose or add another reminder to the prompt.

**Tests:** A non-default setting must affect production, preview and evaluation identically. Include measured output length and fact coverage in narration evaluation.

### 13. P2 — Narration and its entity tags publish separately

**Location:** `narration.ts:324` and `narration.ts:345`.

**Traced:** Tags are replaced in one repository transaction, followed by narration replacement in another. If the second fails, old templates remain alongside the new tag set. The chapter is not an atomic unit despite all model work being prepared before publication.

**Fix:** Prepare both sets in memory, then publish them together through a single repository operation/transaction, including dependent audio invalidation. Keep model calls outside that transaction. Define preservation of human tag decisions deliberately rather than relying solely on face-group state.

**Tests:** Inject failure during narration insertion and confirm tags, text and audio all remain at the previous revision.

### 14. P2 — State-graph scaffolding and obsolete fields obscure a simple two-phase operation

**Location:** `graph.ts:139`, `graph.ts:286`; `enrollment/prompts.ts:114`.

**Confirmed by reference search:** `panelDbIds`, `knownNames`, and `castResult` have no consumers beyond their graph declarations. `seriesSlug` is also not read from graph state. `ResolveGroupsOut` is an unused exported type. The two compiled graphs have fixed linear paths and no branches, checkpoints, or state accumulation across calls.

**Fix:** Replace these two graph wrappers with ordinary typed async functions for narrate and attribute, sharing the injected model dependencies. Keep the useful overlap in the stage scheduler. Delete unused state/type declarations. This does not require removing LangGraph elsewhere in the app.

Narration also computes and persists pacing fields that TTS recomputes from the current voice profile. Remove redundant narration-side derivation after checking all exported row consumers; retain the pacing algorithm because TTS actively uses it. Do not call the entire pacing module unused.

**Tests:** Keep independent model selection, system-message forwarding and concurrent-call isolation checks while removing graph-specific expectations.

## Additional cleanup and design risks

- **Substring-based thread resolution:** `applyHooks` removes any hook containing a model-written fragment. Either eliminate per-batch hook bookkeeping if it has no measured benefit over chapter-final memory, or assign stable thread IDs and resolve IDs. A new fuzzy matcher is not a sound fix.
- **Narrator-created tag identity:** `{n1}` is chapter-scoped in storage but independently generated in batches. Only a short rolling prose tail carries previous identities. There is no structural prevention of a later batch reusing `n1` for a different person. Carry an explicit entity map or namespace local mentions and reconcile them before publication.
- **Prompt rule conflicts:** Riot permits casual second person while the selected default person block prohibits it. Witness contains interior-peak rules even when another person mode is explicitly selected. Compose compatible style data and person policy rather than sending contradictory blocks. Evaluate voice changes against fixed representative chapters; static inspection cannot prove which wording sounds best.
- **Hard-coded thinking override:** `resolveGroups.ts` forces thinking off based on one historical response rather than respecting the selected model configuration. Decide whether this is a documented stage policy or a measured provider-specific capability. Do not silently override user settings based on an anecdote.
- **Duplicated text segmentation:** `memoryContext.firstSentence`, `continuityHint`, and the shared language helpers apply different sentence rules. Use one language-aware implementation, preserving tested abbreviation behavior. Do not copy the abbreviation regex into another caller.
- **Small contract drift:** The memory router accepts 20 threads while the domain permits 8. `narrationRefresh` says the prior line remains as history, but its repository replaces/deletes the old row. These should be corrected alongside the owning operation, not with more compatibility branches.
- **Missing input/result distinction:** No vision facts currently cause an early success return. The stage should distinguish intentionally empty material from unavailable required input, so orchestration cannot present missing work as completed.
- **Repeated queries and historical commentary:** Memory that does not change within a stage is reloaded per batch; several comments recount deleted implementations or one-chapter measurements. Load immutable context once per run; keep rationale near code and move historical investigation into docs. These are lower priority than correctness.

## What should stay

- Separate prose generation from attribution: the model assigning panels should not rewrite the prose.
- Shared HTTP/model retry infrastructure and injected model dependencies.
- Chapter-scoped memory and reading only earlier chapters.
- Explicit unresolved-name templates and immutable input prose for segment attribution.
- Calibrated emotion/pacing tables and named editorial styles. Their constants are legitimate domain choices, not automatically bad hard-coding.
- Pure formatting/reconciliation helpers where they make behavior testable. Extracting a pure function is not itself over-abstraction.

## Implementation order and acceptance criteria

1. **Stop silent content loss:** findings 1, 2 and 5. Typed failures, strict attribution/decision contracts, old output preserved on failure.
2. **Make publication coherent:** findings 3, 4 and 13. Atomic chapter publication, replaceable memory snapshots, text-aware audio validity.
3. **Give edits and rebuilds ownership:** findings 7 and 8. Managed jobs, cancellation, accurate terminal status, obsolete results refused.
4. **Fix input and representation boundaries:** findings 6, 9 and 12. All facts consumed, tags rendered correctly, one effective budget.
5. **Remove patch-based behavior:** findings 10 and 11, substring hook matching, identity collisions. Explicit data contracts with representative regression cases.
6. **Simplify after correctness:** finding 14, redundant state/pacing writes, prompt conflicts, duplicate helpers and stale comments.

Avoid a new generic agent framework, a configurable “repair pipeline,” or a bigger prompt. A small typed result, a validated attribution mapping, and repository-level transactions fit the existing architecture.

## Coverage and verification

Every file in the requested folder was read:

| Area | Files |
|---|---|
| Execution and editing | `narration.ts`, `graph.ts`, `narrationRefresh.ts`, `router.ts`, `stylePreview.ts` |
| Memory, tags and pacing | `storyMemory.ts`, `memoryContext.ts`, `tags.ts`, `pacing.ts`, `pacing.config.ts` |
| Prompt contracts | `prompts/narration.ts`, `common.ts`, `contract.ts`, `continuity.ts`, `houseStyle.ts`, `memory.ts` |
| Voice styles | `prompts/personality/index.ts`, `ghost.ts`, `herald.ts`, `witness.ts`, `descent.ts`, `riot.ts` |
| Entity resolution | `enrollment/prompts.ts`, `state.ts`, `resolveGroups.ts` |

Checks run: compile standalone checks; execute `graph`, `narration`, `nameTags`, `resolveGroups`, and `storyMemory` checks; desktop main/renderer typecheck. Additional stubbed-response probes reproduced findings 1, 2, 9, 10 and 11. Existing checks pass while those failures remain; several assert the current lossy fallback rather than the desired invariant. `storyMemory.check.ts` exercises formatting, not atomic persistence or rerun replacement.

No paid model calls, live pipeline run, production database mutation, or subjective voice-quality benchmark was performed. Concurrency and persistence findings are call-path findings and need dedicated integration tests during remediation. No implementation files were changed for this audit.


## Remediation implemented after this audit

The original findings above describe the pre-refactor snapshot; their file paths are historical.
Current layout and behavior are documented in [the narration guide](../desktop/stages/narration.md).

- Replaced the two state graphs with independent typed async phases; removed dead graph state and redundant pacing derivation.
- Added strict attribution and cast-decision validation; removed implicit intensity conversion, silent range repair, and repetition deletion.
- Made chapter text/tags and complete memory snapshots atomic. Name changes invalidate audio and schedule downstream work.
- Reserved series during manual edits/rebuilds, guarded pipeline admission, recorded failed edits honestly, and retained cancellable rebuild status.
- Preserved text-only facts in generation batches, fixed preview template rendering, wired the configured word target, and logged actual length.
- Removed the redundant per-batch thread tracker and conflicting person rules. Kept existing calibrated pacing and core voice styles.
- Organized generation, memory, editing and pacing into cohesive folders; updated imports directly, without compatibility barrels.

Deliberate limits: the word budget is a measured target rather than a hard guarantee; cross-batch identity and subjective prose quality still require representative model evaluation. Memory regeneration replaces hand edits at the regenerated chapter. The legacy word-range repair used by Shorts was moved into Shorts and not behaviorally changed by this narration refactor.
