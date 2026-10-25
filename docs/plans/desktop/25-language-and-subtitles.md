# 25 — A language system, and subtitles timed by a speech model

Supersedes [21 — subtitle timing](21-subtitle-timing.md), which was never built. Its cue rules (42 × 2, ~6 s, break
preferences) carry over unchanged; its silence-detection timing becomes the fallback, not the main path.

**Scope:** English, built properly, with a data shape that stores narration in more languages later. Other languages
are paused: no other language is built, offered or mentioned in the UI until the user says so.

## The problem

1. **No language concept in code.** English is assumed in several places, each on its own:

   | Where | English baked in |
   |---|---|
   | `narration/prompts/narration.ts` `SEGMENT_BOUNDARY` | the conjunction list `and\|but\|so\|then\|…` |
   | `narration/prompts/narration.ts`, `tags.ts`, `tts/ttsText.ts` | three separate sentence-end regexes |
   | `tts/ttsText.ts` `TITLE_ABBREVIATIONS` | `Mr.` → `Mister`, … |
   | `tts/voiceProfile.ts` | the voice list is English voices only |
   | personality prompts, outro prompt | English banned-phrase lists |

2. **Subtitles are walls of text.** `video/srt.ts` writes one cue per panel: median 83 characters and 5.2 s, max
   395 characters and 26 s (plan 21's measurements). Inside a panel we know the words but not when each one is
   spoken.

## Decisions

### Languages: rules are data, and narration rows carry their language

- **Everything language-specific is data in `shared/language/`.** It holds a `LanguageSpec` type, `en.ts`, and a
  registry. Code asks the registry ("how does this language end a sentence?") and never branches on a language code.
  It goes in `shared/` because narration, tts and subtitles all read it (the three-consumer rule).
- **English stays the pipeline's working language.** Vision facts, story memory, castResolve and the tag pass work in
  English.
- **The old Hindi code path is deleted** (stage 1).

### Database: one narration row per panel per language

Narration in another language is **extra rows for the same panel**, not a series setting:

```
narration_results
  + language            text not null default 'en'     -- ISO 639-1. Existing rows are English, which they are.
  + source_narration_id integer null                   -- NOT a foreign key (see below)
                        -- null for English (the original). For any other language: the English row it was
                        -- re-narrated from. When English is redone, rows pointing at an older English row are stale.
  index (panel_id, language, id)                       -- "latest line for this panel in this language"

audio_results           -- no change: it references narration_result_id, so its language comes from that row.
  + word_timings        JSON, nullable                 -- the aligner's output (below)
  + aligner             text, null = not aligned       -- model tag, the bubbles_model convention
```

- Repository reads that pick a panel's current narration take `language` as a **required** argument, with no default,
  so the compiler finds every call site now. Today every caller passes `'en'`.
- Which languages a chapter has is derived from its rows, never stored separately, so it can't disagree with them.

### Subtitles: forced alignment of the text we already have

The job is **alignment, not transcription.** We wrote every word, and the audio is clean TTS with no music. The model
only has to say when each known word was spoken, so it can't misspell names.

- **One port, `SpeechAligner`**: `(waveform, text, language) → word timings`. Two adapter shapes fit behind it:
  - **CTC forced alignment** (Viterbi over the model's per-frame letter probabilities, constrained to our text).
    Exact words by construction. This is the English path.
  - **ASR + text matching** (transcribe with word timestamps, then align the recognised words to ours). For a future
    language with only an ASR model. Not built; the port is shaped so it drops in.
- **The English model: NVIDIA `parakeet-tdt_ctc-110m`.** About 114M parameters, **CC-BY-4.0** (commercial use OK with
  credit). It has a CTC head, so true forced alignment, and it runs on `onnxruntime-node` like every other model
  here. No new native dependency.
  - Rejected: **Parakeet 0.6B v2/v3** (TDT only, so ASR + matching, about 5× the download); **Whisper** (looser
    timestamps, ASR shape); **MMS / MMS-FA** (CC-BY-NC, not usable commercially); **sherpa-onnx** (a second ONNX
    Runtime binary, and it loads models from plaintext paths, bypassing `ml/session.ts` and model delivery);
    **Granite, Cohere Transcribe, Canary-Qwen** (LLM decoders, no word timestamps).
  - Gate before committing to it: stage 0.
- **Aligned at voicing time, stored as a measurement.** The wav exists right after TTS, and re-voicing later costs
  money on online engines. So alignment runs as its own optional stage, **`align`**, after `tts`. Timings live on
  `audio_results`, which is replaced whenever the audio is, so they can't go stale. Cue rules are applied at export
  time, so changing them never needs re-alignment.
- **It never blocks a video.** No model, or alignment fails on a panel: that panel falls back to pause-matching
  (plan 21), then to proportional timing *inside the panel*. Panel boundaries stay exact either way.

## Structure

```
main/shared/language/                  # import-free: the renderer value-imports it, checks run it bare
  types.ts          LanguageSpec: code (ISO 639-1), iso639_2 (for MP4 track tags), name, script,
                    sentenceEnd, clauseBreak (punctuation + words to break before), noBreakAfter (articles…),
                    subtitle { lineChars, lines, maxSeconds, minSeconds }, speechExpansions (Mr. → Mister)
  en.ts             the English spec: today's regexes, abbreviations and conjunctions, moved here
  index.ts          LANGUAGES registry, getLanguage(code), DEFAULT_LANGUAGE = 'en'
  text.ts           the ONE sentence/clause splitter, taking a LanguageSpec (replaces the three regexes)

main/features/subtitles/               # new feature: alignment + cues + export (moved out of video/)
  align/
    types.ts        SpeechAligner port, WordTiming { word, start, end, score }
    ctc.ts          pure CTC forced alignment (Viterbi + backtrack); no model, fully checkable
    tokenize.ts     text → the model's tokens and back to words (vocab from the model's files)
    parakeet.ts     adapter: waveform → worker → log-probs → ctc.ts
    index.ts        alignerFor(language): language → adapter + model name
  pauses.ts         plan 21's findPauses, now the fallback
  cues.ts           phrases → timed cues → wrapped lines (was srt.ts cuesFromClips; plan 21 §2 rules)
  srt.ts            toSrt / formatSrtTime (moved from video/)
  alignStage.ts     the `align` pipeline stage
  export.ts         chapter + range cue assembly and the save dialog (was video/subtitles.ts)
  subtitles.config.ts  every number (alignment score floor, fallback windows; line limits come from the language)
  router.ts         subtitles.* (save chapter / range SRT, alignment status for the UI)

main/ml/workers/align.worker.ts        # the encoder forward pass; returns per-frame log-probs
main/ml/workerPool.ts                  # + getAlignPool(), model name 'aligner-en' (+ its vocab file)
```

**Who imports what** (new edges get added to CLAUDE.md's list):

- `narration`, `tts`, `video` (intro/outro prompts), `subtitles` → `shared/language`.
- `subtitles` → `tts` (`ensurePanelAudio`, for a missing wav: the same edge video already has) and `video`
  (`chapterClipPlan`, for panel offsets). `pipeline/chapterRanges.saveSrt` → `subtitles/export`.
- Engines declare languages: `ENGINE_META[id].languages`, all `['en']` today. `profileProblem` gains a rule: if the
  engine or voice can't speak the line's language, it says so before any line is voiced.

**UI:** no language controls. The Save SRT buttons stay where they are, plus a small "timed by speech model /
estimated" note per chapter so a fallback is visible. The aligner model appears in the model download dialog like any
other.

## Stages

Each stage is one `stage-implementer` brief, verified before the next starts (delegate-stage).

| # | What | Done when |
|---|---|---|
| 0 | **Gate: measure first.** Export `parakeet-tdt_ctc-110m` to ONNX (encoder + CTC head, int8 and fp32) in a scratch Python env, write `ctc.ts`, and run it from `tools/evals/alignTiming.ts` on about 80 voiced panels from a DB copy. Ground truth is Kokoro's exact phoneme durations (plan 21 showed they're exposable bit-identically on a scratch model copy). Also time it: CPU seconds per minute of audio | Median word-start error < 80 ms, p90 < 200 ms, CPU faster than 20× real time. If it fails, stop and pick again (next: Parakeet 0.6B v2 + matching) |
| 1 | **Delete the old Hindi path** in code, config and CLAUDE.md. Sarvam stays as an English voice engine | No non-English code path left in `main/`. Typecheck and `pnpm check` green. English prompts byte-identical to before |
| 2 | **Language registry + data shape.** `shared/language/*`, the one splitter replacing the three regexes, `speechExpansions` replacing `TITLE_ABBREVIATIONS`, the migration above, narration reads taking `language` | `tools/checks/language.check.ts`: the English spec is complete, and the splitter gives today's output on English fixtures (the narration segment checks pass unchanged). `db.check.ts`: two languages on one panel are read independently, and the latest English row wins for `'en'` |
| 3 | **Engines declare languages.** `ENGINE_META.languages`, the `profileProblem` rule | `voiceProfile.check.ts`: a language the engine can't speak is refused with a readable message |
| 4 | **Aligner in the app.** `align.worker.ts`, `getAlignPool`, the model registered for delivery (dev: `resources/models/`), `subtitles/align/*` | `tools/checks/ctcAlign.check.ts` (synthetic log-probs → known path). On one real panel in dev, word times are within the stage 0 numbers |
| 5 | **`align` stage + storage.** `alignStage.ts`, `STAGE_ORDER` after `tts`, `OPTIONAL_STAGES` (on when the language has an aligner), the fallback chain | `runStages.check.ts` covers a skipped and a fallback panel. A chapter run in dev: every voiced panel has timings or a logged reason |
| 6 | **Cues + export.** `cues.ts` (plan 21 §2 rules, limits from the LanguageSpec), `srt.ts` / `subtitles.ts` moved into `subtitles/`, range offsets unchanged, the "estimated" note | `cues.check.ts`: no cue over the language's line limits, none crosses a panel, times are monotonic, every cue ≥ min seconds. Chapter 31 exported and spot-checked against the video |
| 7 | **Docs.** CLAUDE.md layout + import edges, model credit (CC-BY-4.0) on the website | Typecheck, `pnpm check`, `pnpm lint` green |

Stages 1 → 2 → 3 (language) and 0 → 4 (aligner) are independent and can run in parallel. 5 needs 2 and 4; 6 needs 5.

### Stage 0 result (2026-10-25): PASS

`pnpm eval:align-timing <db copy>` (with `KOKORO_DUR_MODEL` = the scratch duration-output Kokoro), run twice with
identical output. 84 panels from 6 series, 538 s of audio, 1324 words scored against Kokoro's own phoneme durations:

| model | word start median / p90 / max | word end median / p90 / max | speed (16 threads / 1 thread) | size |
|---|---|---|---|---|
| fp32 | 50 / 125 / 500 ms | 60 / 315 / 770 ms | 100× / 32× real time | 438 MB |
| int8 | 45 / 120 / 420 ms | 60 / 320 / 770 ms | 64× / 33× real time | 111 MB |

- **Ship int8:** same accuracy, a quarter of the download, and still well over 20× real time.
- The model is the HF port `ctaguchi/parakeet-hf-ctc-110m-en`, checked against NVIDIA's `.nemo`: identical tokenizer,
  and the sampled weights match exactly. Export: `tools/models/export-aligner.py`.
- **For stage 4:** the mel front end (`tools/evals/alignFeatures.ts`, within 6e-5 of the Python extractor) and a
  24→16 kHz resampler (the eval uses ffmpeg) must move into `main/`. Starts run about 30 ms late, which one constant
  can correct. Errors sit on the model's 80 ms frame grid.
- **Word ends are weaker** (p90 315 ms). Cues take their end from the next cue's start, and the last cue from the
  panel's speech end, so ends are barely used.
- Digits have no token in the vocab, so a word like "1990" gets no time and falls back to its neighbours. Stage 2's
  `speechExpansions` can spell numbers out for the aligner.

### Stages 1–3 result (2026-10-25): done, uncommitted

- The Hindi path is gone (code, checks, CLAUDE.md, docs/desktop). Every English prompt is byte-identical to before
  (26 fixtures, scratch diff).
- `shared/language/` + migration `0002_language_and_alignment` (additive: four ADD COLUMNs + one index). Narration
  reads and replaces are per language. `ENGINE_META.languages` and the `profileProblem` language gate are in.
- **`source_narration_id` is deliberately not a foreign key.** Re-narrating English deletes the old English rows, so an
  FK would refuse that (or cascade the other language away). A source id that isn't the panel's latest English row
  marks that row stale.
- Left for plan 26: `getLatestAudioResult(panelId)` doesn't filter by language. With two languages voiced on a panel it
  has to join through `narration_result_id`.
- `LanguageSpec.chunkEnd` ('…') exists because the old TTS splitter ends a chunk at an ellipsis and the narration
  splitter doesn't. Keeping both behaviours kept English identical.

### Stage 4 result (2026-10-25): done, uncommitted

- `ml/workers/align.worker.ts` (resample + mel + ONNX, CPU, 4 threads, one worker) behind `getAlignPool()`.
  `features/subtitles/align/{features,resample,parakeet,index}.ts`. The vocab is embedded (`vocab.json`, 10 KB). The mel
  filters are computed in code (1.9e-9 from the exported file). The model is `aligner-en` → `aligner_en_int8.onnx`.
- The eval now runs through the in-app code and the TS resampler (no ffmpeg). int8 word starts are 45 / 110 / 395 ms
  (median / p90 / max) after the `startOffsetSec` 25 ms correction, with 100% coverage. Speed on a loaded machine is
  21× real time on one thread and 32× on 16.
- A model that can't be resolved (not published, downloading, signed out) returns `unavailable` and never throws. An
  unpublished name is invisible to the model store, so it can't block sign-in or other downloads. **Publishing:**
  `aligner-en` with file `aligner_en_int8.onnx` (docs/INFRA.md) is the user's step.
- For stage 5: the text TTS speaks is built inside the private `synthesizeWaveform`
  (`transformProsody(expandTitlesForSpeech(cleanNarrationText(text)))`). Extract it into one exported helper that TTS
  and the aligner both call.

### Stage 5 result (2026-10-25): done differently, uncommitted

- **No `align` pipeline stage.** Alignment runs inside `synthesizePanelAudio` (tts/ttsSynth.ts `alignSpoken`), the one
  place every voiced panel passes, while the samples are still in memory. The stage, its jobs row, its UI tile and the wav
  re-read are all gone, and every engine, re-voice and refresh gets timings for free. New edge: tts → subtitles/align.
- `spokenText(text, language)` is the one function for what the voice speaks; the engine and the aligner both use it.
  Spoken words map one for one onto the displayed words, since prosody marks only add punctuation and
  `speechExpansions` are word for word.
- **No pause-detection fallback** (`pauses.ts` dropped). With the aligner covering every engine, a null `word_timings`
  falls back to splitting time by characters inside the panel (stage 6).
- Never fails voicing: no aligner, no model or a failed run stores nulls. "Unavailable" is logged once per session.
- Verified in the real app (`pnpm dev` + CDP): panel 8120 re-voiced by Kokoro got six timed words, tagged
  `parakeet-ctc-110m-en`.

### Stage 6 result (2026-10-26): done, uncommitted

- `features/subtitles/cues.ts` (pure, `panelCues`) is called by `video/subtitles.ts`. **The export stays in `video/`:**
  moving it would have made video ↔ subtitles a two-way edge (introRender imports SubtitleCue). `cuesFromClips` is gone.
- Words take their aligned time only when the stored spoken words match this text, so a panel re-narrated since it was
  voiced is estimated instead. One untimed word takes its neighbours' gap.
- **Packing only joins phrases that each fit on a line**, so a line never breaks inside a phrase. Found on real
  output: "…take each / other out of the sky. Cayenne goes first,".
- Real rows: chapter 201 (117 panels, all estimated) gives 241 cues, max line 42 chars, max cue 5.26 s. Before, one cue
  per panel ran up to 395 characters and 26 s.
- The save toast says "N captions · M panels estimated". There is no other UI.

## Paused: other languages (the agreed direction, not built here)

Recorded so the data shape above serves it. Nothing below is built until the user says so.

- **English is always made first and is the master.** Its narration, voice and panel timing are never changed to suit
  another language.
- **Another language is a re-narration, not a translation.** A separate model pass with its own prompt takes the
  English line for each panel and writes it naturally in the target language. It is told the English line's spoken
  length (seconds, and a word or syllable budget), so the new line fits the same slot. Stored as new
  `narration_results` rows (`language`, `source_narration_id`).
- **The other language fits the English slot.** Shorter: padded with silence inside the panel. Longer: sped up, within
  a cap. Still too long at the cap: re-narrated once more with a tighter budget. The English video is never padded or
  re-timed.
- **Output:** the English video, plus per language an `.m4a` track and an `.srt` for YouTube Studio (YouTube takes one
  audio file per language, each within ±1 s of the video's length,
  [help](https://support.google.com/youtube/answer/13338784)). Optionally, one MP4 carrying every track with language
  tags.

## Decided

**Attribution** for the CC-BY model goes on the website (apps/web), not in the app (user, 2026-10-25). Stage 7.

## Out of scope

Burned-in or karaoke captions, and non-English vision/story memory.
