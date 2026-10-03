# Chunking (panel detection)

Cuts a chapter's tall stitched image into panels with a YOLO model and stores only their bounding boxes; part of the [pipeline](../pipeline.md), run on its own rather than inside `STAGE_ORDER`.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/chunking/chunk.ts` | `runChunkStage`, `detectPanels`, the sliding-window sweep. |
| `apps/desktop/main/shared/media/panelGeometry.ts` | Pure geometry: `computeLetterbox`, `decodeYoloOutput`, `standardNms`, `pickPanels`. Shared with the yolo worker; takes every threshold as a parameter so it never imports config (and so Electron). |
| `apps/desktop/main/ml/workers/yolo.worker.ts` | Piscina worker: letterbox, ONNX forward pass, decode, per-window NMS. Panel detector only (faces moved to `facebubble.worker.ts`). |
| `apps/desktop/main/ml/workerPool.ts` | `getYoloPool()` (lazy pool, model via injected resolver). See [ml-and-models](../ml-and-models.md). |
| `apps/desktop/main/shared/media/rawImage.ts` | `decodeImage(path, region)`: decoded RGB crop handed straight to the worker. |
| `apps/desktop/main/core/config.ts` | `chunkerConfig`. |
| `apps/desktop/main/pipeline/jobRunner.ts` | `startChunkRun` (background, cancellable, progress). |
| `apps/desktop/main/features/library/routers/panels.ts` | Panel editing (add, move, remove, framing) after detection. |
| `apps/desktop/renderer/components/chapter/ChunkView.tsx`, `RawImageBboxCanvas.tsx` | The review UI. |

## What it does and why it exists

Everything downstream works per panel, so the strip must first be split into panels. The stage writes `panels` rows with `bboxX1..Y2`, `width`, `height` and a 1-based `panelIndex` in reading order, then sets `chapters.panelCount` and `chapters.status = 'chunked'`.

**No crop files are stored.** The bbox plus the chapter's raw image *is* the panel; every consumer (vision, video, the gallery, thumbnail) cuts it live through `shared/media/panelImage.ts`. A bbox edit therefore needs no re-crop or invalidation.

## Why it is not in `STAGE_ORDER`

Re-chunking deletes all panels (and, via `clearPanelResults`, every vision/narration/audio result and face box), including boxes fixed by hand. So it is triggered only explicitly, as its own background run (`pipeline.runChunk`, `startChunkRun`), writes its own `jobs` row (`type: 'chunk'`), and the UI confirms before re-chunking a chapter that already has panels. It is also a natural human review point: the sidebar hint says "Cuts the page into panels, then stops so you can fix any box".

## Inputs and outputs

| | |
|---|---|
| Input | `chapters.rawImageAssetId` (resolved to a path); throws if the chapter has no raw image or the file is missing. |
| Output | `panels` rows in the chapter's default scene (`scenesRepo.getOrCreateDefaultScene`); `chapters.panelCount`, `status='chunked'`. |
| Clears | On re-chunk: for each existing panel `clearPanelResults` then delete the panel. |

## Algorithm

`detectPanels` -> `slidingWindowDetect` -> `pickPanels`:

1. Read the image size (sharp metadata).
2. Slide a window `yoloWindowHeight` (4000 px) tall down the full width with `yoloStride` (2000 px). Stop if the remaining window is under 64 px.
3. Per window: report progress (`scanning N%`, in pixels scanned since the panel count does not exist yet), `decodeImage` the region, and send it to the YOLO pool with `imgsz` 512, `yoloConf` 0.5, `iouThresh` 0.7. That 0.7 is Ultralytics' own default per-window NMS which the app must reproduce because it calls the raw ONNX graph (`ULTRALYTICS_DEFAULT_IOU`, deliberately not in `chunkerConfig`).
4. Map each surviving box to global y, drop boxes shorter than `minPanelHeight` (100), and flag it `edgeClipped` if it touches the top/bottom of a window within `edgeClipMargin` (24 px, since one model pixel is ~8 image px and truncated boxes landed 15-27 px in) and that edge is not the image's own edge.
5. `pickPanels` combines windows into one detection per panel: a window that holds a panel whole draws all of it, one that cuts it only draws it shorter, so among overlapping boxes **the tallest wins** (not the most confident; a truncated box once won by 0.01). Edge-clipped pieces only count where no window saw the panel whole (a panel taller than a window) and are joined end to end. Overlaps under 50% of the shorter height are kept; neighbours that still overlap split the difference; result sorted by y.
6. If nothing is detected the stage throws `No panels detected.` **Nothing is invented**: the old row-stddev gap fallback turned gradients, transition art and credits into panels (7 of 8 deleted by hand on one reviewed chapter).
7. Boxes are clamped to the image at write time (model output can overshoot by a pixel or two) and inserted.

Cancellation: the loop checks `signal.aborted` each window and throws `cancelled`. The job is marked failed/cancelled by the wrapper.

## Config knobs (`chunkerConfig` in `apps/desktop/main/core/config.ts`)

| Key | Value | Meaning |
|---|---|---|
| `yoloWindowHeight` | 4000 | window height in image px |
| `yoloStride` | 2000 | step between windows (50% overlap) |
| `yoloImgsz` | 512 | model input size |
| `yoloConf` | 0.5 | confidence threshold |
| `minPanelHeight` | 100 | discard smaller boxes |
| `edgeClipMargin` | 24 | "touches a window edge" tolerance |

These are hard-coded constants (not env-backed).

## tRPC and UI

- `pipeline.runChunk` starts the run (gated, see [pipeline](../pipeline.md)).
- Panel editing lives in `features/library/routers/panels.ts`: `panels.add` (inserts at the reading-order position by y, shifting indexes), `panels.updateBbox` (drops the panel's `panel_faces`, which are stale once the crop moves, and shifts `trimBbox` by the same delta), `panels.remove` (cascade + renumber), `panels.setTrimBbox` (the video-framing rect). See [library-and-sources](../library-and-sources.md).
- UI: the chapter workspace "Chunk" view (`ChunkView`) has two tabs, *Canvas* (`RawImageBboxCanvas`: select V, draw B, corner handles, arrow-key nudge, Delete, Esc, Ctrl+S) and *Frames* (`FramingEditor`: the tighter rect the video frames, with 16:9, 4:5, 1:1, 9:16 presets). Only one tab is mounted at a time because both own window keys.

## Gotchas

- Do not "fix" the tall-wins rule to most-confident; it reintroduces truncated panels.
- `pickPanels` and the threshold parameters exist in `shared/media/panelGeometry.ts` precisely so the worker thread can import them without pulling in `core/config.ts` (which imports Electron). `ml/workers/` must never import config.
- Re-chunking is destructive and wipes downstream results; keep the confirm dialog.
- `panels.trimBbox` is stored in the panel crop's own pixel space (same as `panel_faces`), not raw-image space.
