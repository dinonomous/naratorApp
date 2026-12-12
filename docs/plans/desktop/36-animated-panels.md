# Plan 36 — Animated panels (GIFs in a chapter)

Status: BUILT 2026-12-12, uncommitted. A1–A5 done; ch100 pulls, chunks and serves its animation. Changes from the plan
while building (found on ch100's real data, which has TWO GIFs, images 35 and 37):
- **The still is not frame 0.** GIF 35 opens on an empty sky; its story (three notifications) is in the middle frames, so
  chunking boxed nothing there. The strips now hold each GIF's frame most unlike frame 0 (`chapter_animations.still_frame`,
  migration 0017; `representativeFrame`). Re-chunked, panel 30 grew from row 42844 to 42375 and takes in the notifications.
- **Every GIF a panel holds plays**, not the largest overlap: panel 30 holds both GIFs, and "largest wins" had chosen the
  phone (37) over the notifications (35). `animationsForPanel` (each counts at ≥ 25% of the smaller height) +
  `combineLoops` (one timeline over the longest loop, a frame per change in any).
- **Vision's key frames start from the still** it already sends (`pickKeyFrames(…, seed)`), and the last frame is no
  longer forced (a loop usually ends on its first frame, which wasted a slot).
- One helper, `features/video/clipPicture.ts`, gives chapter, short and intro clips their picture (animated or cleaned).
- The editor route is `/panel-anim/<panelId>` (an animated WebP cached under `cache/panels/anim_*`); identical
  consecutive frames are merged by the encoder, durations preserved (ch100: 17 frames, 3210 ms = the loop).

Not done / not verified:
- Batch planning still counts an animated panel as ONE image (it sends up to 4).
- The MCP path was not run with several images per panel (it forwards the same content parts).
- The A4 clip render was verified on synthetic frames with the exact ffmpeg graph (frames change on time, ≤1 frame late),
  not on a real ch100 clip: that needs narration + voice first.
- The `clean` stage still runs LaMa on animated panels, which the video doesn't use (wasted work, not wrong).

## Why

Webtoons sometimes put a GIF in an episode (The Mafia Nanny Legacy ch100, image 35). Today the pull fails:
`prepareChapterStrips` (`shared/media/chapterImagePrepare.ts:30`) refuses any image with more than one page, and sharp
counts every GIF frame as a page. So the whole chapter fails on one image.

What the user wants: keep the animation, tell the model what moves, and have the panel move in the video too.

## How it fits the current design

- A chapter is ONE tall still (strips), and a panel is a box on it. That stays as it is. The still holds each
  animation's **first frame**, so chunking, castId (faces, bubbles, text-only), framing and the thumbnail
  work unchanged.
- The original GIF is kept beside the still as an asset, with the rows of the chapter image it covers.
- Which panel is animated is **worked out from the boxes, never stored**: a panel whose box overlaps an animation's
  rows is animated. A resized panel box or a re-chunk needs no update.
- Only vision (it sees frames), the clip render, and the editor monitor know about animation.

## Stages

### A1 — Pull a chapter that has a GIF (unblocks ch100)

- `chapterImagePrepare.ts`: drop the `pages !== 1` refusal. Read `pages`, `pageHeight`, `delay` and `loop` from
  metadata. Decode with `{ pages: 1 }` (first frame) for the still. Return, per animated source file:
  `{ file, top, height }` in chapter px (after the resize to ≤800 wide), plus `frameCount` and `durationMs`.
- `chapterImageImport.ts`: import each animated source file as an asset (`generated`), then pass the files to the commit.
- New table **`chapter_animations`**: `id`, `chapter_id` (FK, cascade), `asset_id` (FK), `top`, `height`,
  `frame_count`, `duration_ms`. Written in the same transaction as the strips (`publishChapterImageSource`).
  Old rows' assets go back as `detachedAssetIds`, like old strips. `pnpm db:generate`.
- Add `chapter_animations.asset_id` to **both** `repository/assetUsage.ts` and `sweepOrphanedAssets()` (db.check pins
  that the two agree).
- Any multi-frame image counts (animated WebP or APNG too), not just `.gif`.

Done when: ch100 pulls; the chapter canvas shows frame one; `chapter_animations` has one row; re-pulling replaces
it, and the old GIF asset is deleted. Check: extend `tools/checks/db.check.ts` (publish and replace, asset usage), plus
a small `chapterImagePrepare` check on a 3-frame GIF made with sharp (offset, height, frame count).

