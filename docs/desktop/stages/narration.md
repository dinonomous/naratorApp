# Narration

Turns each chapter's vision facts into a spoken recap script: two model passes per batch (write the prose, then attribute it to panels and tag emotion), pacing derived from the tags, and a rolling story memory that carries across chapters. A [pipeline](../pipeline.md) stage after `vision`.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/narration/narration.ts` | `narrationStage`: batches, pipelining, story memory, final write. |
| `apps/desktop/main/features/narration/graph.ts` | Two LangGraphs (`narrate`, `tag`+`postprocess`); `clampToDisjointRanges`, `rescaleIntensity`. Deps injected. |
| `apps/desktop/main/features/narration/prompts/narration.ts` | `buildNarrationPrompt`, `buildTagPrompt`, `TagBatchSchema`, `splitIntoSegments`/`joinSegments`, `LANGUAGE_BLOCK`. |
| `apps/desktop/main/features/narration/prompts/common.ts` | `CHANNEL_DNA_CORE` (shared rules), `PROSE_OUTPUT`, `TAG_OUTPUT`, `FINAL_CHECK`, `CHAPTER_OPEN_BLOCK`, active-person blocks, `cleanNarrationText`. |
| `apps/desktop/main/features/narration/prompts/personality/` | One file per narrator mode (`ghost`, `herald`, `witness`, `descent`, `riot`), `actionDna.ts`, and `index.ts` (mode validation, sampling, system assembly). |
| `apps/desktop/main/features/narration/prompts/continuity.ts` | `formatPriorPanelsBlock` (5-panel lookback), `VisionPanelFacts` type. |
| `apps/desktop/main/features/narration/prompts/compression.ts` | Prompt that folds an aged-out chapter summary into the running total. |
| `apps/desktop/main/features/narration/storyMemory.ts` | Story memory: cards, tiered summaries, open hooks, recent chunks, `finalizeChapter`. |
| `apps/desktop/main/features/narration/pacing.ts`, `pacing.config.ts` | Emotion + intensity -> voice speed, tension, pre-roll pause. `EMOTIONS` lives here. |
| `apps/desktop/main/features/narration/narrationRefresh.ts` | Edit one panel's text and re-voice only that panel. |
| `apps/desktop/main/features/narration/router.ts` | `narration.refreshPanel`. |
| `apps/desktop/main/features/narration/enrollment/` | Cast-resolve prompt and state (used by `castResolve`; see [cast](./cast.md)). |
| `apps/desktop/main/shared/db/repository/{narrationResults,storyState,chapterSummaries}.ts` | Persistence. |

## Inputs -> outputs

| | |
|---|---|
| Reads | `vision_results` (latest per panel), series row (`narratorMode`, `narrationPerson`, title, genre, tone, hints), `cast_members`, `story_state`, `chapter_summaries`. |
| Models | `narrate` slot (prose; sampling from the mode), `general` slot (`label: 'tag'`, greedy, and story-memory summarization). See [llm-and-settings](../llm-and-settings.md). |
| Writes | `narration_results` (one row per narrated panel: text, emotion, intensity, voiceSpeed/Tension/Pause, openHook/resolvedHook), `chapter_summaries` (type `story`), `story_state` (open hooks, recent chunks, total summary, fold cursor). |

`narration_results.duration` is a dead column; the video reads `audio_results.durationSeconds`. `exaggeration`/`delivery` are also unused.

## Flow

```mermaid
flowchart TD
  V[vision_results] --> B[batches of 20]
  B --> P[build prompt:<br/>mode voice + shared rules + memory + prior panels<br/>+ character cards + facts + length budget]
  P --> N[narrate: plain prose, blind to panels]
  N --> T[tag: segment RANGES + emotion/intensity/hooks]
  T --> PP[postprocess: clean text, pacing]
  PP --> F[finalizeChunks: dedupe, blank repeats]
  F --> M[finalizeChapter: summary + fold into totalSummary]
  F --> W[replaceChapterNarration: one write]
  N -. narrate N+1 runs while tag N is in flight .-> N
```

