# Video

Renders a chapter's panels into a 1080p Ken Burns clip sequence with the narration audio, mixes any placed sound layers, concatenates to one chapter video (the series' full recap is built separately, on request); also owns the watermark, range intros, subtitles, the effects picker and the editor's audio-layer CRUD. A [pipeline](../pipeline.md) stage after `tts` (and after the optional [`clean`](./cleaning.md) stage).

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/video/video.ts` | `videoStage`, `collectValidPanels`, `renderChapterVideo`, `applyAudioLayers`. |
| `apps/desktop/main/features/video/clipPlan.ts` | Pure: which panels become clips, order, duration, direction, transition. Value-imported by the renderer. |
| `apps/desktop/main/features/video/chapterPlan.ts` | The plan read from the DB with no synthesis (`chapterClipPlan`); what music and subtitles call. |
| `apps/desktop/main/features/video/scene.ts` | THE shared look of a clip (`SceneSpec`, `buildScene`, `sampleScene`, `sceneExpr`). Two backends consume it. |
| `apps/desktop/main/features/video/kenBurnsGeometry.ts` | Pure layout maths: frame size (1920x1080, 24 fps), zoom ranges, fit/pan geometry. |
| `apps/desktop/main/features/video/kenBurnsRender.ts` | sharp backend: writes the blurred background layer and shadowed foreground layer. |
| `apps/desktop/main/features/video/videoRender.ts` | ffmpeg: `renderPanelClip` (with the watermark overlay), `mixAudioLayers`, `renderEndCredits`. |
| `apps/desktop/main/features/video/videoConcat.ts` | `ffmpegConcat` (chapter clips) and `concatCopy` (the full recap: every stream copied) and `rebuildFullRecapVideo` (ranges, intros: loudness-matched). |
| `apps/desktop/main/features/video/effects.ts` | The named pan/zoom effect ids; import-free. |
| `apps/desktop/main/features/video/audioMix.ts` | Pure audio-layer timing/gain and `mixFilterGraph`; two backends (ffmpeg, editor `<audio>`). |
| `apps/desktop/main/features/video/srt.ts`, `subtitles.ts` | SubRip format and offsets (pure) and DB + probe + save dialog. |
| `apps/desktop/main/features/video/outro.ts`, `prompts/outro.ts` | End-credits pivot line (used by chapter ranges). |
| `apps/desktop/main/features/video/watermark.ts` | Import-free: `WatermarkSettings`, defaults, `normalizeWatermark`, `markBox` placement, `watermarkKey`. The Settings preview places the mark with the same `markBox`. |
| `apps/desktop/main/features/video/watermarkRender.ts` | The `app_settings` row (`video.watermark`) and rasterizing the mark to one RGBA PNG (`prepareWatermark`). |
| `apps/desktop/main/features/video/intro.ts`, `introGraph.ts`, `introRender.ts`, `introScript.ts`, `intro.config.ts`, `prompts/intro.ts` | The range intro (plan 22): wiring, the fixed graph, rendering, the pure script rules, tuning, prompts. |
| `apps/desktop/main/features/video/router.ts` | `video.watermark.*`, `video.audioLayers.*`, `video.saveChapterSrt`, `video.effects.*`. |
| `apps/desktop/main/shared/media/{ffmpeg,panelImage}.ts` | spawn wrapper + `CONCURRENT_FFMPEG_FLAGS`; live panel crop (`framed` option). |
| `apps/desktop/renderer/components/editor/*`, `pages/library/editor.tsx` | The editor's program monitor and timeline (see [renderer](../renderer.md)). |

## Inputs -> outputs

| | |
|---|---|
| Reads | `panels` (bbox, effective frame = `trimBbox` ?? `autoTrimBbox`, `videoEffect`), latest `narration_results`, `audio_results` (duration, appliedPause), scratch wavs, cleaned frames, `audio_layers`, the watermark setting. |
| Writes | a chapter video asset (`replaceAsset`) with `chapters.videoAssetId`, `videoWatermark` and `status='complete'`. (The series' full recap is separate: see the end of Flow.) |

## Flow

1. **`collectValidPanels`** gathers what each panel really has, sequentially: skip a panel with no narration row, **empty narration** (the narration stage judged it a hold-frame/duplicate; checked *before* `ensurePanelAudio` so a cut panel is not re-synthesized), or no bbox. `ensurePanelAudioWithStatus` re-synthesizes a missing or stale wav (voiced with other voice settings, see [tts](./tts.md)) and the count is shown in the progress line; then the `audio_results` row is read *after* (a re-synthesis rewrites it). Recovery is sequential on purpose: pre-queueing with `Promise.all` was no faster (ONNX already saturates the CPU) and broke cancellation (14 more panels synthesized after Stop).
2. **`planClips`** turns those into the clip sequence. Same module the editor's monitor draws from, so preview and export cannot disagree. Rules: empty narration and no-bbox panels are excluded; `duration = max(0.05, pause + speech)` where speech is the wav duration (or a word-count estimate at 164 wpm when no audio exists yet); pan `direction` alternates over the *kept* clips (a cut panel must not hand two neighbours the same pan); `zoomDirection` is `out` for sadness else `in`; humour maps to neutral zoom; `crossfadeDur` (fade-from-black at the clip head) by emotion: hype 0.05, tension 0.12, sadness 0.22, warmth 0.25, default 0.12, and 0 for the first clip.
3. **Watermark**, once per chapter before the first clip: `prepareWatermark(appWatermark())` rasterizes the mark (or returns null when it is off), so a broken setting fails in milliseconds. Its `watermarkKey` is recorded with the video.
4. **`renderChapterVideo`** renders as many clips at once as Settings → Performance has ffmpeg slots (Balanced: `cpus/2`, at most 8; eight is a historical cap from one laptop, and each holds decoded 1080p frames). Clip preparation is admitted app-wide before loading pixels, including intros and shorts. On failure, active clips finish before scratch cleanup. The process slots are app-wide in `shared/media/ffmpeg.ts`, so two chapters rendering together share them, and each ffmpeg starts at the mode's OS priority (below normal on Balanced), which keeps the machine usable without slowing an otherwise idle one. Per clip: `cleanedPanelRawWithStatus(panel)` (the panel's video frame, text removed when the series asks for it, else exactly `panelCropRaw(panel, {framed: true})`; see [cleaning](./cleaning.md)), `buildScene`, then `renderPanelClip` (sharp writes uncompressed TIFF layers because ffmpeg re-reads them once per frame under `-loop 1`: PNG cost 134 ms vs 37 ms and the render 1.92 s vs 1.61 s; then one ffmpeg run overlays the per-frame-scaled foreground on the looped background with an `overlay`/`scale=eval=frame` graph, optional fade, then the watermark PNG as a third input overlaid **after** the fade so it holds steady, and audio with `adelay` for the pause and fades on the first/last clip).
5. **`ffmpegConcat`**: single clip is copied; otherwise the concat demuxer with `-c copy`, falling back to a libx264 re-encode.
6. **`applyAudioLayers`**: mixes `audio_layers` in one pass over the finished chapter (video stream-copied, only audio decoded/mixed/re-encoded, AAC 192k). A layer is positioned in *absolute chapter seconds* and may sound across a cut, which per-clip renders cannot express. A layer whose asset is missing is skipped, not fatal. **`masterVideoAudio`** then measures the finished chapter and corrects it to the master loudness (-14 LUFS), video stream-copied.
7. **Save:** `replaceAsset(old, tmp, cb)` swaps the asset and updates the chapter row. There are no retries: the errors that happen here repeat, so a failure is thrown as it is and the stage fails with the real error (returning normally would show a green stage with no video). Progress counts the clips, then "Joining clips", "Mixing sound", "Mastering audio" and "Saving". After a success the derived cache is reconciled (best effort).
(The stage ends here. The series' full recap is built by `pipeline/recapRender.ts` when the Videos tab's Render button is pressed: it stream-copies every chapter video in order via `concatCopy`, checks the joined length against the inputs, and stores `series.fullRecapAssetId`, `fullRecapStatus` and `fullRecapKey`. The key names the chapter videos used, so a changed set shows the recap as out of date. Each chapter keeps the volume it was rendered at.)

## Two backends, one scene (`scene.ts`)

`SceneSpec` = frame + duration + `BackgroundSpec` (only `blur-fill`: the panel scaled to fill the frame, blurred with sigma 14 and darkened to brightness 0.45) + `PanelSpec` (content/layer sizes, shadow, `zoom`/`x`/`y` as **`Track`s** with easing) + optional `fade-from-black`. Two backends draw it: sharp+ffmpeg for export and the editor's canvas compositor (`renderer/components/editor/previewCompositor.ts`) for the monitor. They differ in how pixels are put down, not what is drawn; `apps/desktop/tools/checks/scene.check.ts` evaluates both sides' numbers (the ffmpeg expressions as JS against the sampler) and pins them against a golden; `kenBurnsRender.check.ts` looks at the export's actual layer pixels (the drop shadow). The pixel work itself differs a little: libvips' true Gaussian against Chromium's three-box approximation. Extending: add a union member to `BackgroundSpec`/`TransitionSpec`, then a case in `sampleScene`/`sceneExpr` and in each backend's `switch (background.kind)`; animated values must be `Track`s.

`buildScene` is the only caller of `computeKenBurnsGeometry`. With effect `auto` (empty `panels.videoEffect`) it uses per-emotion `ZOOM_RANGES` (tension 1.0-1.04, hype 1.0-1.07, sadness 1.02-1.0, warmth 1.0-1.025, neutral 1.0-1.03) and the alternating pan; a panel too tall for the frame rides down it (`useVerticalPan`). Explicit effects (`none`, `push-in`, `pull-back`, `snap`, `sweep`, `vertical-pan`, `fast-slow-pullback`) reuse the neutral zoom magnitude.

## Encoding choices (measured)

CPU x264 on purpose. The encode is nearly free (1.74 s for the filter graph alone vs 1.71-1.80 s with libx264 for a 5 s 1080p clip); `h264_vaapi` was slower because every frame needs `hwupload`; the real cost is `scale=eval=frame` and no GPU scaler accepts a per-frame expression in `t` (libplacebo rejects `t`/`n`). Filter thread limits helped the historical benchmark. `CONCURRENT_FFMPEG_FLAGS` now sets only global filter limits; `CONCURRENT_FFMPEG_OUTPUT_FLAGS` places `-threads:v 1` after inputs so it actually limits the encoder. The previous input-scoped `-threads 1` did not. Re-measure saturation before tuning concurrency. `VIDEO_QUALITY=preview` uses ultrafast/crf 26; default veryfast/crf 22. Validate alternative encoders against the complete workload; these historical measurements do not establish the fastest path on every GPU.

## Audio layers (`audioMix.ts`)

`AudioLayerClip`: `start`, `duration`, `length` (cue length, null = whole file), `offset` (in-point, past a music lead-in), `loopSeconds`, `fade`, `gain`, `track`. `mixFilterGraph` builds the ffmpeg graph: atrim/loop/fade on the source's own timeline *before* `adelay` moves it into chapter time, `volume`, then `amix=normalize=0` (default normalization divides by the input count, so one quiet SFX would halve the narration) with `-shortest` so the picture decides where the file ends. `layersAt`/`gainAt` schedule the editor's `<audio>` elements with the same linear fades. `track` is presentational only; the mix ignores it.

## Effects and framing

- `video.effects.apply({chapterId, scope: 'chapter'|'series', pool})` assigns a random effect from the pool to every panel (returns `previous` for the client's Undo); `restore` is the plain setter. UI: `EffectsDialog` previews with the same scene code.
- **The video frame** is a rect in panel-crop pixel space (the panel bbox intentionally includes speech bubbles for vision, the frame is what the video shows). The hand frame `panels.trimBbox` (`panels.setTrimBbox`, Chunk view → Frames, `FramingEditor`) always wins; otherwise `autoTrimBbox`, written by the frame model at chunking ([chunking](./chunking.md#the-frame-model)) or, when that model is absent, by castId's rule ([cast](./cast.md)). `panelImage.effectiveTrim` is the one reader.

## Watermark (plan 21)

One app-wide image or text mark (no series level, by the user's call), stored as the `app_settings` row `video.watermark`. Defaults: off, top-right (clear of YouTube's own bottom-right mark, captions and controls), 60% opacity, 5% margin. Both kinds become **one RGBA PNG with the opacity baked in**, so ffmpeg only ever runs `overlay`. Text is drawn by sharp/Pango from the bundled `resources/fonts/Figtree-Bold.ttf` (OFL), never ffmpeg `drawtext`: the machine's ffmpeg may lack freetype. The packaged smoke test checks the font renders.

The mark goes on each **panel clip**, so ranges and the full recap inherit it by stream copy; end credits stay unmarked. `chapters.video_watermark` stores the key that was burned in, and the series Videos tab flags chapters whose key no longer matches the setting. An image mark is an imported asset kept alive by the setting (`assetUsage` and the orphan sweep both read it).

## Range intro (plan 22)

A range (see [pipeline](../pipeline.md#chapter-ranges-and-recap-videos-chapterrangests)) can open on a cold-open intro cut from its own panels: **one scene from inside the video, told as story, then a rewind line naming its question**, handing into chapter one's first recorded line. The shape follows a reference recap channel the user picked (plan 22, in git history).

- **Graph** (`introGraph.ts`, fixed, no tool calls by the user's choice): scope (the thumbnail's `narrowRange`, so a big range is narrowed on its chapter summaries) → `pickScene` (reads every panel's stored narration, dialogue and scene, capped at `pickPanelChars` each) → `write` (the chosen scene in full, plus context panels) → `check` → `revise` once when a rule broke. `general` slot. Models and loaders are injected, so `tools/checks/introGraph.check.ts` runs it bare.
- **Script** (`introScript.ts`, pure): a beat is one spoken line over one panel. The play order is fixed in code: hook lines, an optional ask (subscribe/comment), the required rewind (`pivot`) line, then an optional "previously" recap from the summaries of up to 8 earlier chapters (style `hook_recap`). `normalizeScript` is the one validator: the generator's output is trimmed by it, the editor's save is refused by it, and the render drops beats whose panel left the range. Limits live in `intro.config.ts` (3–9 hook lines, ≤26 words each, ~55 s in all).
- **Render** (`introRender.ts`): each beat is a chapter-style clip (voiced in the series' voice profile, cleaned panel, scene motion, watermark), so the intro looks like the clips after it. Cached as `chapter_ranges.intro_asset_id` on `intro_key` (everything that changes pixels or voice is in it); `previewIntro` and the range render share it. Its cues are stored (`intro_cues`) for the range's subtitles, and `video_intro_key` records which intro the range video carries.
- **UI:** the range card's Intro panel (`RangeIntro.tsx`): style, ask, direction, Generate, edit the lines, preview, enable.

## Subtitles

`srt.ts` is pure: the SubRip format and range offsets. The cues come from `features/subtitles/cues.ts` (`panelCues`): short, balanced lines (limits from the `LanguageSpec`, numbers in `subtitles.config.ts`), timed from the stored aligned word times (`audio_results.word_timings`, see [TTS](tts.md#word-timing-plan-25)), none crossing a panel. A panel without timings (not aligned, or re-narrated since it was voiced) is split by character share inside its own span, which is why the save toast reports "N captions · M panels estimated". Panel spans come from the same clip plan the render used (`audio_results` duration + pause, so no wav is needed). `subtitles.ts` stays in `video/` (DB, ffprobe, save dialog) so the edge is video -> subtitles only. `chapterSubtitleCues` returns the measured video length when a video exists so ranges can offset the next chapter. `video.saveChapterSrt` and `chapterRanges.saveSrt` open a native save dialog.

## tRPC (`video.*`)

`watermark.get | set | importImage | previewPanel` (the Settings card; `previewPanel` is the most recently narrated panel, a real frame to preview on), `audioLayers.list | addExisting | update | remove` (`remove` frees the asset only if no layer in *any* chapter and no music tag still uses it, via `detachAsset` so an imported file survives in the bin), `saveChapterSrt`, `effects.apply | restore`.

## UI

Chapter workspace Video view: player plus Effects. Header actions: subtitles export and "Open editor". Editor page (`/library/editor`): program monitor, timeline with sound rows, asset bin, inspector, Score button (see [music](./music.md)).

## Config

`VIDEO_QUALITY`; concurrency and priority are Settings → Performance; the watermark is a Settings row, not env; frame size and fps are hard-coded in `kenBurnsGeometry.ts` to stay pure.

## Gotchas

- Keep `clipPlan.ts`, `effects.ts`, `scene.ts`, `kenBurnsGeometry.ts`, `audioMix.ts`, `srt.ts`, `watermark.ts`, `introScript.ts` free of sharp/electron/DB imports: the renderer imports them (`renderer/next.config.js` `experimental.externalDir`).
- Copying AAC across segment boundaries can produce malformed audio YouTube rejects; range rebuilds (`concatMastered`) decode and re-encode audio through the splice. The per-chapter `ffmpegConcat` and the series recap (`concatCopy`) copy streams; the recap's output is not tested against YouTube.
- End credits: the background's own audio is dropped; `-stream_loop -1` plus `-shortest` loops or trims to the outro narration.