### A2 — Which panel is animated (pure)

- `shared/media/panelAnimation.ts`, import-free: `animationForPanel(bbox, animations)` returns the animation with
  the largest overlap, or null when the overlap is under a threshold (e.g. 25% of the panel's height). Plus
  `panelAnimationFrames(panel, animation)`: for each frame, the panel crop with that frame pasted over its rows, so a
  panel that is half still and half animated comes out right.
- Repository: `listChapterAnimations(chapterId)`.
- castId: an animated panel is **never text-only** (`decideTextOnly`). Otherwise OCR would read it and vision would
  never see the motion.

Check: `tools/checks/panelAnimation.check.ts` (overlap rule, partial overlap, two animations → the larger one).

### A3 — Vision sees the motion

- `vision.ts` `encodePanel`: for an animated panel, pick up to **4 key frames**: the first, the last, and the
  frames that differ most from those already picked (a greedy pixel diff on a small downscale). Encode each like a
  normal panel (same `panelMaxPx`, same face tags, drawn from frame one's boxes).
- `panelVision.ts` `buildBatchParts`: after the panel's label, add `(animated: N frames in order)` and push the N
  images. `panelLabel`'s text says to describe what changes across the frames in `scene`. Nothing in the output
  schema changes, so narration needs no change.
- Batch planning counts an animated panel as N images, so the per-batch image budget holds.
- The MCP path sends the same content parts. Check that a request with several images per panel reaches the agent
  in order.

Cost: Gemini bills about 1,070 tokens per image, so a 4-frame panel costs about 4 panels. GIFs are rare.
Check: extend the existing panelVision check (label and image order, the animated note, no change for still
panels). No paid call: verify on ch100 through the MCP run (an agent answers vision).

### A4 — The panel moves in the video

- `video.ts`: for an animated panel, build the frame list (A2) instead of one still. **Skip text removal** on
  animated panels for now (LaMa per frame is too slow, and the text could flicker between frames). Treat them like
  `keep_text`.
- `kenBurnsRender.ts`: `renderForegroundLayer` runs once per frame into a numbered PNG sequence (the background
  stays one still, blurred from frame one).
- `videoRender.ts`: when the spec carries frames, the foreground input is a concat-demuxer list with each frame's
  own delay, looped with `-stream_loop -1`. The scale, overlay, fade and watermark filters stay the same. The
  animation starts at the clip's first frame and loops until the narration ends.
- `scene.ts`: one pure `animationFrameAt(t, delays)`, so the render and the editor monitor pick the same frame at
  the same time. `scene.check.ts` asserts both agree.
- Limits: at most 120 frames per panel and one animation per panel (`ponytail:` comment naming both).
- Shorts reuse `renderPanelClip`, so they animate too with no extra code.

Check: render ch100's clip for the animated panel (free: Kokoro + ffmpeg) and confirm with ffprobe that the frames
differ over time. Plus the scene.check addition.

### A5 — Editor monitor and UI

- Media server: `/panel-anim/<panelId>` serves the panel's frames as one animated WebP, cached like
  `/panel/` and keyed by bbox + animation id.
- `previewCompositor.ts`: decode it with `ImageDecoder` (WebCodecs, in Electron's Chromium) and draw
  `animationFrameAt(t)` for the playhead. Scrubbing shows the right frame and matches the render.
- Chapter canvas and panel card: a small "Animated · N frames" tag, like "Text only".

Check: open ch100 in the editor over CDP, scrub across the panel, and take dark and light screenshots.

## Not in this plan

- Text removal on animated panels (needs a per-frame mask that stays steady across frames).
- Ken Burns movement *and* animation together: it already works, since the overlay is per frame, but nobody
  has judged whether it looks good. Decide after watching ch100.
- A per-panel "play animation" switch: add it if an animation ever looks wrong in a video.
- Several animations in one panel: the largest overlap wins.

## Order and risk

A1 first. It's small, and on its own it fixes the failed pull (frame one only). A2 → A3 make the narration use
the motion. A4 → A5 are the bulk of the work. Every stage edits `main/`, so none of them can run while chunking
or another pipeline run is going (a save restarts Electron).
Open question to verify in A1: does sharp return coalesced frames for GIFs that use frame disposal (partial
frames)? If not, composite each frame over the previous one before using it.
