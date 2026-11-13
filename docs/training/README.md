# Training the detector models

Narrator runs two models we trained ourselves. The training code lives in **`training/`** at the repo root. Training
runs on **Kaggle** (free GPUs), driven from your machine by one script per model. These pages take you from zero to a
model in the app without needing any other context.

| Model | What it finds | Kit | Runbook | Architecture (licence) | Last good run | In the app |
|---|---|---|---|---|---|---|
| `panel_detector.onnx` | panels in a 4000 px window of a chapter strip | `training/panels` | [panels.md](panels.md) | YOLOX-S, input 1280×256 (Apache-2.0) | Kaggle `narrator-panels` **v9**, 2026-10-03 | chunk stage |
| `facebubble.onnx` | faces, speech bubbles, free text in a panel | `training/facebubble` | [facebubble.md](facebubble.md) | RF-DETR-S, input 768 (Apache-2.0) | Kaggle `narrator-facebubble` **v11**, 2026-10-02 | castId stage (faces + auto framing) |

A third kit, `training/faceid`, fine-tunes the cast face encoder (CLIP ViT-B/32). It has the same shape, and its runbook is [plan 16](../plans/desktop/16-face-encoder-finetune.md) until a first model ships.

Also here: [panel-labelling.md](panel-labelling.md), the rule for drawing panel boxes in the app (the training labels).
The planned successor to `facebubble` is documented in [speaker-assignment.md](speaker-assignment.md): one relation-aware RF-DETR that detects panel objects and assigns bubbles to visible speakers.

## Layout

```
training/
  set_run.py               shared: fills the notebook's placeholders (run mode + the zipped code kit)
  requirements-local.txt   the local CPU venv for both kits (dataset builds, self-checks, parity fixtures)
  .venv/                   that venv (gitignored)
  panels/                  ┐ one KIT per model, same shape:
  facebubble/              ┘
    config.yaml            EVERY tunable. Nothing else holds numbers
    build_dataset.py       app.db COPY -> training images + labels (runs locally)
    src/                   the training code that runs on Kaggle (pipeline.py = the phases the notebook calls)
    exps/                  YOLOX experiment file (reads its numbers from config.yaml through a JSON)
    notebook.ipynb         thin notebook: setup, install, then one cell per phase
    kaggle_run.sh          the driver: dataset/build, upload, push, status, watch, pull
    kaggle/*.json          Kaggle dataset + kernel metadata (@@USER@@ = your Kaggle username)
    requirements-kaggle.txt  what the notebook pip-installs on Kaggle
    parity_fixture.py      reference outputs for the app's parity evals (apps/desktop/tools/evals)
    datasets/  staging/  out/   gitignored: built data, what gets uploaded, what came back
```

Git tracks only the code. Datasets, staging, outputs, checkpoints and ONNX files stay on your disk (`.gitignore`
"Model training"). **Back up `training/*/out/`**: it holds the trained checkpoints and logs, the evidence that you made
the models (plan 15).

**Snapshot the labels before every training run:** `training/snapshot.sh` writes `~/narrator-datasets/<date>/`: a
consistent copy of `app.db`, the original chapter images (hardlinked, so no extra disk, and they outlive the app
deleting them), every kit's `config.yaml` and a `MANIFEST.txt` (commit + label counts). Any rendered dataset can be
rebuilt from one: `DB=<snapshot>/app.db STORAGE=<snapshot>/storage ./kaggle_run.sh dataset`. Hardlinks share this disk,
so copy the folder to an external drive for a real backup. Each build also keeps its DB copy as
`datasets/_db_copy_<name>.db`.

## One-time setup

1. **Kaggle account** with your phone **verified** (Settings → Phone). Without it, notebooks get no internet and
   no GPU.
2. **API token:** kaggle.com → Settings → API → *Create New Token*. Save it as `~/.kaggle/kaggle.json`, then
   `chmod 600 ~/.kaggle/kaggle.json`.
