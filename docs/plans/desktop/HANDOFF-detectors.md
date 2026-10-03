# Handoff: detector work (plans 10 and 11)

> Written 2026-10-02 06:50 IST at the end of a long session, so that a fresh session (another account) can carry on
> exactly where it stopped. Read this whole file first, then `CLAUDE.md`, then the plan you are working on.

> **Moved 2026-10-04:** both training kits now live in `training/` at the repo root (tracked in git), and their
> runbooks in `docs/training/`. Paths below that start `apps/desktop/tools/training/` are now `training/`.

> **Where things stand (2026-10-03):** the face + bubble model is integrated in the app (plan 10 §12 is done, commits
> there). The panel model is built and its app path exists, but the gate fails for now and the app still runs
> `best.onnx`: see [13](13-panel-detector-integration.md). Panels Kaggle runs: v6/v7 froze at 83,895 bytes of
> training log (the stdout pipe nobody drained), fixed in v8 (completed, 50 epochs).

## 0. Rules the user insists on (each one was learned the hard way)

1. **Never train, or run long model jobs, on the user's PC.** It has no GPU and the user objects. The only local
   checks allowed are code checks and an **inference-only** rehearsal on ≤10 panels (§3.4). All training,
   labelling at scale and evaluation happen on Kaggle.
2. **Never push to Kaggle without the user's explicit go.** Every push spends their ~30 GPU-h/week.
3. **Before any push, run the exact notebook locally (inference only, §3.4).** Eight Kaggle runs failed in a row;
   six were bugs that a local run would have caught. The user's verdict: "these many errors is unacceptable".
4. **GPU settings come only from numbers measured in a Kaggle log**, never from assumptions (a guessed batch of 16
   would have run out of memory; batch 8 measured 12,165 MB of 15,360).
5. The app DB is read through a **copy** only. `.env` is read by key, never whole. No commits or pushes unless the
   user asks. Never re-chunk a chapter the user has corrected (`chunk.ts:100` deletes and recreates its panels).
6. Explain in plain words; the user found long technical answers hard to follow ("can you simplify").

## 1. Where things stand

| Item | State |
|---|---|
| Plan 10, face + bubble model | Kit built and proven on Kaggle. **Full run = kernel version 11, pushed 2026-10-02 ~04:00 IST, ~12 h. Status RUNNING at 06:46.** |
| Plan 11, panel model | Planned; waiting on the user to correct chapters. Nothing built yet. |
| Plan 12, manga | Recorded as future work only. |
| Commits | The facebubble kit (`apps/desktop/tools/training/facebubble/`) is **untracked**; plans 11, 12 and this file are uncommitted. The user has not asked to commit. |
| Other uncommitted files | `panels.ts`, `series.ts`, `schema.ts`, `mangadex/api.ts`, `download.ts`, drizzle `0033_*`, `Series*` UI, `db.check.ts` … belong to **another session**. Do not touch or commit them. |

## 2. Kaggle setup (already done by the user)

- Account `dinonomous` (phone-verified). Token: `~/.kaggle/access_token`. CLI: `~/.local/bin/kaggle` (Kaggle CLI 2.2.4;
  `kaggle_run.sh` adds `~/.local/bin` to PATH).
- Dataset `dinonomous/narrator-facebubble-data`: **panels only** (`manifest.json` + `real/*.jpg`, 3,210 panels,
  725 MB zip). Because it is a single zip, Kaggle mounts it **flat** under
  `/kaggle/input/datasets/dinonomous/narrator-facebubble-data/`; the code finds the folder by `manifest.json`.
- Kernel `dinonomous/narrator-facebubble`: the **code ships inside the notebook** (zip, base64, in cell 1). That is
  deliberate: Kaggle twice mounted a stale dataset version right after an upload reported "ready".
