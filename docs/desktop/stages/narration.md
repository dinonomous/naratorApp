# Narration

Turns each chapter's vision facts into a spoken recap script: two model passes per batch (write the prose, then attribute it to panels and tag emotion), name tags for people nobody has named yet, and a rolling story memory that carries across chapters. A [pipeline](../pipeline.md) stage after `vision`.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/narration/narration.ts` | `narrationStage`: batches, pipelining, the chapter's name tags, final write. `renderChapterNarration`, `finalizeNarrationMemory`. |
| `apps/desktop/main/features/narration/tags.ts` | Name tags, pure: `parseTags`, `collectTags`, `renderTags`, `braceSpans`, `groupLabels`. |
| `apps/desktop/main/features/narration/graph.ts` | Two LangGraphs (`narrate`, `tag`+`postprocess`); `clampToDisjointRanges`, `coverAllSegments`, `rescaleIntensity`. Deps injected. |
| `apps/desktop/main/features/narration/prompts/narration.ts` | `buildNarrationPrompt`, `buildTagPrompt`, `TagBatchSchema`, `splitIntoSegments`/`joinSegments`, `dropRepeatedOpening`. |
| `apps/desktop/main/features/narration/prompts/common.ts` | `CHANNEL_DNA_CORE` (shared rules), `PROSE_OUTPUT`, `TAG_OUTPUT`, `FINAL_CHECK`, `CHAPTER_OPEN_BLOCK`, active-person blocks, `cleanNarrationText`. |
| `apps/desktop/main/features/narration/prompts/personality/` | One file per narrator mode (`ghost`, `herald`, `witness`, `descent`, `riot`), `actionDna.ts`, and `index.ts` (mode validation, sampling, system assembly). |
| `apps/desktop/main/features/narration/prompts/continuity.ts` | `formatPriorPanelsBlock` (5-panel lookback), `VisionPanelFacts` type. |
| `apps/desktop/main/features/narration/prompts/memory.ts` | The end-of-chapter memory call: prompt + schema for `{ summary, line, threads, characterNotes }`. |
| `apps/desktop/main/features/narration/storyMemory.ts` | Story memory as of chapter N (plan 31): the memory section, threads, the previous chapter's last lines, character cards with notes and "returning", `finalizeChapter`, and the Narration tab's read/edit (`narration.memory.*`). |
| `apps/desktop/main/features/narration/memoryContext.ts` | Import-free formatting of that memory (`tools/checks/storyMemory.check.ts`). |
| `apps/desktop/main/features/narration/pacing.ts`, `pacing.config.ts` | Emotion + intensity -> voice speed, tension, pre-roll pause, scaled by the voice profile. Applied by tts at voicing time. `EMOTIONS` lives here. |
| `apps/desktop/main/features/narration/narrationRefresh.ts` | Edit one panel's text and re-voice only that panel. |
| `apps/desktop/main/features/narration/router.ts` | `narration.refreshPanel`. |
| `apps/desktop/main/features/narration/enrollment/` | Cast-resolve prompt and state (used by `castResolve`; see [cast](./cast.md)). |
| `apps/desktop/main/pipeline/routers/chapterTags.ts` | `chapterTags.list` / `answer`: the name questions ([pipeline](../pipeline.md#name-tags-chaptertags)). |
| `apps/desktop/renderer/components/chapter/views/NameQuestions.tsx` | The questions card in the Narration view. |
| `apps/desktop/main/shared/db/repository/{narrationResults,storyState,chapterSummaries,chapterTags}.ts` | Persistence. |

## Inputs -> outputs

| | |
|---|---|
| Reads | `vision_results` (latest per panel), series row (`narratorMode`, `narrationPerson`, title, genre, tone, hints), `cast_members`, `character_notes`, `chapter_summaries` (types `story`, `line`, `threads`; only chapters before this one), the previous chapter's `narration_results`. |
| Models | `narrate` slot (prose; sampling from the mode), `general` slot (`label: 'tag'`, greedy, and story-memory summarization). See [llm-and-settings](../llm-and-settings.md). |
| Writes | `narration_results` (one row per narrated panel: rendered `text`, the `template` with its name tags (null when it has none), emotion, intensity, openHook/resolvedHook; `voiceSpeed/Tension/Pause` are written null since tts derives pacing), `chapter_tags`, then after castResolve this chapter's `chapter_summaries` (`story`, `line`, `threads`) and `character_notes` for members whose standing changed. |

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
  F --> W[replaceChapterNarration: one write<br/>text rendered from templates]
  W --> R[castResolve decides the tags<br/>text re-rendered]
  R --> M[finalizeNarrationMemory: rendered text<br/>summary, line, threads, character notes]
  N -. narrate N+1 runs while tag N is in flight .-> N
```

1. **Batching:** `config.narrationBatchSize` = 20 (a code constant, not env). **Text-only panels** (castId's `textOnly`, or a vision row from OCR) stay in the narrate prompt as story facts but are never offered to tag, so they get no segment, no voice and no clip. A batch with no meaningful, non-text-only panel is skipped (counted as narrated+tagged).
2. **Prompt per batch** (`buildNarrationPrompt`): mode system prompt (personality prompt + active-person block + `CHANNEL_DNA_CORE` + mode DNA), `PROSE_OUTPUT`, optional `CHAPTER_OPEN_BLOCK` when the first meaningful panel is panel 1, series + resolved-cast block, memory (`getNarrationContext`: total summary, previous chapter summaries within `narrationMemoryTierChapters` = 3, open threads), a 5-panel lookback block, character cards for **only the cast castId detected on this batch's panels**, the panel facts as flowing text (one paragraph per panel; deliberately not JSON, because the model mirrors the shape it reads: 20 records got 20 self-contained captions), a `Length` block, and finally `FINAL_CHECK` last (position is the mechanism: rules stated 20k characters earlier stop reaching the output).
3. **narrate** (`narrateNode`): `llm.generate(prompt)` returns continuous prose with **no panel markers of any kind**; any structural awareness of panels makes the model write per-panel captions. The result passes `dropRepeatedOpening`: a batch that restarts on the last sentence already spoken (an exact repeat of three words or more, of the last three sentences) loses that opening, since the batches are joined end to end.
4. **tag** (`tagNode`): the prose is cut into numbered segments (`splitIntoSegments`: at sentence ends, commas, and before joining words such as and/but/so/then, so every cut is "landable out loud"). The model returns for each panel a 1-based inclusive **range** `from`/`to` (0/0 = cut this panel), emotion (from `EMOTIONS`, `.catch('neutral')`), intensity, `open_hook`, `resolved_hook`. **tag never returns text**: asked for the prose it rewrote it (quotes added, person flipped, words dropped), all of which reached TTS as narration nobody wrote. The words are joined from the source, so attribution cannot alter narration. Only narrate may write.
5. Hallucinated panel ids are dropped first, then `clampToDisjointRanges` forces ranges to be disjoint and in panel order (two panels given the same range made the video speak the same sentences twice), then `coverAllSegments` gives every segment to a panel: a gap joins the panel before it, the edges stretch to the first and last segment. A segment tag skipped was prose nobody heard, and mid-sentence it spliced the audio. `rescaleIntensity` maps a 1-10 answer to 0-1 (113 of 119 panels on one chapter ignored the documented scale; clamping would pin all to max).
6. `postprocessNode`: `cleanNarrationText` (strips `[phrase](weight)` stress markup, `[pause]`-style tags, asterisks) and `applyChunkPacing`. **A lost batch fails the stage.** The graph swallows a failed narrate or tag so one bad batch cannot throw out of a concurrent pair; the stage records every such warning and throws at the next checkpoint (`failIfLost`), before the next paid call and before anything is written, so the previous run's narration stays. It used to be silent: a chapter whose every tag call hit a spent quota "completed" with no narration and no video.
7. **Pipelining:** `narrate(N+1)` runs while `tag(N)` is in flight; `collectPending()` awaits the previous tag before the next tag fires, keeping tag calls ordered (open hooks depend on it). Measured: narrate totalled 752 s, tag 1027 s, so overlap saves ~42%. On cancel the in-flight tag promise is observed and discarded (else electron-unhandled shows a process-level error).
8. A rolling `continuityHint` (last 8 sentences the narrator has spoken, seeded from story memory) is built from narrate's own prose, not from tagged chunks, so batch N+1 need not wait for tag N. It is self-headed on purpose: framing it as a do-not-reuse list made the narrator drop names it had been using.
9. After each collected tag: `applyHooks` updates the open threads **in memory** for the next tag call (resolving matches by case-insensitive substring). Nothing is written to story memory during the stage: it is written once, from rendered text, after the tags are decided.
10. `finalizeChunks`: last write wins per panel, sorted; a panel whose text equals the previous non-empty text (case-insensitive) is **blanked but its row kept**. The row records that the panel was narrated; empty means "cut" to tts and video.
11. **Name tags** (below): the chapter's tags are collected and written to `chapter_tags`; text is rendered from the templates.
12. `replaceChapterNarration`: one transaction deleting the chapter's old narration **and audio** rows, then inserting the new. Per-panel replace was not enough: a run that assigns nothing to a panel wrote no row, so the previous run's line survived and a chapter became a mix of two tellings (one chapter ended 31 panels from one model and 31 from another, including a hallucinated line).
13. castResolve runs (`pipeline/run.ts`), then **`finalizeNarrationMemory`** → `storyMemory.finalizeChapter` (`general` slot): ONE structured call, given the rendered narration, the threads open at the chapter's start and the notes of the members whose faces are in it, returns the chapter's 3-5 sentence `summary`, its one-sentence `line`, the updated open `threads` (at most 8) and new `characterNotes`. All are keyed by this chapter, so a re-run (or a name-question answer) replaces only its own rows. Non-fatal: failures never fail the stage.

**What the next chapter reads (plan 31).** Everything is "as of chapter N", from rows of chapters before N: one `[chX]` line per chapter older than the last `narrationMemoryTierChapters` (3), the full summary of those 3, the threads the latest earlier chapter left, and on each character card the member's latest note plus "Returning: last seen in chapter X" after a 5+ chapter gap (with a rule to re-introduce them and push their running bit one step further). The first batch continues from the previous chapter's last `recentWindow` (20) lines. A chapter summarized before lines existed shows its summary's first sentence. `cleanNarrationText` strips a `[chN]` tag the narrator copies, so it is never voiced. Nothing is series-wide: a reset loses nothing and a re-narrated old chapter never reads later ones (the old `story_state` blob did both; dropped in migration 0005).

## Name tags (plan 18)

People castId grouped but nobody has named are drawn on their faces as `#N` for vision (`groupLabels`: chapter-local, in group-id order), and vision writes `#3` as the speaker. The narrator is shown them already in tag form and writes **`{#3|the scarred man}`** where the name goes (`{#3}` after the first mention), or its own `{n1|…}` for someone with no face group. `narration_results.template` keeps the tagged words; `text` is rendered from them (`renderTags`): the decided name, else the description (capitalised at a sentence start), else "someone". A name written beside its own tag is not doubled once decided. Sentence splitting never cuts inside braces (`braceSpans`).

- `chapter_tags` holds one row per tag: `description`, `faceGroupId` (a plain integer: groups are replaced every castId run), `status` (`open`, `named`, `nameless`, `question`), `name`, `candidates`, `evidence`, `resolvedBy`. A re-run starts a tag decided when its group already is, so an answered question is not asked again.
- **castResolve** decides every open tag: name, ignore, or ask ([cast](./cast.md#castresolve-narrations-side-step)). An open question **pauses the run after narration**; a person answers in the Narration view (`NameQuestions`), which re-renders the text, rewrites the summary and, if the chapter was already voiced, queues tts again.
- Naming or ignoring the face group in the Cast ID view updates its tag too.
- **Chapter-scoped by design:** no tag leaves its chapter, because story memory is written from rendered text after the decisions. A hand edit of a line clears its template, so the person's words win.

## Narrator modes (`series.narratorMode`, `narrationPerson`)

| Mode | Fits | Person default | Sampling (temp/topK/topP) |
|---|---|---|---|
| `ghost` | action, military | third | 0.75 / 40 / 0.9 |
| `herald` | power fantasy, leveling | third | 0.8 / 50 / 0.92 |
| `witness` (default) | romance, drama, and any series nobody configured | interior_peaks | 0.87 / 65 / 0.95 |
| `descent` | horror, thriller | third | 0.82 / 50 / 0.9 |
| `riot` | comedy | third | 0.95 / 80 / 0.97 |

Ghost and Herald share `actionDna.ts`; Descent has its own DNA (its "environment is evidence" rule conflicts with "never describe setting"). Riot's temperature is the highest on purpose: the joke is the least predictable next token. `narrationPerson`: `third`, `first`, `interior_peaks`. Unknown or empty values fall back to `witness`, and the series settings form shows that default rather than claiming a voice the backend isn't using. Ghost was the default and narrated a comedy of misunderstanding for 18 chapters with the jokes held at arm's length. To add a mode, add a `personality/<name>.ts` and register it in `personality/index.ts` (prompt, DNA, default person, sampling).

## Pacing (`pacing.ts`, `pacing.config.ts`)

Pure function `applyChunkPacing(emotion, intensity, narration, profile?)` -> `{voiceSpeed, voiceTension, voicePause}`, called by tts at voicing time with the series' voice profile, whose per-emotion rows and overall speed/pause coefficients replace the table's (see [tts](./tts.md#voice-profiles-plan-19)). The reviewed defaults are in `pacing.config.ts` ("calibration arrived at by listening"). Speed is `base + slope*intensity` clamped toward `limit` per emotion (hype/humor brisk; sadness/tension/warmth/neutral slow with intensity); tension is a baseline curve plus a per-emotion delta (warmth negative: it selects the softer Kokoro voice); pre-roll pause only from a per-emotion intensity threshold; short (<= 8 words) weighty lines and long (>= 28 words) lines get extra slowdown; hard `pauseCap` 0.55. `EMOTIONS = tension | sadness | hype | humor | warmth | neutral` is the single source; the tag schema, the music tagging and pacing all read it. Adding an emotion without a `PACING.emotion` entry is a compile error.

## Editing one panel (`narration.refreshPanel`)

`refreshPanelNarration` inserts a new `narration_results` row with no template (this also deletes that panel's `audio_results`), keeps the old emotion/intensity, re-synthesizes only that panel (pacing comes from the voice profile at voicing) (up to `pipelineMaxRetries`), and creates a pending `video` job so the UI can show the video as stale. It does not re-render. UI: `NarrationView` (a synced-lyrics reader: text on the right, framed crops on the left follow the centred line; edits save per panel and mark the video stale; open name questions sit at the top).

## Config

| Knob | Where | Default |
|---|---|---|
| `narrationBatchSize` | `config.ts`, constant | 20 |
| `NARRATION_MEMORY_TIER_CHAPTERS` | env | 3 |
| `recentWindow` | constant | 20 |
| `NARRATION_WORDS_PER_PANEL` | env | 13 (**not wired**, see below) |
| `pipelineMaxRetries` | constant | 3 |

## Gotchas

- **`NARRATION_WORDS_PER_PANEL` does nothing today.** `config.narrationWordsPerPanel` is never passed to `buildNarrationPrompt`, whose `wordsPerPanel` option defaults to 13 (`narrationStage` does not supply it). The video length dial (a panel is on screen exactly as long as its line takes to speak; ~13 words/panel lands near 5 min on a 62-panel chapter at Kokoro's ~164 wpm) can only be changed by editing the default.
- Prompt modules must stay importable by plain-node checks: pass config values in, never import `~/core/config` from `prompts/`.
- A description-refresh pass (270 s and 10,644 output tokens on one chapter, nothing downstream read it) was deleted on 2026-09-20; if revived, gate it on "did this chapter reveal anything new".
- The comment in `prompts/common.ts` mentions `riot.check.ts` (asserting `FINAL_CHECK` stays last); tests live in `apps/desktop/tools/checks/narration.check.ts`.
- Narration writes `chapter_summaries` that thumbnails later read for shortlisting ([thumbnail](./thumbnail.md)).
