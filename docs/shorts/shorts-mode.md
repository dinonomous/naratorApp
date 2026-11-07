# Shorts mode — what Narrator needs

Written 2026-11-07 after building Short 01 (`rv-short-01.md`) end to end from the app's own parts. The prototype
is `prototype/` (`voice.mjs` → `render.mjs`); it ran outside the app against the dev data and produced
`~/Videos/narrator-shorts/short01_rv_{music,voice_only}.mp4` (1080×1920, 30 fps, 69 s, −14 LUFS) in ~2 min.

## What the prototype reused, unchanged

| App part | Used for |
|---|---|
| `app/ml/workers/kokoro.worker.js` (voice `am_liam` + `am_michael` blend, per-line tension/speed) | narration |
| `app/ml/workers/align.worker.js` + `features/subtitles/align/{ctc,tokenize}.ts` | word timings → cut points + captions |
| chapter image strips + `panels.bbox_*` | panel crops |
| library music (`Reawakening.mp3`) + `music_analysis.lead_in_seconds` | placeholder bed |
| `video.watermark` image asset | watermark |
| series cover asset | end card |
| scene.ts's model (blur-fill background + moving foreground, per-frame `scale`/`overlay` expressions) | every shot |

Everything else was new code: a 9:16 layout, mid-line cuts, captions, SFX, ducking/silence, loudness.

## The gaps, in build order

### 1. The frame is a constant — make it a parameter
`kenBurnsGeometry.ts` hardcodes `OUT_W=1920, OUT_H=1080, FPS=24`; `scene.ts`, `videoRender.ts`,
`renderEndCredits`, `videoConcat.ts` and `watermark.ts`'s `markBox` all assume it, and so does the editor's
`previewCompositor`. Add a `frame` (`landscape` 1920×1080@24 | `vertical` 1080×1920@30) that flows from the
caller into `computeKenBurnsGeometry`/`buildScene`, and extend `tools/checks/scene.check.ts` to compare both
backends in both frames. Nothing else in Shorts works until this lands.

### 2. A vertical layout
For 9:16 the panel goes **full-bleed at frame width** (no shadow card, no side margin), over a heavier blur
(prototype: sigma 40, brightness 0.42). A panel taller than the frame **rides** top→bottom (or bottom→top).
Shorts crop from `bbox` with optional top/bottom trims, never from the 16:9 `trim_bbox`/auto frame;
`framingPresets.ts` already has a 9:16 preset, so the auto-framer (`cast/framing.ts`) can propose those trims.

### 3. Motion and transitions
`VIDEO_EFFECTS` lacks what shorts lean on. Add to scene.ts (Tracks already support both backends):
- `snap` — zoom +12% in 0.35 s (ease-out), then a slow drift;
- `pan-up` beside `vertical-pan`;
- `shake` — a decaying offset on x/y (`16·sin(2π·13t)·e^(−6t)`);
- a `flash` transition (`fade=t=in:color=white`, 0.22 s) — `TransitionSpec` is a union built for this.

### 4. Shots are not narration lines
Today one clip = one panel = one narration line with its own audio. A short cuts **mid-line, on a word**
(~35 cuts over 21 lines). Model a short as *lines* (text + voice) and *shots* (panel, from-word, motion,
crop, flash/shake) on one timeline; shot boundaries come from the line's aligned `word_timings`. Render shots
video-only, concat, then mux one narration track — the prototype's shape, and the same "mix once after
concat" rule `audioMix.ts` already follows.

### 5. The script writer
A new graph, shaped like the range intro (`video/introGraph.ts`: fixed nodes, no tool calls — the user's
standing preference): **scope** (story memory lines + chapter narration + panel visions for the slice) →
**write** (hook-first, 210–250 words, one complete mini-arc, ends "The name is ___." or a PART-2 cliffhanger,
each sentence with panel refs + motion) → **check** → **revise once**. One `normalizeShortScript` validator,
used by the generator (drop bad beats) and the editor (refuse bad saves), like `introScript.ts`:
panel ids exist and aren't `text_only`, word count and wps in range, cut words exist, names follow the
series hints. Rules come from `docs/shorts/format.md`. Per-series hook sheets (`raising-villains.md`) are
what this graph should produce as its first step.

