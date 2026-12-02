# Frame model (the video frame of a panel): runbook

Kit: `training/framing`, a copy of the panel kit (`training/panels`) with its own dataset builder. Shared setup and
Kaggle traps: [README.md](README.md).

**What it is.** A YOLOX-S detector with one class, `frame`. It looks at a panel crop and draws the video frame a
person would choose. It learns only from **hand frames**: `panels.trim_bbox`, set in the editor. The auto frame
(`auto_trim_bbox`, from `features/cast/framing.ts`) is never a label, because training on it would teach the rule
instead of the person. Choosing "full panel" (`[0,0,w,h]`) counts as a real choice.

**Why temporary.** It drafts frames for you to correct, so the framing pass goes faster while more hand frames
build up. The frame then moves into the facebubble model at its next retrain
([tail-detection.md](tail-detection.md)).

## v1 (2026-10-16)

| | |
|---|---|
| Data | 1,782 hand frames: Raising Villains ch1-10 (1,017), Mafia Nanny (765) |
| Split | test: RV ch10, MN ch40 and ch44 (196). val: RV ch9, MN ch41 (137). train: the rest (1,449) |
| Input | 960 × 640 (h × w), top-left letterbox on 114, BGR 0-255: the panel model's contract at another size |
| Training | 80 epochs, batch 8, no mosaic (a frame is about ONE whole panel), flips on |
| Output | `frame_detector.onnx`; the frame is the single most confident box |

### v1 result (Kaggle `narrator-framing` v1, `out/full1`)

Held-out test panels, IoU with the hand frame (`eval_local.py`):

| | n | median | IoU >= 0.7 | IoU >= 0.85 | mean |
|---|---|---|---|---|---|
| model, all test panels | 196 | 0.903 | 91.3 % | 69.9 % | 0.880 |
| model, panels that also have a rule frame | 113 | 0.943 | 92.9 % | 81.4 % | 0.906 |
| same, snapped to the preset ratios | 113 | 0.861 | 85.8 % | 55.8 % | 0.834 |
| rule (`auto_trim_bbox`), same panels | 113 | 1.000 | 75.2 % | 65.5 % | 0.866 |

- **The raw model beats the rule on every measure but exact matches.** The rule's median of 1.000 means over half
  of those hand frames are the rule's own frame, accepted unchanged, so the comparison favours the rule.
- **Snapping to the presets hurts.** Only 81 of 196 hand frames are at a preset ratio; people frame freely. Use the
  model's box as is.
- **Mafia Nanny's test panels** (84, no rule frame stored): model median 0.860, 89.3 % at 0.7 or above.

## v2 (2026-11-15)

| | |
|---|---|
| Data | 4,024 hand frames: Raising Villains (3,020), Mafia Nanny (1,004). Dataset `datasets/frames_v2` |
| Split | same chapters as v1 (RV 10 + 60 test, 9 + 35 val; MN 40 + 44 test, 41 val): train 3,645, val 137, test 242 |
| Training | same recipe as v1; Kaggle `narrator-framing` v2, about 2.5 h (v1: 59 min on 1,449 train images) |
| Installed | fp32 `4e0b9aa1…` until 2026-11-20; since then the int8 graph `06f45e86…` (see Speed). Dev app only. NOT yet published to R2 |