- GPU: 2× T4 detected, but training uses **one** (DDP on Kaggle's 2× T4 is a known hang source and hung for us).

## 3. Face + bubble kit (`apps/desktop/tools/training/facebubble/`)

### 3.1 Commands (run from the kit folder)

```bash
./kaggle_run.sh status                      # RUNNING / COMPLETE / ERROR
./kaggle_run.sh build                       # fresh DB copy -> staging/dataset (panels)   [no models]
./kaggle_run.sh upload                      # new dataset version (only when panels changed)
./kaggle_run.sh render --preflight|--smoke|--full   # writes staging/kernel/ exactly as push would
./kaggle_run.sh push --preflight            # ~16 min GPU: every step for real, 2 epochs each, resume proof
./kaggle_run.sh push --full [--resume-from dinonomous/narrator-facebubble]
# pull only the small files (checkpoints are ~130 MB each; a full pull took >9 min):
kaggle kernels output dinonomous/narrator-facebubble -p out/<name> -q \
  --file-pattern '(\.log|\.json|\.txt|\.md|\.csv|\.jpg)$'
```

The kernel log `out/<name>/narrator-facebubble.log` is a JSON list of events. Read it with:

```python
import json; txt = "".join(e.get("data", "") for e in json.load(open("out/<name>/narrator-facebubble.log")))
```

Our own log lines start with `[HH:MM:SS]`; a failure shows as `Exception encountered at "In [n]"`.
There are no live logs while a run is going (`kaggle kernels logs` returns nothing); only status.
Background watchers on this machine are killed after about 10 minutes, so check status when the user asks.

### 3.2 What the full run (v11) does

Phase A labels about 3,200 app panels plus 8,000 safebooru images with the teachers, about 1.5 h. Phase B is the
contest: YOLOX-S @960 against RF-DETR-S @640, 1 h each on 40% of the data, and the winner is the one with the best
face recall that passes the latency gate. Phase C trains the winner on everything for the rest of the session's
budget, up to 8 h. Phase D runs the gates on the held-out chapters, the size sweep, the INT8 trial, the framing
comparison against the 732 hand trims, and the stamped export with its model card. Each phase checks the 11.25 h
guard; if a phase doesn't fit, it writes `out/next_session.json` and stops cleanly.

### 3.3 When v11 finishes (plan 10 §11 S6)

1. `./kaggle_run.sh status`, then pull the small files (above) into `out/full11/`.
2. Report to the user, simply:
   - the contest table (`bakeoff.json`);
   - the gate table at the end of the log (and `eval/final/report.json`);
   - the size sweep and INT8 result;
   - the framing stats (`framing/framing.json`).

   **Look at** `eval/final/disagree_*.jpg` and `framing/framing_*.jpg` and describe what is wrong in them.
3. If the gates miss: say which, by how much, and give the per-size and per-series breakdown. Propose a resume
   session: `push --full --resume-from dinonomous/narrator-facebubble` (up to 6 h). **This needs the user's go.**
4. Add one line to `docs/plans/desktop/09-model-ownership.md` pointing at `tools/training/facebubble/README.md`.
5. **A reminder is owed to the user** (they asked for it): the panel model is next (plan 11).
6. The final model is `out/full11/out/exports/facebubble.onnx` (pull it with `--file-pattern 'facebubble\.onnx$'`).
   App integration is a separate stage (plan 10 §12): it is not started, and publishing comes only after counsel.

### 3.4 Local inference-only rehearsal (the check before any push)

`.rehearsal/` (gitignored) holds a Python 3.12 venv `kenv` with torch 2.10 CPU (Kaggle's version), plus a fake Kaggle
root `kroot/`. The notebook's own install cell runs for real, and the paths are Kaggle's (`FB_KAGGLE_ROOT`).

```bash
./kaggle_run.sh render --preflight >/dev/null
R=$PWD/.rehearsal; K=$R/kroot; rm -rf $K/working/* $K/temp/*
cp notebook.ipynb $R/local.ipynb
python3 set_run.py $R/local.ipynb '{"preflight": True, "RUN": {"B_bakeoff": False, "C_train": False},
  "cfg": {"smoke_real": {"test": 4, "val": 2, "train": 4}, "smoke_safebooru_per_group": 0,
          "eval": {"int8_calib_images": 5, "latency_images": 4}}}' staging/kit
cd $R && TMPDIR=$R/tmp FB_KAGGLE_ROOT=$K kenv/bin/python -m papermill -k fbkaggle local.ipynb local.out.ipynb --cwd $R
```

- **Training is OFF** here. Phase D uses a GPU-trained checkpoint mounted as a "previous session" in
  `kroot/input/notebooks/dinonomous/narrator-facebubble/out/` (`state.json` + `ckpt/final/checkpoint_best_ema.pth`,
  a symlink into `out/smoke8/`).
- The last run passed every cell in 2.5 min.
- `/tmp` on this machine is a 14 GB RAM disk, so keep big files in `.rehearsal/`, not `/tmp`.
- Self-checks: `python -m src.teachers`, `python -m src.evaluate`, `python -m src.framing`.

### 3.5 How the kit differs from plan 10 as written (and why)

| Change | Evidence |
|---|---|
| Code embedded in the notebook (`set_run.py`); dataset = panels only | v4 and v6 ran a stale dataset version |
| Panels found by `manifest.json` next to `real/`, any depth | v10: a single-zip upload is mounted flat |
| YOLOX `-d 1` (one GPU) | the v5/v6 2-GPU runs hung after a dataloader crash; this is a known Kaggle DDP issue |
| YOLOX batch 8 @ 960 | measured: 12,165 MB, 0.31–0.33 s/iter, cuDNN warm-up 40 s on the first iteration |
| Calibration models the per-epoch overhead (YOLOX: from log timestamps; RF-DETR: 3 runs) | v8: YOLOX took 2.2× its prediction; RF-DETR took 21 min against a predicted 10 |
| Exp floats `degrees/shear/translate`; YOLOX's built-in eval disabled via a property | v5 crash (`int has no len`); its eval hung at the end of the epoch |
| Checkpoint `latest_ckpt.pth` kept by `collect` (resume needs it) | found in review |
| RF-DETR batch 4 × accumulation 4, validation capped at 400, `resume=last.ckpt` (full PTL state) | RF-DETR T4 docs; its auto-batch picked 6 on a T4 |
| `preflight` mode (fixed 2 epochs, resume proof) instead of the 45-min smoke | v9 preflight passed in 16 min |
| WBF `conf_type: max`; `text_free` excluded from the ambiguity drop | safebooru drop rate went 29% → 13% |
| Face boxes enlarged (`face_expand` top 0.35, sides 0.12, bottom 0.05) | the user wants hair/head covered; when integrating, lower the app's `faceMargin` |
| A class with no ground truth in the test set is judged on false positives | v8 showed `text_free` 0/0 as a FAIL |
| `state.json` stores checkpoint paths relative to `out/` | a resumed session mounts `out/` elsewhere |

### 3.6 Run history

| Ver | Result | Cause → fix |
|---|---|---|
| 1 | error | the kit path assumption → glob search |
| 2 | error | account not phone-verified (no internet, no GPU) → the user verified it |
| 3 | error | `pip install -e` YOLOX failed → `PYTHONPATH` instead |
| 4 | error | stale dataset (old code) |
| 5 | error | YOLOX `degrees: 0` was an int → crash; calibration hang |
| 6 | error | stale dataset again → code moved into the notebook |
| 7 | error | my placeholder left a comment as code → `set_run.py` now compiles cell 1 |
| 8 | **complete** (old code) | revealed the calibration underestimates |
| 9 | **preflight passed** (16 min) | — |
| 10 | error | flat dataset mount → find by `manifest.json` |
| 11 | **FULL run, in progress** | — |

### 3.7 Measured numbers worth keeping

- Current face model (teacher): 2.31 s/panel on the dev CPU. The student is 0.06–0.07× that, about 15× faster.
- Teacher labelling: 0.55 s/img on a T4 and 3.8 s/img on the dev CPU. Face retention against the app's view is 100%
  at `keep_conf` 0.5.
- The data changed on 2026-10-02: Mafia Nanny now has 2,310 train / 456 val / 83 test panels. **Rendezvous now has 0
  panels** (it had 92). Ask the user whether that was intended.

## 4. Panel model (plan 11): what to do next

Read [11-panel-detector.md](11-panel-detector.md). The user's decisions are recorded there:
1. Rule A: the panel widens to include attached side bubbles.
2. Gutter bubbles go to the tail's panel.
3. Mafia Nanny ch37–40 are locked in, with ch40 as the test chapter; more series come from the user.
4. The user corrects bboxes in the app and **says which chapters are done** (no app changes).
5. Manga is excluded.

The next steps, in order:
1. Write `apps/desktop/tools/training/panels/LABELLING.md` (plan 11 §A) and ask the user to re-check ch37–40
   against it.
2. Wait for the user's list of corrected chapters (recommended set: plan 11 table, minimum about 11 chapters).
3. Build the export (plan 11 §B) and the QA sheets. **No GPU, and no models on the PC.** The user reviews the sheets.
4. Only then build the Kaggle part, reusing the facebubble kit pattern, and push a preflight first, after the
   user's go.

Background reading: memories `chunk-merge-audit`, `panel-model-training-plan`; scorer
`apps/desktop/tools/eval-out/chunk/score_all.py`.

## 5. Open items owned by the user

- Import more series (different art styles) for both models.
- Counsel items (plan 09): training on AGPL-teacher labels, safebooru, and publishing.
- Push the earlier commits when ready (none were pushed). Model publishing: only vision_model, kokoro and voices;
  never the two AGPL YOLO files.
