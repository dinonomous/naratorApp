# Video

Renders a chapter's panels into a 1080p Ken Burns clip sequence with the narration audio, mixes any placed sound layers, concatenates to one chapter video, and rebuilds the series' full recap; also owns subtitles, the effects picker and the editor's audio-layer CRUD. A [pipeline](../pipeline.md) stage after `tts`.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/video/video.ts` | `videoStage`, `collectValidPanels`, `renderChapterVideo`, `applyAudioLayers`, `rebuildFullRecap`. |
| `apps/desktop/main/features/video/clipPlan.ts` | Pure: which panels become clips, order, duration, direction, transition. Value-imported by the renderer. |
| `apps/desktop/main/features/video/chapterPlan.ts` | The plan read from the DB with no synthesis (`chapterClipPlan`); what music and subtitles call. |
| `apps/desktop/main/features/video/scene.ts` | THE shared look of a clip (`SceneSpec`, `buildScene`, `sampleScene`, `sceneExpr`). Two backends consume it. |
| `apps/desktop/main/features/video/kenBurnsGeometry.ts` | Pure layout maths: frame size (1920x1080, 24 fps), zoom ranges, fit/pan geometry. |
| `apps/desktop/main/features/video/kenBurnsRender.ts` | sharp backend: writes the blurred background layer and shadowed foreground layer. |
| `apps/desktop/main/features/video/videoRender.ts` | ffmpeg: `renderPanelClip`, `ffmpegConcat`, `mixAudioLayers`, `renderEndCredits`, `rebuildFullRecapVideo`. |
| `apps/desktop/main/features/video/effects.ts` | The named pan/zoom effect ids; import-free. |
| `apps/desktop/main/features/video/audioMix.ts` | Pure audio-layer timing/gain and `mixFilterGraph`; two backends (ffmpeg, editor `<audio>`). |
| `apps/desktop/main/features/video/srt.ts`, `subtitles.ts` | SubRip cues (pure) and DB + probe + save dialog. |
| `apps/desktop/main/features/video/outro.ts`, `prompts/outro.ts` | End-credits pivot line (used by chapter ranges). |
| `apps/desktop/main/features/video/router.ts` | `video.audioLayers.*`, `video.saveChapterSrt`, `video.effects.*`. |
| `apps/desktop/main/shared/media/{ffmpeg,panelImage}.ts` | spawn wrapper + `CONCURRENT_FFMPEG_FLAGS`; live panel crop (`framed` option). |
| `apps/desktop/renderer/components/editor/*`, `pages/library/editor.tsx` | The editor's program monitor and timeline (see [renderer](../renderer.md)). |

## Inputs -> outputs

| | |
|---|---|
| Reads | `panels` (bbox, `trimBbox`, `videoEffect`), latest `narration_results`, `audio_results` (duration, appliedPause), scratch wavs, `audio_layers`. |
| Writes | a chapter video asset (`replaceAsset`), `artifacts` row `chapter_video`, `chapters.videoAssetId` and `status='complete'` (via `recordChapterVideo`), and the series `full_recap` artifact. |

## Flow

1. **`collectValidPanels`** gathers what each panel really has, sequentially: skip a panel with no narration row, **empty narration** (the narration stage judged it a hold-frame/duplicate; checked *before* `ensurePanelAudio` so a cut panel is not re-synthesized), or no bbox. `ensurePanelAudio` re-synthesizes a missing wav (see [tts](./tts.md)); then the `audio_results` row is read *after* (a re-synthesis rewrites it). Recovery is sequential on purpose: pre-queueing with `Promise.all` was no faster (ONNX already saturates the CPU) and broke cancellation (14 more panels synthesized after Stop).
2. **`planClips`** turns those into the clip sequence. Same module the editor's monitor draws from, so preview and export cannot disagree. Rules: empty narration and no-bbox panels are excluded; `duration = max(0.05, pause + speech)` where speech is the wav duration (or a word-count estimate at 164 wpm when no audio exists yet); pan `direction` alternates over the *kept* clips (a cut panel must not hand two neighbours the same pan); `zoomDirection` is `out` for sadness else `in`; humour maps to neutral zoom; `crossfadeDur` (fade-from-black at the clip head) by emotion: hype 0.05, tension 0.12, sadness 0.22, warmth 0.25, default 0.12, and 0 for the first clip.
3. **`renderChapterVideo`** renders clips with `videoConfig.parallelRenders` concurrent ffmpeg processes (`VIDEO_PARALLEL_WORKERS`, default `min(8, cpus)`; throughput is flat from 8 up, and each holds decoded 1080p frames). Per clip: `panelCropRaw(panel, {framed: true})` (the crop, inset by `trimBbox` when set), `buildScene`, then `renderPanelClip` (sharp writes uncompressed TIFF layers because ffmpeg re-reads them once per frame under `-loop 1`: PNG cost 134 ms vs 37 ms and the render 1.92 s vs 1.61 s; then one ffmpeg run overlays the per-frame-scaled foreground on the looped background with an `overlay`/`scale=eval=frame` graph, optional fade, and audio with `adelay` for the pause and fades on the first/last clip).
4. **`ffmpegConcat`**: single clip is copied; otherwise the concat demuxer with `-c copy`, falling back to a libx264 re-encode.
5. **`applyAudioLayers`**: mixes `audio_layers` in one pass over the finished chapter (video stream-copied, only audio decoded/mixed/re-encoded, AAC 192k). A layer is positioned in *absolute chapter seconds* and may sound across a cut, which per-clip renders cannot express. A layer whose asset is missing is skipped, not fatal.
6. **Retry loop:** up to `pipelineMaxRetries`; on each attempt a fresh temp file; `replaceAsset(old, tmp, cb)` swaps the asset and records the artifact. If every attempt failed it **throws** ("Video stitch failed after N attempts"): returning would mark the stage `done` and show a green stage with no video.
7. **`rebuildFullRecap(slug)`**: concatenates every chapter that has a video, in chapter order, into the series `full_recap` artifact via `rebuildFullRecapVideo`.

