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

## Before the app uses it

- It must beat the rule on the test panels (same panels, same yardstick).
- It is used unsnapped: hand frames are mostly not at a preset ratio, and snapping costs IoU (v1 table above).
- New series: add one test chapter to `split` before building.
