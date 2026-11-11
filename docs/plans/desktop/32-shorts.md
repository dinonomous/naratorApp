# 32 — Shorts mode: 9:16 recap reels made by the app

**Planned 2026-11-07, revised 2026-11-10 after the user's review. S1–S8 built and verified 2026-11-10/11 (uncommitted);
Sentence breaks fixed 2026-11-11 (each Kokoro sentence segment is now trimmed, ~0.3 s breaks instead of ~0.85 s; words now 160–195 at ~4 words/s). S9 half built: the Shorts tab (list + New short card) is in; the short editor (mockup screen 2) is not.** Verified by real renders in the dev app (Short 02 fixture; shorts #2 and #3 written by
subagents through MCP alone: accepted first try, 47–50 s, −14.2 LUFS, drop +11.9 dB; the writer read ~16k tokens
after the S8 fixes, ~45–50k before). S7's app writer is checked with a stub model only: its first paid run waits for
budget. Findings while building S1–S2b: the prototype's drop times were 0.23 % late (a 110-sample hop counted
as 10 ms; Alquimia's drops are really 25.95 / 60.85 / 100.12 s), and Kokoro narration measures −20.3 to −21.3 LUFS,
not the −16 the music config assumed, so beds sat 9 LU under the voice instead of 14. Source material: `docs/shorts/`
(format research, the Raising Villains sheet, Short 01 v1–v5, Short 02, and `shorts-mode.md`, the gap list). The
approved reels are `short01_v5_alquimia.mp4` (`docs/shorts/prototype/v2/`) and Short 02 (`prototype/short02/`):
the prototypes are what this plan productizes.

**Two phases. Phase 1 is a working Shorts mode built only from parts the app already has, extended where needed.
Phase 2 adds improvements as reusable tools (services other features and the MCP harness call too), each one
dropped into a seam Phase 1 leaves for it.** Nothing in Phase 2 changes the script format or the render.

## Decisions (from the 2026-11-10 review)