1. **Batching:** `config.narrationBatchSize` = 20 (a code constant, not env). A batch with no `isMeaningful` panel is skipped (counted as narrated+tagged).
2. **Prompt per batch** (`buildNarrationPrompt`): mode system prompt (personality prompt + active-person block + `CHANNEL_DNA_CORE` + mode DNA), `PROSE_OUTPUT`, optional `CHAPTER_OPEN_BLOCK` when the first meaningful panel is panel 1, series + resolved-cast block, memory (`getNarrationContext`: total summary, previous chapter summaries within `narrationMemoryTierChapters` = 3, open threads), a 5-panel lookback block, character cards for **only the cast castId detected on this batch's panels**, the panel facts as flowing text (one paragraph per panel; deliberately not JSON, because the model mirrors the shape it reads: 20 records got 20 self-contained captions), a `Length` block, an optional `LANGUAGE_BLOCK`, and finally `FINAL_CHECK` last (position is the mechanism: rules stated 20k characters earlier stop reaching the output).
3. **narrate** (`narrateNode`): `llm.generate(prompt)` returns continuous prose with **no panel markers of any kind**; any structural awareness of panels makes the model write per-panel captions. A failure that survives `LLMService` retries degrades to an empty batch instead of losing the chapter.
4. **tag** (`tagNode`): the prose is cut into numbered segments (`splitIntoSegments`: at sentence ends including danda, commas, and before joining words such as and/but/so/then, so every cut is "landable out loud"). The model returns for each panel a 1-based inclusive **range** `from`/`to` (0/0 = cut this panel), emotion (from `EMOTIONS`, `.catch('neutral')`), intensity, `open_hook`, `resolved_hook`. **tag never returns text**: asked for the prose it rewrote it (quotes added, person flipped, words dropped), all of which reached TTS as narration nobody wrote. The words are joined from the source, so attribution cannot alter narration. Only narrate may write.
5. `clampToDisjointRanges` forces ranges to be disjoint and in panel order; two panels given the same range made the video speak the same sentences twice (the repeated-sentence bug). `rescaleIntensity` maps a 1-10 answer to 0-1 (113 of 119 panels on one chapter ignored the documented scale; clamping would pin all to max). Hallucinated panel ids are dropped.
6. `postprocessNode`: `cleanNarrationText` (strips `[phrase](weight)` stress markup, `[pause]`-style tags, asterisks) and `applyChunkPacing`. A tag failure loses the batch's attribution (logged as "batch lost").
7. **Pipelining:** `narrate(N+1)` runs while `tag(N)` is in flight; `collectPending()` awaits the previous tag before the next tag fires, keeping tag calls ordered (open hooks depend on it). Measured: narrate totalled 752 s, tag 1027 s, so overlap saves ~42%. On cancel the in-flight tag promise is observed and discarded (else electron-unhandled shows a process-level error).
8. A rolling `continuityHint` (last 8 sentences the narrator has spoken, seeded from story memory) is built from narrate's own prose, not from tagged chunks, so batch N+1 need not wait for tag N. It is self-headed on purpose: framing it as a do-not-reuse list made the narrator drop names it had been using.
9. After each collected tag: `persistBatchHooks` (recent chunks capped by `recentWindow` = 20, add/resolve open hooks). Resolving matches by case-insensitive substring.
10. `finalizeChunks`: last write wins per panel, sorted; a panel whose text equals the previous non-empty text (case-insensitive) is **blanked but its row kept**. The row records that the panel was narrated; empty means "cut" to tts and video.
11. `storyMemory.finalizeChapter` (`general` slot): a 3-5 sentence chapter summary stored in full, and a chapter falling out of the `narrationMemoryTierChapters` window is folded into `totalSummary` once (cursor `foldedThroughChapter`). Compressing every chapter immediately would destroy detail on contact. Non-fatal: failures never fail the stage.
12. `replaceChapterNarration`: one transaction deleting the chapter's old narration **and audio** rows, then inserting the new. Per-panel replace was not enough: a run that assigns nothing to a panel wrote no row, so the previous run's line survived and a chapter became a mix of two tellings (one chapter ended 31 panels from one model and 31 from another, including a hallucinated line).

## Narrator modes (`series.narratorMode`, `narrationPerson`)

