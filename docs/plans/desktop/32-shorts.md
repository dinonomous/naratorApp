# 32 — Shorts mode: 9:16 recap reels made by the app, written by any model in a few thousand tokens

**Planned 2026-11-07. Nothing built.** Source material: `docs/shorts/` (format research, the Raising Villains
sheet, Short 01 v1–v5, and `shorts-mode.md`, the gap list). The approved reel is `short01_v5_alquimia.mp4`, made by
`docs/shorts/prototype/v2/`: that prototype is the reference this plan productizes.

## Why build it into the app

Short 01 cost one long conversation: reading ~500 KB of narration, viewing ~60 panel images, writing render code,
analysing the music by hand, and five render passes. Most of that is not judgement. It is reading data, picking
panels and running ffmpeg, and the app can do it with no model at all.

**The target: a model's whole job for one short is to read a compact brief (≤ 8k tokens in) and return a script
(≤ 2k tokens out).** Everything else is the app's code: voicing, alignment, frames, motion, captions, music sync,
mix and export. That works the same for the app's own LLM slot, Claude Code over MCP, or Codex. It's the rule
plans 23 and 30 already follow: the harness answers requests and the app does the work.

| Step | Prototype (Short 01) | Shorts mode |
|---|---|---|
| Find the story and hooks | read all 60 chapters' narration | app: story memory lines + chapter `line`s + per-panel one-line visions, in the brief |
| Pick panels | view images one range at a time | app: brief lists each panel with frame ratio, text-only flag, faces; images only on request |
| Write the script | free text, then hand-mapped to panels | model returns script JSON (lines → shots → cut word) |
| Voice + timing | ad-hoc worker calls | `synthesizeWaveform` + `alignSpoken` |
| Music sync | hand analysis | `music_analysis` stores beats and drops; the render places the drop |
| Render, captions, mix | prototype scripts | `pipeline/shortsRender.ts` |
| Fix-ups ("music lower", "voice faster") | full re-render by hand | edit two fields, re-render |

## Shape

```
features/shorts/          script.ts (types + normalizeShortScript, import-free)
                          brief.ts (the compact context a model reads)
                          graph.ts (the app's own writer: fixed nodes, no tool calls)
                          router.ts (shorts.* tRPC), shorts.config.ts (every number below)
pipeline/shortsRender.ts  voice → align → shots → captions → music → mix → export
                          (orchestration: it uses video, tts, subtitles, music, so it lives in pipeline/, like rangeRender.ts)
features/video/scene.ts   frame becomes a parameter; new motions + flash transition
features/music/analysis.ts beats + drops (MUSIC_ANALYZER_VERSION bump)
mcp/tools/shorts.ts       get_short_brief / create_short / update_short / render_short
renderer: series → Shorts tab
```

## The script (the only thing a model writes)

```ts
interface ShortScript {
  slice: { fromChapter: number; toChapter: number }
  lines: {
    text: string                    // what the voice says; no series name, ever
    speed?: number                  // Kokoro speed for this line (0.9 reveal … 1.3 montage)
    tension?: number                // emotion-voice blend 0..0.5
    gapBefore?: number              // held breath before a beat (s)
    mark?: 'drop1' | 'drop2'        // where the music drops land
    red?: string[]                  // caption words drawn red
    shots: { panelId: number; atWord: number; motion: Motion; flash?: boolean; shake?: boolean }[]
  }[]
  cta: string                       // default "Full recap's on my channel. Link in description."
  postCopy: string
}
type Motion = 'push' | 'snap' | 'pull' | 'hold' | 'pan-down' | 'pan-up'
```

`normalizeShortScript` is the one validator (like `introScript.ts`). The generator drops bad beats and the
editor refuses bad saves. Its rules:
- every `panelId` is in the slice and not `text_only`;
- `atWord` is inside the line;
- 150–260 words in total;
- the first shot of each line has `atWord` 0;
- exactly one `drop2` and at most one `drop1`;
- the series title doesn't appear in any line (case-insensitive).

## Stages

Each stage leaves `pnpm typecheck`, `lint` and `check` green. No paid calls in checks.