| # | Decision | Why |
|---|---|---|
| 1 | **The whole script is voiced in ONE Kokoro call**, then aligned. No per-panel or per-line voicing. | Per-panel voicing gave Kokoro fragments: each was started and ended on its own, slowed by the emotion pacing (down to 0.84), and the reel sounded like 0.5x with broken voice. The worker already splits text over 510 phonemes at sentence ends with 200 ms gaps (`kokoro.worker.ts`), so one call reads like one narration. |
| 2 | **No Whisper.** Word times come from the app's own aligner (`alignSpoken`, parakeet CTC). | The text is known; transcribing it again could only mishear names. |
| 3 | **Write and tag are separate calls, like the long video.** `narrate` writes freely, then `tag` assigns panels to word ranges (`features/narration/graph.ts`). | The narrator keeps its freedom; "the words are always the source's; tag only chose the range". Tag works on text, so it runs before voicing; the aligner turns word numbers into seconds afterwards. |
| 4 | **One voice speed per short** (the series profile's speed × the user's knob). Per-line `speed`/`tension` dropped. | Follows from 1. Pauses survive: silence inserted at sentence ends after voicing, so prosody is untouched. |
| 5 | **One drop per short, chosen by the user** from the track's detected drops. `drop1` and the two-drop gap stretching are cut. | The two-drop timeline was the most complex code in the prototype for the smallest gain. Add it back if missed. |
| 6 | **A Shorts tab on the series**, beside Narration and Settings: list, new short, drop picker, script editor, render, play. Mockup (light + dark) before code. | The user picks the script and the drop before rendering. "Generate another" keeps the old draft: choosing = keeping one. |
| 7 | **A free-text `direction` per short** ("comedy, the misunderstandings", "open on the betrayal") steers the writer, like `thumbnail_prompt`. | |
| 8 | **Motions are `VideoEffect`s** (push-in, pull-back, none, vertical-pan, + new `snap`), and the new `flash` is a `TransitionSpec`. | One motion vocabulary for the long video and shorts; the long-video editor gets `snap` and `flash` for free. |
| 9 | **The frame becomes a parameter of the existing scene engine**, not a second renderer. | `scene.ts` is THE look of a clip; a shorts-only filter chain would duplicate it. `SceneSpec.frame` already exists; the constants in `kenBurnsGeometry.ts` are what's left. |
| 10 | **Captions are rasterized PNGs**, using the watermark's text rasterizer and the Figtree Bold that already ships (`resources/fonts`). No font download. | The machine's ffmpeg may lack libass (same reason the watermark avoids `drawtext`). |
| 11 | **Panel search by TEXT embeddings of the vision descriptions: Phase 2, as a shared tool.** CLIP image embeddings rejected for this. | The writer needs meaning, which only the vision text has. Search shrinks what tag sees ~5x and makes `direction` search the whole series. Details in T1. |
| 12 | **SFX and music must be click-click-click:** a built-in, delivered pack; the user flips a switch or picks a vibe, never manages files. Phase 2. | A library the user maintains is a bolt-on. Details in T2/T3. |
| 13 | **Timing stays DSP** (the prototype's bass analysis, which the user says works well). Mood ("how it feels") comes from a model: Phase 2. | No model beats the DSP's 10 ms drop times; models are good at mood. Details in T3. |
| 14 | **Every audio source is measured, and levels are set as ratios to the narration** (`shared/media/loudness.ts`, stage S2b). | Today only music is measured (to −30 LUFS, `bedGain`); narration is *assumed* to be −16 LUFS, SFX get a hand gain, and the long video's final mix isn't normalized. A hot master and a quiet one must land at the same place relative to the voice. |

## Architecture

```
Shorts tab / MCP ──► features/shorts/graph.ts ──► shorts row ──► pipeline/shortsRender.ts ──► 2 × mp4
 (range, direction,   write → tag → check →        (script JSON,    voice once → align → timeline →
  music, drop)        revise once                   knobs)          clips → captions → mix → export
                         ▲                                              ▲        ▲         ▲
             story memory, chapter lines,                       scene.ts +   Kokoro +   music
             vision text (repositories)                         renderPanel  aligner    analysis
                         ▲                                      Clip
                  [T1 panel search]                                      [T2 sound pack] [T3 mood]
```

| Code | Place | Owns |
|---|---|---|
| `features/shorts/script.ts` | feature, import-free | `ShortScript` types, `normalizeShortScript` (the one validator), `parseShortScript` |
| `features/shorts/brief.ts` | feature | the text a writer reads (app graph and MCP alike) |
| `features/shorts/graph.ts` + `prompts.ts` | feature | the writer: deps injected like `introGraph.ts`, runs under plain node in checks |
| `features/shorts/timeline.ts` | feature, pure | aligned words + script + beats → shot list with start/end seconds |
| `features/shorts/router.ts` | feature | `shorts.*`: list / get / create / update / delete / generate |
| `features/shorts/shorts.config.ts` | feature | every number below |
| `pipeline/shortsRender.ts` + `pipeline/routers/shorts.ts` | pipeline | the render and its router: it uses video, tts, subtitles and music, so it is orchestration, like `rangeRender.ts` |
| `mcp/tools/shorts.ts` | mcp | `get_short_brief`, `create_short`, `update_short`, `render_short` |
| `renderer/pages/library/series/shorts.tsx` + `components/series/shorts/` | renderer | the Shorts tab |

New feature edges (add to CLAUDE.md's list when built): **shorts → narration** (`clampToDisjointRanges`,
`coverAllSegments`), **shorts → video** (the `VideoEffect` type). The render reaches tts/subtitles/music/video
from `pipeline/`, so it adds none.

## The script (what the writer and tag produce together)

```ts
interface ShortScript {
  chapters: number[]                // chapters the short draws on (Short 02 spans 1, 4, 8 … 38)
  sentences: {
    text: string                    // voiced as written; no series name, ever
    pauseBefore?: number            // held silence before this sentence (s)
    drop?: true                     // the chosen music drop lands one beat before this sentence
    red?: string[]                  // caption words drawn red
    shots: { panelId: number; atWord: number; effect: VideoEffect; flash?: boolean }[]
  }[]
  cta: string                       // default "Full recap's on my channel. Link in description."
  postCopy: string
}
```

`normalizeShortScript` is the one validator (generator drops bad beats, editor refuses bad saves), like
`introScript.normalizeScript`: every `panelId` is in `chapters` and not `text_only`; `atWord` is inside its
sentence; each sentence's first shot has `atWord` 0; shots in a sentence are in word order; 150–260 words in
total; exactly one `drop`; the series title appears nowhere (case-insensitive).

## Phase 1 — a working Shorts mode

Each stage leaves `pnpm typecheck`, `lint` and `check` green. No paid calls in checks. Stages build on existing
code; "extend" means the existing function gains a parameter or a case, never a copy.

| # | Stage | Reuses / extends | Done when |
|---|---|---|---|
| S1 | **Frame + vertical layout + snap + flash.** `kenBurnsGeometry` takes the frame (`landscape` 1920×1080@24, `vertical` 1080×1920@30) instead of `OUT_W/OUT_H/FPS`; `buildScene` gains a `full-bleed` layout (panel at frame width over blur sigma 40 / brightness 0.42, a frame taller than the screen rides it); `snap` joins `VIDEO_EFFECTS` (+12 % in 0.35 s, ease-out, then drift); `flash` joins `TransitionSpec` (white, 0.22 s). `markBox` and `previewCompositor` read `spec.frame`. Shorts crop the panel's frame (`effectiveTrim`), else its `bbox` | extends `scene.ts`, `kenBurnsGeometry.ts`, `effects.ts`, `watermark.ts`, `previewCompositor.ts` | `scene.check.ts` compares both backends in both frames; a landscape clip rendered before and after is byte-identical |
| S2 | **Beats and drops.** Port `prototype/v2/analyze.mjs` into a pure `music/beats.ts` (bass < 150 Hz RMS at 10 ms; drops = largest 0.5 s-after / 1 s-before ratio, ranked; tempo by onset autocorrelation; onset list). `analyzeAudioFile` adds one ffmpeg decode to mono f32; results stored on `music_analysis`; `MUSIC_ANALYZER_VERSION` bump | extends `music/analysis.ts`, `measure.ts`, `musicAnalysis` repo | `musicBeats.check.ts` on a synthetic track with a known drop and BPM; `eval:music-beats` reads Montagem Alquimia as 109 BPM, drops 26.02 / 61.00 s |
| S2b | **Loudness.** `shared/media/loudness.ts` (shared: music, video, tts and shorts all need it). `measureLoudness(file)` = one ffmpeg `loudnorm=print_format=json` pass → integrated LUFS, true peak, LRA (the parser moves here from `music/measure.ts`). `levelGain(measured, role, voiceLufs)` → linear gain that puts a source at its role's offset from the MEASURED narration (`MIX_LEVELS`: music bed −14 LU, SFX −6 LU, both tunable), capped so the source's true peak stays under −1 dBTP. `masterArgs(measured, target)` = two-pass linear loudnorm for the final file (linear keeps the dynamics; one-pass dynamic mode pumps). `bedGain` is rebuilt on `levelGain`, so music keeps one rule. Narration is measured once per render on the voiced track (shorts: the one-pass voice; long video: the concatenated narration). | replaces the loudnorm parsing in `music/measure.ts`; `bedGain`, `mixAudioLayers` | `loudness.check.ts`: gain maths and peak cap on fixtures; a −7.5 LUFS and a −26 LUFS track land within 1 LU of the same bed level against a measured voice |
| S3 | **Data + validator.** `shorts` table (id, series_slug, title, status `draft·rendering·rendered·failed`, direction, script JSON, music_asset_id, drop_index, music_gain, voice_speed, video_asset_id, voice_only_asset_id, render_key, error, created/updated). Assets added to `assetUsage.ts` + the sweep | the `chapter_ranges` intro pattern (`intro_key`, startup reclaim of `rendering`) | `db.check.ts` pins the FKs and the usage/sweep agreement; `shortScript.check.ts` covers every validator rule |
| S4 | **Voice + timeline.** `ttsSynth` exports `synthesizeAligned(text, profile, speed)` → samples + word timings (`synthesizeWaveform` + `alignSpoken`); `synthesizeAdHocAudio` is rebuilt on it. Pure `shorts/timeline.ts`: sentence ends from the words, `pauseBefore` silence spliced in, the drop placed one beat before its sentence, each cut at its word's start snapped to a bass onset within ±120 ms | extends `tts/ttsSynth.ts`; `subtitles/align` unchanged | `shortTimeline.check.ts`: splice, drop lead and snapping on fixture word timings |
| S5 | **Render.** `pipeline/shortsRender.ts`: voice once (S4) → timeline → one video-only clip per shot (`renderPanelClip`, audio made optional) → `ffmpegConcat` → caption overlay (S6) → music as one `AudioLayerClip` at the offset that lands the drop, through `mixFilterGraph` at `levelGain` (S2b) with a new sidechain-duck option (ratio 4, threshold 0.05; +2.5 dB after the drop, the v5 0.12 → 0.16) → two-pass `masterArgs` to −14 LUFS / −1.5 dBTP → watermark (`prepareWatermark`) → two exports (with music, voice only). `render_key` = script + knobs + voice profile, so an unchanged short isn't re-rendered | `videoRender.ts`, `videoConcat.ts`, `audioMix.ts` (ducking becomes available to long videos too), `watermarkRender.ts` | renders a fixture short; the drop's bass jump ≥ +8 dB at its mark, measured in the check as in the prototype |
| S6 | **Captions.** Grouping (1–3 words, break on punctuation or > 14 chars, active word yellow, `red` words red) is a pure function beside `subtitles/cues.ts`. The watermark's text rasterizer is extracted into one exported `renderTextPng` that the watermark and captions both call. Caption PNGs play as one overlay stream via an ffconcat list with durations; y ≈ 1190 px, never in the bottom 20 % / right 15 % | `subtitles/cues.ts`, `watermarkRender.ts`, Figtree Bold | `shortCaptions.check.ts` (grouping + timing); the overlay renders on an ffmpeg without libass |
| S7 | **Writer + brief.** `graph.ts`: **scope** (pick chapters from story memory lines + chapter `line`s + `direction`; a few hundred tokens) → **write** (`narrate` slot: the sentences, hook first, 150–260 words) → **tag** (`general` slot, as narration's tag: each sentence's words split into panel ranges; output through `clampToDisjointRanges` + `coverAllSegments`, `atWord` = range start; candidates in Phase 1 = the panels that became clips in those chapters' long videos) → **check** (`normalizeShortScript`) → **revise once**. `brief.ts` builds the same text for MCP | the `introGraph.ts` shape; narration's tag helpers | `shortsGraph.check.ts` with a stub model; one real generate on a narrated chapter range (paid, one run: the user's go first) |
| S8 | **Routers + MCP.** `shorts.*` CRUD + `generate`; `pipeline/routers/shorts.ts` `render` + progress events; MCP `get_short_brief` / `create_short` / `update_short` (validated) / `render_short` (async, returns status) + the format rules as one MCP prompt (`docs/shorts/format.md` cut to rules) | `mcp/tool.ts`, `mcp/prompts.ts`, the plan-30 run shape | Claude Code makes and renders a short over MCP alone; the tokens it used are recorded here as the baseline |
| S9 | **Shorts tab.** Mockup first (light + dark), then: list of shorts (frame, length, status) → New short (chapter range, direction, track from the library) → drop picker (waveform with detected drops; click one) → Generate / Generate another → script editor (sentences; a panel strip under each; click a word to cut; effect, flash, red words) → music level + voice speed → Render → play the file, reveal, copy post text | the series tab layout, `LoadingState`, the Videos tab's player | clicked through in the dev app, light and dark screenshots |

Order: S1, S2 and S2b in parallel → S3 → S4 → S5 + S6 → S7 → S8 → S9.

## Phase 2 — improvements as reusable tools

Each tool is a service with its own module, check and MCP surface, and more than one consumer. Each drops into a
seam Phase 1 already has; none changes the script format or the render.

| # | Tool | What it is | Consumers | Gate before building |
|---|---|---|---|---|
| T1 | **Panel search** (`shared/search/`) | A local text-embedding model (`bge-small-en-v1.5`, MIT, ~35 MB int8, 384-d; delivered like the other models) run on onnxruntime-node in a piscina worker, with a WordPiece tokenizer written beside the aligner's (no transformers.js: it would bring a second onnxruntime). `panel_text_embeddings` keyed by the vision result row (re-running vision re-embeds; old rows backfill on first use), written when vision writes. `searchPanels(series, query, {chapters?, k})` = brute-force cosine over the series in memory (~10k × 1.5 KB). English only (plan 25). | shorts **tag** gets each sentence's top 8 + their reading-order neighbours instead of every clip panel (~24k → ~4.5k tokens); `direction` searches the whole series; MCP `search_panels`; thumbnail shortlist; range-intro `pickScene` | free local eval: do a chapter's narration sentences retrieve the panels the long video's tag gave them? Build if recall@8 is high |
| T2 | **Sound pack** | A curated CC0 SFX pack (~30–50: boom, hit, whoosh, riser, sting, heartbeat, gasp…), from Kenney (CC0) and hand-picked CC0 Freesound sounds, published as one versioned blob through `features/models` delivery and unpacked into userData. A fixed `SFX_KINDS` list; the script gains `sfx?: {kind, atWord}[]` per sentence; placement and levels go through `audioMix` layers. Sonniss rejected: no redistribution as a library. | shorts (one switch: Sound effects on/off); the long-video editor's sound picker; the writer prompt (kinds only, never files) | licences of every file recorded in the pack manifest |
| T3 | **Music mood** | CLAP (LAION; ONNX audio encoder ~116 MB) scores each track against a word list ("epic", "tense", "melancholy", "comedic"…) at analysis time, stored on `music_analysis`; the scores map onto narration's `EMOTIONS`, so an imported track is auto-tagged into `music_tracks`. Plus a small built-in CC0 track set, pre-analysed, delivered like T2. Essentia rejected (CC BY-NC-SA). | shorts music picker by vibe ("a tense track"); the music scorer and its library page (no hand tagging); MCP | confirm the exact CLAP checkpoint's licence; a listening check on the user's library |
| T4 | **Downbeats** (only if cuts ever feel off) | Beat This! (ISMIR 2024, MIT code + weights, ONNX exists) adds downbeats to `music_analysis`; the timeline prefers them when snapping | shorts timeline; future beat-cut long videos | the user hears a problem with onset snapping |
| T5 | **Polish** | vertical preview in the editor monitor (S1 already made the compositor frame-aware); a cover image (frame + 2–4 words inside the centre 3:4, via `renderTextPng`) | shorts; thumbnails | |

## Defaults (`shorts.config.ts`), from the approved reels

| Knob | Value | Source |
|---|---|---|
| Frame | 1080×1920, 30 fps | format research |
| Length target | 50–60 s (150–260 words) | user ("under 1 min") |
| Captions | all caps, 1–3 words, active yellow, key words red, y ≈ 1190 px, out of the bottom 20 % / right 15 % | research + v1 fixes |
| Voice | series profile, one speed per short (× the user's knob) | review 2026-11-10 |
| Music | ducked, gain 0.12 → 0.16 after the drop | v5, approved ("lower" ×3) |
| Drop lead | one beat before its sentence | v2: on the line it was swallowed (+1.8 dB vs +11.7) |
| Series name | never in voice, captions or cover; CTA to the channel | user |

## Not in this plan

- **Posting to Instagram/TikTok/YouTube.** Exports only.
- **Downloading trending audio.** The voice-only export is for adding it inside the platform (licensing, and the
  audio page is what gives the trend reach).
- **ElevenLabs.** Kokoro. A speech engine is already a port (`tts/engines`) if that changes.
- **CLIP image embeddings of panels.** Rejected for search (decision 11); revisit only for near-duplicate removal
  if the brief needs it after T1.

## What the user has to do

| When | What |
|---|---|
| S7 | go-ahead for the one paid verification generate |
| S9 | approve the Shorts tab mockup |
| T1–T3 | go-ahead before each Phase 2 tool; T2/T3 approve the pack contents and their licences |
| any | music files for Phase 1 (the prototypes used Montagem Alquimia) |
