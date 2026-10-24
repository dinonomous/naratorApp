# Chunking (panel detection)

Cuts a chapter's image into panels with our YOLOX panel model and stores only their bounding boxes, then lets the frame model pick each panel's video frame; part of the [pipeline](../pipeline.md), run on its own rather than inside `STAGE_ORDER`.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/chunking/chunk.ts` | `runChunkStage`, `detectPanels`, the sliding-window sweep. |
| `apps/desktop/main/features/chunking/frame.ts`, `framePick.ts` | `frameChapter`: the frame model's auto video frame; `pickFrame` (pure) chooses and clamps its box. |
| `apps/desktop/main/ml/panelDetect.ts` | The panel model's per-window runner (`yoloxTensor` + `decodeYolox` + NMS), shared by the worker and the evals. |
| `apps/desktop/main/shared/media/chapterImageSource.ts` | `openChapterImage`: the chapter's strips as one region reader ([data-and-storage](../data-and-storage.md#derived-not-stored)). |
| `apps/desktop/main/shared/media/panelGeometry.ts` | Pure geometry: `computeLetterbox`, `decodeYoloOutput`, `standardNms`, `pickPanels`. Shared with the yolo worker; takes every threshold as a parameter so it never imports config (and so Electron). |
| `apps/desktop/main/ml/workers/yolo.worker.ts` | Piscina worker: tensor, ONNX forward pass, decode, per-window NMS. Runs the panel model and, in its own pool, the frame model. |
| `apps/desktop/main/ml/workerPool.ts` | `getYoloPool()`, `getFramePool()` (lazy pools, models via the injected resolver), `runGpuInference`. See [ml-and-models](../ml-and-models.md). |
| `apps/desktop/main/shared/media/rawImage.ts` | `yoloxTensor` (BGR, top-left letterbox on 114, 0-255) and the cv2-exact `resizeBilinear`. |
| `apps/desktop/main/core/config.ts` | `chunkerConfig`. |
| `apps/desktop/main/pipeline/jobRunner.ts` | `startChunkRun` (background, cancellable, progress). |
| `apps/desktop/main/features/library/routers/panels.ts` | Panel editing (add, move, remove, framing) after detection. |
| `apps/desktop/renderer/components/chapter/views/ChunkView.tsx`, `canvas/RawImageBboxCanvas.tsx` | The review UI. |

## What it does and why it exists

Everything downstream works per panel, so the strip must first be split into panels. The stage writes `panels` rows with `bboxX1..Y2`, `width`, `height` and a 1-based `panelIndex` in reading order, then sets `chapters.panelCount` and `chapters.status = 'chunked'`.

**No crop files are stored.** The bbox plus the chapter's image strips *is* the panel; every consumer (vision, video, the gallery, thumbnail) cuts it live through `shared/media/panelImage.ts`. A bbox edit therefore needs no re-crop or invalidation.

## Why it is not in `STAGE_ORDER`

Re-chunking deletes all panels (and, via `clearPanelResults`, every vision/narration/audio result and face box), including boxes fixed by hand. So it is triggered only explicitly, as its own background run (`pipeline.runChunk`, `startChunkRun`), writes its own `jobs` row (`type: 'chunk'`), and the UI confirms before re-chunking a chapter that already has panels. It is also a natural human review point: the sidebar hint says "Cuts the page into panels, then stops so you can fix any box".

## Inputs and outputs

| | |
|---|---|
| Input | The chapter image (`openChapterImage`: strips, or a legacy single image read through cached bands); throws if the chapter has none. |
| Output | `panels` rows in the chapter's default scene (`scenesRepo.getOrCreateDefaultScene`); `chapters.panelCount`, `status='chunked'`; `panels.autoTrimBbox` from the frame model. |
| Clears | On re-chunk, **only after detection succeeded**: for each existing panel `clearPanelResults` then delete the panel. A failed or cancelled detection leaves the old panels in place. |

## Algorithm

`detectPanels` -> `slidingWindowDetect` -> `pickPanels`:

1. Read the image size from the chapter source.
2. Slide a window `yoloWindowHeight` (4000 px) tall down the full width with `yoloStride` (2000 px). Stop if the remaining window is under 64 px.
3. Per window: report progress (`scanning N%`, in pixels scanned since the panel count does not exist yet), `readRegion` the window from the strips, and send it through `runGpuInference` (the process-wide GPU queue) to the panel pool with `yoloInputSize` [1280, 256], `yoloConf` 0.5 and a per-window NMS IoU of 0.7 (`ULTRALYTICS_DEFAULT_IOU`, kept from the model it replaced).
4. Map each surviving box to global y, drop boxes shorter than `minPanelHeight` (100), and flag it `edgeClipped` if it touches the top/bottom of a window within `edgeClipMargin` (24 px; set for the old model, which landed cut boxes 15-27 px in) and that edge is not the image's own edge.
5. `pickPanels` combines windows into one detection per panel: a window that holds a panel whole draws all of it, one that cuts it only draws it shorter, so among overlapping boxes **the tallest wins** (not the most confident; a truncated box once won by 0.01). Edge-clipped pieces only count where no window saw the panel whole (a panel taller than a window) and are joined end to end. Overlaps under 50% of the shorter height are kept; neighbours that still overlap split the difference; result sorted by y.
6. If nothing is detected the stage throws `No panels detected.` **Nothing is invented**: the old row-stddev gap fallback turned gradients, transition art and credits into panels (7 of 8 deleted by hand on one reviewed chapter).
7. Boxes are clamped to the image at write time (model output can overshoot by a pixel or two) and inserted.
8. `frameChapter` runs over the new panels. It never fails the chunk: without the model, or on an error, the frames stay null and castId's rule fills them.

## The frame model

`frame_detector.onnx` (YOLOX-S at [960, 640], trained on the hand video frames in `training/framing`, [docs/training/framing.md](../../training/framing.md)) reads one panel crop and returns candidate frames; `pickFrame` keeps the single most confident box, clamped to the crop, at least 16 px a side. It is not snapped to the preset ratios: most hand frames are free-shaped and snapping cost IoU. The result goes to `panels.autoTrimBbox`. A panel with a hand frame (`trimBbox`) is skipped and never overwritten.

It runs at the end of chunking, on a resized box (`panels.updateBbox`), and from the Frames tab's **Auto-frame** button (`panels.autoFrame`, for chapters chunked before the model existed). With no model file nothing is written, and castId's scored crop search (`features/cast/framing.ts`) computes the frame wherever `autoTrimBbox` is still null.

Cancellation: the loop checks `signal.aborted` each window and throws `cancelled`. The job is marked failed/cancelled by the wrapper.

## Config knobs (`chunkerConfig` in `apps/desktop/main/core/config.ts`)

| Key | Value | Meaning |
|---|---|---|
| `yoloWindowHeight` | 4000 | window height in image px |
| `yoloStride` | 2000 | step between windows (50% overlap) |
| `yoloInputSize` | [1280, 256] | panel model input, [height, width] |
| `yoloConf` | 0.5 | confidence threshold |
| `minPanelHeight` | 100 | discard smaller boxes |
| `edgeClipMargin` | 24 | "touches a window edge" tolerance |
| `frame` | `{inputSize: [960, 640], conf: 0.01, nmsIou: 0.5}` | the frame model; the top box wins, so `conf` only drops noise |

These are hard-coded constants (not env-backed).

## tRPC and UI

- `pipeline.runChunk` starts the run (gated, see [pipeline](../pipeline.md)).
- Panel editing lives in `features/library/routers/panels.ts`: `panels.add` (inserts at the reading-order position by y, shifting indexes), `panels.updateBbox` (drops the panel's `panel_faces`, bubbles and the castId markers, which are stale once the crop moves, shifts `trimBbox` by the same delta, and re-runs the frame model on that panel), `panels.remove` (cascade + renumber), `panels.setTrimBbox` (the hand video frame), `panels.autoFrame` (the frame model over a chapter). See [library-and-sources](../library-and-sources.md).
- UI: the chapter workspace "Chunk" view (`ChunkView`) has two tabs, *Canvas* (`RawImageBboxCanvas`: select V, draw B, corner handles, arrow-key nudge, Delete, Esc, Ctrl+S) and *Frames* (`FramingEditor`: the tighter rect the video frames, with 16:9, 4:5, 1:1, 9:16 presets, and the Auto-frame button). The canvas loads the chapter as bounded preview bands, not one image. Only one tab is mounted at a time because both own window keys.

## Gotchas

- Do not "fix" the tall-wins rule to most-confident; it reintroduces truncated panels.
- `pickPanels` and the threshold parameters exist in `shared/media/panelGeometry.ts` precisely so the worker thread can import them without pulling in `core/config.ts` (which imports Electron). `ml/workers/` must never import config.
- Re-chunking is destructive and wipes downstream results; keep the confirm dialog.
- `panels.trimBbox` is stored in the panel crop's own pixel space (same as `panel_faces`), not raw-image space.
