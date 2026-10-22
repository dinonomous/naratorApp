# Cleaning (text removal)

Paints the lettering out of each panel's **video frame**, for the video only: vision, castId and the thumbnail keep the original crop, because the narrator has to read the text. An optional [pipeline](../pipeline.md) stage, `clean`, between `tts` and `video`, in play only while the series removes text.

## Key files

| Path | Role |
|---|---|
| `apps/desktop/main/features/cleaning/clean.ts` | `cleanMode`, `cleanKey`, `cleanedPanelRaw(WithStatus)` (what video reads), `cleanedPanelCachedFile` (the editor monitor's JPEG, injected into the media server). |
| `apps/desktop/main/features/cleaning/cleanStage.ts` | The `clean` stage: cleans every panel that became a clip, filling the cache video reads. |
| `apps/desktop/main/features/cleaning/textMask.ts` | Pure: which pixels are painted out. `tools/checks/textMask.check.ts`. |
| `apps/desktop/main/features/cleaning/cleaning.config.ts` | Every number, and `version` (in the cache key). |
| `apps/desktop/main/ml/workers/cleaning.worker.ts` | The text models' worker: detector → mask → LaMa (and, for vision, reading text-only panels). |
| `apps/desktop/main/ml/ppocr.ts` | The PP-OCRv5 detector's forward pass (`textProbability`). |
| `apps/desktop/main/ml/lamaInpaint.ts` | LaMa windowing and write-back, model call injected. `tools/checks/lamaInpaint.check.ts`. |
| `apps/desktop/tools/models/build-cleaning-models.sh` | Builds the OCR models for a dev checkout. |

## When a panel is cleaned

`cleanMode(panel, series)` is `'empty'` only when `series.remove_text = 'empty'` (Series → Settings → Video) and the panel is not opted out (`panels.keep_text`, the editor inspector's checkbox), not text-only (it never becomes a clip), and has had its bubbles detected (`bubbles_model` set, i.e. castId ran). Otherwise video gets exactly `panelCropRaw(panel, {framed: true})`.

Only the **frame** is cleaned (hand trim, else the auto frame, else the full panel): what the frame cuts away never reaches the video. castId's boxes are in full-panel pixels, so they are moved into the frame first.

## The mask (`textMask`)

1. The **PP-OCRv5 multilingual detector** gives a per-pixel text probability (it finds Korean or Chinese lettering as readily as English). Pixels at or above `detectorThreshold` (0.3) form connected regions.
2. A region overlapping a castId **bubble or free-text box** is taken on the box's word, however faint.
3. A region no box covers (an unboxed sound effect) must convince on its own. The detector is a document model and scores line art, cloth and fingers 0.7–0.95, so confidence is not enough: hits within `groupGap` of each other form one word, and a word is kept only when it is big and near-certain (mean ≥ `rescueScore` 0.95, longest side ≥ `rescueSide` 8% of the width): the bold outlined SFX. Smaller unboxed lettering stays in the picture.
4. **Strokes:** a weaker piece of at least `joinMinPixels` within `joinNear` of kept text (a tail, a dot, a circle) joins it.
5. Each kept region is **grown** (the detector marks the body of a line, not its edges or glow): radius = max(`growFrac` of the width, `growBySize` of the region's short side), capped at `growCap` of the width.
6. **Faces:** a region covering `faceOverlapFraction` of a face's centre is a false positive, and the centre of every face (inset by `faceCoreInset`) is never painted.

## Inpainting (`lamaInpaint`)

`anime_lama_fp32.onnx` (dreMaz's AnimeMangaInpainting weights in Carve's fp32 LaMa graph) at a fixed 512×512. The mask is covered by **square windows at the image's own resolution**, each blob shown with `lamaContext` (96 px) of surrounding picture; a window finishes everything it saw with enough context, so neighbouring bubbles are not inpainted twice. Squashing a wide window into the square smeared the fill and was rejected. It runs on the GPU when available (the int8 OpenCV export it replaced painted every hole white on WebGPU); a 512 window takes ~1.3 s on a Radeon 780M.

## Cache

The cleaned frame is a PNG under `storage/cache/clean/`, keyed by panel id, chapter image revision, bbox, frame, the bubble model tag and `CLEANING.version`. A changed input is a new file name, so nothing is invalidated; bump `version` whenever a number or the algorithm changes. The editor's monitor gets a JPEG of the same (`/panel/<id>?f=1&c=<cleanKey>`); every other picture of the panel stays the original crop. Files are booked in the derived cache ([data-and-storage](../data-and-storage.md#derived-cache)). A chapter image replaced mid-clean is detected and the request fails rather than caching pixels under the wrong name.

## The `clean` stage

`cleanStage` cleans every narrated (clip-bound) panel in order and reports `n/total panels`. It writes nothing of its own: the cache is exactly what video reads, so the render finds every panel done. What the stage buys is that the slow, fallible part (seconds per panel) has its own progress bar and fails under its own name ("Text removal failed on panel N") instead of as a video stitch error.

It is **optional** (`OPTIONAL_STAGES`, `stageEnabled`): while `remove_text` is `off` it is not run, gets no `jobs` row, is skipped by resume, and is absent from every status the renderer receives, so the timeline hides it.

## UI

- Series → Settings → **Video**: "Keep the text" / "Remove detected text".
- Editor inspector: "Keep original text in this panel" (shown only while the series removes text); the program monitor shows the cleaned frame.
- The `clean` stage tile (`Eraser` icon, `tile-clean`).

## Gotchas

- Cleaning needs the bubble boxes, so a chapter identified before the facebubble model (no `bubbles_model`) is not cleaned until castId runs again.
- The cleaning worker shares one serialized GPU queue with every other pool (`runGpuInference`).
- The anime LaMa refold script is not in the repo yet; `build-cleaning-models.sh` builds only the OCR pair.