3. **Tools:** install [uv](https://docs.astral.sh/uv/), then `uv tool install kaggle`. Check with `kaggle config view`,
   which should print your username.
4. **Local venv** (CPU only, about 6 GB because of torch; only the self-checks and parity fixtures need it):
   ```bash
   uv venv -p 3.12 training/.venv
   uv pip install --python training/.venv/bin/python -r training/requirements-local.txt \
     --extra-index-url https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match
   ```
   The dataset builds don't need it: `kaggle_run.sh` runs them with `uv run --with pyyaml --with pillow`.
5. **The dev app's data.** Training data comes from the dev app's database:
   `~/.config/my-nextron-app (development)/app.db` and `storage/`. Every script works on a **copy**, never the live DB.
   Override with `DB=… STORAGE=…` before `./kaggle_run.sh`.

## How a run works (both models)

```
app (you correct chapters) ──► build_dataset.py ──► staging/dataset ──upload──► Kaggle dataset (private)
                                                                                     │ mounted read-only
config.yaml + src/ + exps/ ──zip──► notebook cell 1 (set_run.py) ──push──► Kaggle notebook (private, T4 GPU)
                                                                                     │ ~1 h (panels) / ~11 h (facebubble)
out/<run>/ ◄──pull/watch── notebook output: ONNX, checkpoints, logs, reports
```

- **The code ships inside the notebook, not the dataset.** `render`/`push` zips `src/`, `exps/`, `config.yaml` and
  `requirements-kaggle.txt` into cell 1 (base64). A push therefore always runs exactly the code on your disk. Change
  code and push again: no re-upload needed.
- **The dataset only carries the images.** Re-upload only when the training data changed.
- **Run modes:** `push --preflight` is a tiny real run (about 20 min) that proves install, training, export and
  output before you spend hours. `push --full` is the real run. facebubble also has `--smoke` and
  `--resume-from <kernel>`.
- **Outputs:** `watch` polls every 1–5 min and pulls the finished output into `out/<timestamp>/`. Rename that folder
  to `out/full<version>/` so it's findable later.

## Kaggle facts and traps (each one cost a failed run)

| Fact / trap | What we do about it |
|---|---|
| A session dies at **12 h**; the free GPU quota is about **30 h a week** | facebubble checks the clock before each phase and writes `next_session.json`; resume with `--resume-from`. Panels takes about 1.3 h |
| Right after an upload says "ready", Kaggle can still mount the **old dataset version** | Code travels in the notebook; panels' `expect_images` in `config.yaml` stops the run if the image counts differ (`./kaggle_run.sh dataset` writes them) |
| A training subprocess writing to the notebook's pipe **froze at 83,895 bytes** of log (runs v6, v7, about 12 h lost each) | Trainers write stdout to a file (`train_stdout.log`) |
| Kaggle gives 1 or 2 T4s | Detected at runtime; panels uses 1 (`-d 1`); facebubble's YOLOX uses all, RF-DETR one |
| `pip install` can replace Kaggle's CUDA torch | Cell 2 pins the image's own torch/torchvision as constraints |
| Notebook and dataset must stay **private** | `is_private: true` in `kaggle/*.json`; the data is third-party manhwa (plan 15) |
| The output is capped at about 20 GB and holds everything under `/kaggle/working` | Only best/last checkpoints are kept |
| YOLOX's in-training COCO eval hangs or prints AP 0.00 | Disabled in `exps/` (`eval_interval` property); we evaluate ourselves |

## Rules (for you and for Claude sessions; each was learned the hard way)

1. **Never train on this PC.** It has no GPU. Locally only: dataset builds, self-checks, parity fixtures, a dry
   notebook run.
2. **No Kaggle push without the owner's explicit go.** Every push spends the weekly GPU quota.
3. **Preflight before a full run**, and for facebubble the local dry run too. Eight early runs failed in a row, six
   of them on bugs a local run would have caught.
4. **GPU settings come from numbers measured in a Kaggle log**, never from a guess (batch 8 at facebubble's 960
   measured 12 GB of 15).
5. **The app DB is only ever read through a copy.** Never re-chunk a corrected chapter.

## Changing things later

- **A number** (epochs, input size, thresholds, chapters): edit `config.yaml` only, then preflight, then full.
- **Panel input size or window size:** the app must change with it. See [panels.md](panels.md) "The contract with the
  app".
- **More or different training chapters:** correct them in the app, list them in `config.yaml`, rebuild the dataset,
  upload, push.
- **A new model version in the app:**
  1. copy the ONNX into `apps/desktop/resources/models/`;
  2. regenerate the parity fixture and run the app's parity eval;
  3. chunk or castId a fresh chapter in dev;
  4. publish it with `apps/api/scripts/publish-model.ts` (docs/INFRA.md "Publishing models"; never reuse a version).
- **Owner and licence:** `owner:` in both `config.yaml` files is your legal name, **Dineshwar Nagubothu**. facebubble
  stamps it into the ONNX metadata; panels doesn't yet (plan 15, stage A).