### 6. Captions — rasterize, don't use libass
The prototype burned ASS through libass. **The app runs the machine's ffmpeg** (`FFMPEG_PATH` or `ffmpeg`),
which may lack libass/freetype — the same reason `watermarkRender.ts` draws text with sharp. So: build caption
states from word timings (1–3 words, break on punctuation or >14 chars, active word yellow, key words red),
rasterize each state to a transparent PNG with sharp, overlay with `enable='between(t,a,b)'`. Bundle one
condensed bold font (the prototype fell back to Liberation Sans Narrow Bold; variable fonts misbehave —
see the watermark Pango trap). Keep captions out of the platform UI: nothing in the bottom ~20% or right ~15%.

### 7. SFX
There is no SFX library. The prototype synthesized ten presets with ffmpeg `lavfi` (boom, thud, whoosh,
riser, chime, sting, splash, buzz, heartbeat, pop) — good enough to time, thin to the ear. Ship a small
CC0 pack, or keep the presets as a fallback. The script carries cues as `{kind, atWord}`; risers end on
the word, whooshes lead it by 0.15 s.

### 8. Music, ducking, loudness
- `audioMix.ts` places layers but has no **automation**: add gain windows (duck under voice, silence for a beat).
- Normalize the final mix to **−14 LUFS, −1.5 dBTP** (`loudnorm`); the pipeline only measures loudness today
  (`music/measure.ts`).
- **Export two files**: with the library bed, and voice+SFX only. Trending Instagram/TikTok audio has to be
  added *in the app* (licensing, and the audio page is what gives the trend reach).

### 9. Storage, UI, MCP
- A `shorts` table (series, source chapters, title, script JSON, status, video assets ×2, post copy) +
  `features/shorts/` (`graph.ts`, `script.ts`, `render.ts`, `router.ts`). Not a per-chapter stage: like the
  range intro, it's a series-level artifact. Assets go in `assetUsage.ts` + the sweep (db.check pins it).
- A **Shorts** tab on the series: candidates → script editor (line ↔ shots, drag the cut word) → vertical
  monitor preview → render → export both files + caption/hashtags.
- MCP: `generate_short` / `render_short`, so a harness can write the script as the model.

## Known prototype issues to carry over
- Panels are ~800 px wide, upscaled 1.35× to 1080 — slightly soft. Nothing to do short of better sources.
- The source's own scanlation tags (ASURASCANS on ch1 p99 and the series cover) have to be cropped per shot.
- Kokoro at speed 1.1–1.22 lands at 3.0–4.4 wps per line, 3.5 overall — on target without retiming.

## v2 learnings (2026-11-07, `prototype/v2/`)

- **Frames, not panels.** Every ch1 panel already had a hand `trim_bbox`, most at 9:16: crop the frame, then lay
  it out. That is the input a Shorts render should take.
- **Music sync is analysis, not guesswork.** `analyze.mjs`: decode once, bass band (<150 Hz) RMS in 10 ms frames →
  drops = largest 0.5 s-after / 1 s-before energy ratio; tempo = autocorrelation of bass onsets (Montagem Alquimia:
  109 BPM, drops at 26.02 / 61.00 / 100.35 s). Then: pick the track offset so the big drop lands on the reveal shot,
  cut onto the other drop, snap every other cut to a bass onset within ±120 ms.
- **Let the drop breathe.** A voice line that starts ON the drop gets ducked under it (measured +1.8 dB bass jump
  instead of +11.7). Lead the drop by one beat before the voice, and duck gently (sidechain ratio 4, threshold 0.05).
- **Kokoro can carry it** with per-line speed (0.9 for a one-word reveal, 1.3 for a montage) and emotion-voice
  blend (0 for jokes, 0.35–0.5 for the dark lines), plus held gaps before the beats.