## Two backends, one scene (`scene.ts`)

`SceneSpec` = frame + duration + `BackgroundSpec` (only `blur-fill`: panel scaled to width, blurred at 1/12, sigma 14, brightness 0.45) + `PanelSpec` (content/layer sizes, shadow, `zoom`/`x`/`y` as **`Track`s** with easing) + optional `fade-from-black`. Two backends draw it: sharp+ffmpeg for export and the editor's canvas compositor (`renderer/components/editor/previewCompositor.ts`) for the monitor. They differ in how pixels are put down, not what is drawn; `apps/desktop/tools/checks/scene.check.ts` evaluates both and compares frame for frame (mean ~4/255 per pixel; the residue is libvips' true Gaussian vs Chromium's three-box approximation). Extending: add a union member to `BackgroundSpec`/`TransitionSpec`, then a case in `sampleScene`/`sceneExpr` and in each backend's `switch (background.kind)`; animated values must be `Track`s.

`buildScene` is the only caller of `computeKenBurnsGeometry`. With effect `auto` (empty `panels.videoEffect`) it uses per-emotion `ZOOM_RANGES` (tension 1.0-1.04, hype 1.0-1.07, sadness 1.02-1.0, warmth 1.0-1.025, neutral 1.0-1.03) and the alternating pan; a panel too tall for the frame rides down it (`useVerticalPan`). Explicit effects (`none`, `push-in`, `pull-back`, `sweep`, `vertical-pan`, `fast-slow-pullback`) reuse the neutral zoom magnitude.

## Encoding choices (measured)

CPU x264 on purpose. The encode is nearly free (1.74 s for the filter graph alone vs 1.71-1.80 s with libx264 for a 5 s 1080p clip); `h264_vaapi` was slower because every frame needs `hwupload`; the real cost is `scale=eval=frame` and no GPU scaler accepts a per-frame expression in `t` (libplacebo rejects `t`/`n`). The win was thread pinning: `CONCURRENT_FFMPEG_FLAGS` (`-threads 1 -filter_threads 1 -filter_complex_threads 1`; 15.31 s vs 17.76 s over 16 clips). `VIDEO_QUALITY=preview` uses ultrafast/crf 26; default veryfast/crf 22. Revisit only if the effect stops needing per-frame scaling.

## Audio layers (`audioMix.ts`)

`AudioLayerClip`: `start`, `duration`, `length` (cue length, null = whole file), `offset` (in-point, past a music lead-in), `loopSeconds`, `fade`, `gain`, `track`. `mixFilterGraph` builds the ffmpeg graph: atrim/loop/fade on the source's own timeline *before* `adelay` moves it into chapter time, `volume`, then `amix=normalize=0` (default normalization divides by the input count, so one quiet SFX would halve the narration) with `-shortest` so the picture decides where the file ends. `layersAt`/`gainAt` schedule the editor's `<audio>` elements with the same linear fades. `track` is presentational only; the mix ignores it.

## Effects and framing

- `video.effects.apply({chapterId, scope: 'chapter'|'series', pool})` assigns a random effect from the pool to every panel (returns `previous` for the client's Undo); `restore` is the plain setter. UI: `EffectsDialog` previews with the same scene code.
- `panels.setTrimBbox` sets the video-framing rect (in panel-crop pixel space; the panel bbox intentionally includes speech bubbles for vision, the frame is what the video shows). UI: Chunk view -> Frames (`FramingEditor`).

## Subtitles

`srt.ts` is pure: **one cue per narrated panel**, from the end of its pause to the end of its speech, on the same clip plan the render used (timing comes from `audio_results` duration + pause, so no wav is needed). Measured against the chapter 31 render: panel boundaries within ~0.07 s, chapter length within 0.05 s. Never split a panel into timed pieces: dividing by character count was a median 1.2 s (worst 3.3 s) away from where the voice pauses. `chapterSubtitleCues` returns the measured video length when a video exists so ranges can offset the next chapter. `video.saveChapterSrt` and `chapterRanges.saveSrt` open a native save dialog. Ported from the pre-git Python app.

## tRPC (`video.*`)

`audioLayers.list | addExisting | update | remove` (`remove` frees the asset only if no layer in *any* chapter and no music tag still uses it, via `detachAsset` so an imported file survives in the bin), `saveChapterSrt`, `effects.apply | restore`.

## UI

Chapter workspace Video view: player plus Effects. Header actions: subtitles export and "Open editor". Editor page (`/library/editor`): program monitor, timeline with sound rows, asset bin, inspector, Score button (see [music](./music.md)).

## Config

`VIDEO_PARALLEL_WORKERS`, `VIDEO_QUALITY`; frame size and fps are hard-coded in `kenBurnsGeometry.ts` to stay pure.

## Gotchas

- Keep `clipPlan.ts`, `effects.ts`, `scene.ts`, `kenBurnsGeometry.ts`, `audioMix.ts`, `srt.ts` free of sharp/electron/DB imports: the renderer imports them (`renderer/next.config.js` `experimental.externalDir`).
- Copying AAC across segment boundaries can produce malformed audio YouTube rejects; range/recap rebuilds decode and re-encode audio through the splice. The per-chapter `ffmpegConcat` uses `-c copy` first.
- `outro.ts` says it uses "the narration slot's model" but constructs the `general` slot.
- End credits: the background's own audio is dropped; `-stream_loop -1` plus `-shortest` loops or trims to the outro narration.
