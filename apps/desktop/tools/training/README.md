# training

Standalone Python environment for the app's local ONNX models — panel
detection today, CLIP/other fine-tunes later. Separate from the Nextron app on
purpose: none of this needs Electron, and it needs a Python version the app's
Node tooling doesn't (see below).

## Setup

```bash
~/.pyenv/versions/3.10.14/bin/python3 -m venv tools/training/.venv
tools/training/.venv/bin/pip install -r tools/training/requirements.txt
```

Python **3.10.14** via pyenv — the system default (3.14) has no prebuilt torch
wheels. This box has **no GPU** (`torch.cuda.is_available()` is `False`), so
this env is for dataset export and ONNX export/validation; the actual
training run happens on a rented/Colab GPU using this same
`requirements.txt`.

## 1. Export a dataset

```bash
tools/training/.venv/bin/python tools/training/export_panels.py \
  --out tools/training/datasets/panels \
  --series the-mafia-nanny-legacy,morgana-and-oz \
  --val-every 3
```

Reads `panels.bbox*` straight out of `app.db` and slices each chapter's raw
image with the exact same 4000px/2000px-stride sliding window the chunk stage
runs inference on (`main/features/chunking/chunk.ts` ::
`slidingWindowDetect`, sized by `chunkerConfig` in `main/core/config.ts`) —
training data has to look like what the model actually sees, edge-clipped
panels included. `--series` is optional (omit it to export every series with
panels); val split is per-chapter, not per-window, since neighbouring windows
share 50% of their pixels.

`--val-every 3` rather than the script's default of 5: `morgana-and-oz` only
has 3 chapters, and the split is computed **per series** — at the default
every-5th, a 3-chapter series never produces a single val chapter.

Current export (`the-mafia-nanny-legacy` + `morgana-and-oz`, 33 chapters):
**1275 train + 703 val** 800×4000 PNG windows, one label file each, `nc: 1`.
(`the-mafia-nanny-legacy` chapter 1 was pulled after export — it's a
different chapter mis-synced under the `ch1` slot, not a real chapter 1.)

## 2. Train

Fine-tune from the app's current checkpoint (`resources/models/best.onnx` was
exported from `TheNarrator/app/chunker/model/best.pt`), not from scratch —
`imgsz` must stay **512** (the ONNX graph is a static `[1,3,512,512]` input):

```bash
tools/training/.venv/bin/yolo detect train \
  model=/home/dineshwar/Documents/GitHub/TheNarrator/app/chunker/model/best.pt \
  data=tools/training/datasets/panels/data.yaml \
  imgsz=512 epochs=60 patience=20 batch=8 \
  mosaic=0.0 scale=0.1 \
  project=tools/training/runs name=panels
```

`mosaic=0.0`/`scale=0.1` (not the notebook's `0.8`/`0.3`): a window is
800×4000, tiling four of those into one mosaic — or scaling one by 30% —
produces a scale distribution inference never sees.

## 3. Export back to ONNX

```bash
tools/training/.venv/bin/yolo export \
  model=tools/training/runs/panels/weights/best.pt \
  format=onnx imgsz=512
```

No `nms=True` — `main/ml/workers/yolo.worker.ts` decodes the raw `[1,5,N]`
head itself (see `main/shared/media/panelGeometry.ts` :: `decodeYoloOutput`).
Back up the current model before replacing it:

```bash
cp resources/models/best.onnx resources/models/best.onnx.bak
cp tools/training/runs/panels/weights/best.onnx resources/models/best.onnx
```

Restart the app to reload the session.