| Mode | Fits | Person default | Sampling (temp/topK/topP) |
|---|---|---|---|
| `ghost` (default) | action, military | third | 0.75 / 40 / 0.9 |
| `herald` | power fantasy, leveling | third | 0.8 / 50 / 0.92 |
| `witness` | romance, drama | interior_peaks | 0.87 / 65 / 0.95 |
| `descent` | horror, thriller | third | 0.82 / 50 / 0.9 |
| `riot` | comedy | third | 0.95 / 80 / 0.97 |

Ghost and Herald share `actionDna.ts`; Descent has its own DNA (its "environment is evidence" rule conflicts with "never describe setting"). Riot's temperature is the highest on purpose: the joke is the least predictable next token. `narrationPerson`: `third`, `first`, `interior_peaks`. Unknown values fall back. To add a mode, add a `personality/<name>.ts` and register it in `personality/index.ts` (prompt, DNA, default person, sampling).

## Pacing (`pacing.ts`, `pacing.config.ts`)

Pure function `applyChunkPacing(emotion, intensity, narration)` -> `{voiceSpeed, voiceTension, voicePause}`. All numbers are in `pacing.config.ts` ("calibration arrived at by listening"). Speed is `base + slope*intensity` clamped toward `limit` per emotion (hype/humor brisk; sadness/tension/warmth/neutral slow with intensity); tension is a baseline curve plus a per-emotion delta (warmth negative: it selects the softer Kokoro voice); pre-roll pause only from a per-emotion intensity threshold; short (<= 8 words) weighty lines and long (>= 28 words) lines get extra slowdown; hard `pauseCap` 0.55. `EMOTIONS = tension | sadness | hype | humor | warmth | neutral` is the single source; the tag schema, the music tagging and pacing all read it. Adding an emotion without a `PACING.emotion` entry is a compile error.

## Language

`NARRATION_LANGUAGE` (`en` | `hi`, one knob) switches only `narrate`: `LANGUAGE_BLOCK.hi` demands Devanagari script with danda. Tag stays English because it returns ranges over narrate's prose. `hi` needs `TTS_PROVIDER=sarvam`. The danda had to be added to *both* sentence splitters here and in tts, otherwise a whole Hindi batch is one segment and every other panel goes silent.

## Editing one panel (`narration.refreshPanel`)

`refreshPanelNarration` inserts a new `narration_results` row (this also deletes that panel's `audio_results`), keeps the old emotion/intensity, re-derives pacing from the *new text*, re-synthesizes only that panel (up to `pipelineMaxRetries`), and creates a pending `video` job so the UI can show the video as stale. It does not re-render. UI: `NarrationView` (a synced-lyrics reader: text on the right, framed crops on the left follow the centred line; edits save per panel and mark the video stale).

## Config

| Knob | Where | Default |
|---|---|---|
| `narrationBatchSize` | `config.ts`, constant | 20 |
| `NARRATION_MEMORY_TIER_CHAPTERS` | env | 3 |
| `recentWindow` | constant | 20 |
| `NARRATION_LANGUAGE` | env | `en` |
| `NARRATION_WORDS_PER_PANEL` | env | 13 (**not wired**, see below) |
| `pipelineMaxRetries` | constant | 3 |

## Gotchas

- **`NARRATION_WORDS_PER_PANEL` does nothing today.** `config.narrationWordsPerPanel` is never passed to `buildNarrationPrompt`, whose `wordsPerPanel` option defaults to 13 (`narrationStage` does not supply it). The video length dial (a panel is on screen exactly as long as its line takes to speak; ~13 words/panel lands near 5 min on a 62-panel chapter at Kokoro's ~164 wpm) can only be changed by editing the default.
- Prompt modules must stay importable by plain-node checks: pass config values in, never import `~/core/config` from `prompts/`.
- A description-refresh pass (270 s and 10,644 output tokens on one chapter, nothing downstream read it) was deleted on 2026-09-20; if revived, gate it on "did this chapter reveal anything new".
- The comment in `prompts/common.ts` mentions `riot.check.ts` (asserting `FINAL_CHECK` stays last); tests live in `apps/desktop/tools/checks/narration.check.ts`.
- Narration writes `chapter_summaries` that thumbnails later read for shortlisting ([thumbnail](./thumbnail.md)).