Held-out test panels (`eval_local.py`, both models on the same 242 panels; v1 trained without ch60's frames):

| | v1 | v2 | rule |
|---|---|---|---|
| median IoU, all 242 | 0.908 | 0.930 | n/a |
| IoU >= 0.85, all 242 | 70.2 % | 76.0 % | n/a |
| median IoU, 159 panels with a rule frame | 0.931 | 0.958 | 0.938 |
| IoU >= 0.85, same 159 | 78.6 % | 81.1 % | 68.6 % |

Unlike v1, the model's median now beats the rule's. Snapping to presets still hurts (median 0.861).
v1 weights are kept in `out/full1/out/`.

## Speed (2026-11-20): int8 on CPU

The app ships the **int8** graph (`quantize.py`: static QDQ, per-channel, calibrated on 64 val images, the whole
`/head/` kept fp32) and runs it on **CPU only** (`ml/workerPool.ts` `getFramePool` / `runFrameInference`).

Held-out test panels (242), CPU 8 threads, `quantize.py`:

| | ms / panel | median IoU | IoU >= 0.85 | IoU >= 0.95 | size |
|---|---|---|---|---|---|
| fp32 | 66 | 0.928 | 74.8 % | 42.1 % | 36 MB |
| **int8, head fp32 (shipped)** | **40** | 0.928 | 74.4 % | 40.9 % | 15 MB |
| int8, whole graph | 26 | 0.000 | 0 % | 0 % | 9.5 MB |
| int8, head convs int8 too | 29 | 0.912 | 69.8 % | 28.1 % | 9.6 MB |

The head concatenates 0-1 scores and raw box offsets into one tensor, so one int8 scale cannot hold both.

One real panel (MN ch59), `tools/evals/resource-bench.mjs`, 10 warm runs, Ryzen (16 threads) + AMD HawkPoint iGPU:

| | CPU 4 threads | CPU 8 threads | WebGPU |
|---|---|---|---|
| fp32 | 83 ms | 52 ms | 45 ms |
| int8, head fp32 | 56 ms | 37 ms | ~800 ms |

- **int8 is CPU-only.** WebGPU cannot run its QDQ ops and is 17x slower. The pool pins `providers: ['cpu']`;
  `ONNX_EXECUTION_PROVIDERS` still overrides it (and then the pass goes through the GPU queue).
- **CPU also skips the GPU breath.** Every GPU pass sleeps `gpuBreathMs` afterwards (150 ms in balanced, 400 in quiet,
  `shared/settings/performance.ts`). Auto-frame on MN ch59 took 19 s for 65 panels (~290 ms each) before this change.
  Expected, NOT measured: that fp32 ran on WebGPU (the default cascade; no provider line was found in main.log) and that
  the breath was most of those 290 ms. The `[frame]` log line below is what confirms or corrects it.
- FP8 has no ONNX Runtime support on CPU or consumer GPUs. FP16 helps only on CUDA-class GPUs; untested here.
- Every framing run logs `[frame] ...: N/M panels in T ms (per panel: read X ms, model Y ms)`.
- **A fresh chunk frames during the scan** (`startChunkFraming`): a panel is framed as soon as `settledPanels` says no
  later window can change its box, while the panel model scans on. tools/checks/settledPanels.check.ts simulates 3,000
  scans: 71% of panels settle before the scan ends. Its time saving is not measured yet.
- The model in R2 is not published yet; publish the int8 file, not the fp32 one.
- A border snap on the model's box (move each edge to a nearby panel border) was tried and rejected: on the test
  panels it moved more edges away from the hand frame than towards it (best variant 30 better, 49 worse).

## Retrain, step by step

All commands run from `training/framing`.

1. **Build the dataset:** `./kaggle_run.sh dataset`. It reads a backup copy of the dev DB, never the live file,
   and writes `expect_images` into `config.yaml`. Use a new `DATA_DIR` for a new version.
2. **Upload:** `./kaggle_run.sh upload`.
3. **Train:** `./kaggle_run.sh push --full && ./kaggle_run.sh watch`. Use `--preflight` for 2 epochs.
4. **Score it against today's rule on the test panels** (local, CPU, inference only):
   ```bash
   ../.venv/bin/python eval_local.py out/<ts>/out/frame_detector.onnx
   ```
   Prints the median IoU with the hand frames and the share at 0.7 and above, for the model and for
   `auto_trim_bbox` on the same panels, per series.
5. **Quantize for the app:** `../.venv/bin/python quantize.py out/<ts>/out/frame_detector.onnx` writes
   `frame_detector_int8.onnx` beside it and prints both scores. Ship the int8 file as `frame_detector.onnx` only if
   its scores stay within about a point of fp32 (see "Speed").

## Before the app uses it

- It must beat the rule on the test panels (same panels, same yardstick).
- It is used unsnapped: hand frames are mostly not at a preset ratio, and snapping costs IoU (v1 table above).
- New series: add one test chapter to `split` before building.