| # | Stage | Done when |
|---|---|---|
| S1 | **Frame as a parameter.** `kenBurnsGeometry`/`buildScene`/`videoRender`/`videoConcat`/`markBox`/`previewCompositor` take `frame` (`landscape` 1920×1080@24, `vertical` 1080×1920@30) instead of `OUT_W/OUT_H/FPS` | `scene.check.ts` compares both backends in both frames; every existing render is byte-for-byte unchanged in `landscape` |
| S2 | **Vertical layout + motion.** Full-bleed panel at frame width over blur (sigma 40, brightness 0.42); a frame taller than the screen rides it. New motions `snap` (+12 % in 0.35 s, ease-out), `pan-up`, `shake` (decaying offset), transition `flash` (white, 0.22 s). Shorts crop the panel's **frame** (`effectiveTrim`), falling back to its `bbox` | `scene.check.ts` covers each motion; one vertical clip rendered from a fixture panel |
| S3 | **Music analysis.** `analysis.ts` adds, from the same single decode: bass-band (< 150 Hz) RMS at 10 ms; drops (largest 0.5 s-after / 1 s-before ratio, ranked); tempo (onset autocorrelation); onset list. Stored on `music_analysis` | `musicAnalysis.check.ts` on a synthetic track with a known drop and BPM; Montagem Alquimia reads 109 BPM, drops 26.02 / 61.00 s |
| S4 | **Data + validator.** `shorts` table (id, series_slug, title, status, script JSON, music_asset_id, music_gain, voice_speed_scale, video_asset_id, voice_only_asset_id, cover_asset_id, created/updated). `normalizeShortScript`. Assets added to `assetUsage.ts` + the sweep | `db.check.ts` pins the FKs; `shortScript.check.ts` covers every rule |
| S5 | **Render.** `pipeline/shortsRender.ts`, the prototype's order: per-line voice (series voice profile + line speed/tension × `voice_speed_scale`) with `alignSpoken` → timeline (gaps; stretch the gaps between `drop1` and `drop2` ≤ 1.6 s so both drops land) → shots cut on aligned words, snapped to a bass onset within ±120 ms, `drop2` leading its line by one beat → per-shot clips → concat → captions → music (offset so `drop2` lands, sidechain duck ratio 4 / threshold 0.05, `music_gain` default 0.12/0.16) → loudnorm −14 LUFS / −1.5 dBTP → watermark → two exports (with music, voice only) | renders the Short 01 script from fixtures; drop 2 bass jump ≥ +8 dB at its mark (measured in the check, as in the prototype) |
| S6 | **Captions without libass.** The app runs the machine's ffmpeg, which may lack libass (the watermark avoids `drawtext` for the same reason). Caption states (1–3 words, break on punctuation or > 14 chars, active word yellow, `red` words red) are rasterized by sharp to PNGs and played as one overlay stream via an ffconcat list with durations. A bundled static condensed bold font (OFL); the user approves the download | `captions.check.ts`: chunking + timing; the overlay renders on a machine-like ffmpeg without libass |
| S7 | **Brief + MCP.** `get_short_brief(slug, chapters)` returns: series hints, story memory lines, each chapter's `line`, and per panel `{id, chapter, scene (≤ 20 words), frameRatio, textOnly, faces}`. Images only via `get_chapter_content`. Plus the format rules as one MCP prompt (`docs/shorts/format.md` cut to the rules). `create_short` / `update_short` (validated) / `render_short` (async, returns status) | Claude Code makes a short from `get_short_brief` alone; the tokens it used are recorded in the plan as the baseline |
| S8 | **The app's own writer.** `graph.ts`: scope (pick the slice + hook from story memory) → write (script JSON against the schema) → check (`normalizeShortScript`) → revise once. Slot `narrate`. Same brief as MCP | one generate on a chapter that already has narration (paid, one call: the user's go first) |
| S9 | **Shorts tab.** List, script editor (lines; shots per line with frame thumbnails; cut-word picker; motion; red words), music picker with drops drawn on the waveform, **music level** and **voice speed** controls (the two knobs the user asked for in v3–v5), vertical preview in the editor monitor, render, reveal file, post copy | clicked through in the dev app, light and dark screenshots |
| S10 | **Cover** (optional). 1080×1920 from a frame + 2–4 word text inside the centre 3:4 (the Instagram grid crop), drawn by the watermark's text rasterizer | renders from a fixture |

Order: S1 → S2 → S3 (independent, can go next to S2) → S4 → S5 → S6 → S7 → S8 → S9 → S10.
S1 is the only change to existing renders, and it must leave them identical.

## Defaults (`shorts.config.ts`), from the approved reel

| Knob | Value | Source |
|---|---|---|
| Frame | 1080×1920, 30 fps | format research |
| Length target | 50–60 s | user ("under 1 min") |
| Captions | all caps, 1–3 words, active yellow, key words red, y ≈ 1190 px, kept out of the bottom 20 % / right 15 % | research + v1 fixes |
| Voice | series profile (am_liam), line speed 0.9–1.3, tension 0–0.5 | v2, approved |
| Music | ducked, gain 0.12 → 0.16 after drop 2 | v5, approved ("lower" ×3) |
| Drop lead | drop 2 one beat before its line | v2: on the line it was swallowed (+1.8 dB vs +11.7) |
| SFX | none | user: "remove the sound effects" |
| Series name | never in voice, captions or cover; CTA to the channel | user |

## Not in this plan

- **SFX library.** The user dropped SFX. The script has no SFX field until they ask.
- **Trending-audio download.** The user supplies the track (or adds Instagram audio to the voice-only export).
  The app analyses whatever file it gets.
- **Posting to Instagram/TikTok/YouTube.** Exports only.
- **ElevenLabs.** The user chose Kokoro. A speech engine is already a port (`tts/engines`) if that changes.

## What the user has to do

| When | What |
|---|---|
| S6 | approve downloading one OFL condensed bold font into `resources/fonts` |
| S8 | go-ahead for the one paid verification generate |
| any | supply music files (the prototype used Montagem Alquimia) |
