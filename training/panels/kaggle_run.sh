#!/usr/bin/env bash
# Local driver for the Panel Detector Kaggle run. Runbook: docs/training/panels.md
# Usage: ./kaggle_run.sh dataset [--overwrite]|build|upload|render|push [--preflight|--full]|status|pull|watch
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
cd "$(dirname "$0")"

STG=staging
SLUG=narrator-panels
DATA_DIR="${DATA_DIR:-datasets/panels_v4}"   # bump the name for a new dataset version: DATA_DIR=datasets/panels_v5
DB="${DB:-$HOME/.config/my-nextron-app (development)/app.db}"
STORAGE="${STORAGE:-$HOME/.config/my-nextron-app (development)/storage}"

# config.yaml golden chapters -> PNG windows + labels + COCO in $DATA_DIR (works on a copy of app.db), then writes the
# image counts into config.yaml expect_images, which the notebook checks against what Kaggle mounted.
cmd_dataset() {
  uv run --quiet --with pyyaml --with pillow python build_dataset.py --out "$DATA_DIR" --db "$DB" --storage "$STORAGE" "$@"
  # Counted from the files, as the notebook counts them: stats.json's train windows are planned BEFORE the series cap.
  python3 - "$DATA_DIR" <<'PY'
import os, re, sys
n = {k: len(os.listdir(os.path.join(sys.argv[1], k, "images"))) for k in ("train", "val", "test")}
line = "expect_images: {" + ", ".join(f"{k}: {v}" for k, v in n.items()) + "}"
cfg = open("config.yaml").read()
open("config.yaml", "w").write(re.sub(r"^expect_images: \{.*\}$", line, cfg, flags=re.M))
print("config.yaml", line)
PY
}

need() {
  command -v kaggle >/dev/null || { echo "missing: kaggle CLI (uv tool install kaggle)"; exit 1; }
  [ -f ~/.kaggle/access_token ] || [ -f ~/.kaggle/kaggle.json ] || { echo "missing: ~/.kaggle/access_token or kaggle.json"; exit 1; }
  USER_=$(kaggle config view 2>/dev/null | sed -n 's/^- username: //p')
  [ -n "$USER_" ] || { echo "kaggle CLI found no username: check the token"; exit 1; }
}

sub() { sed "s#@@USER@@#$USER_#g" "$1"; }

cmd_build() {
  need
  echo "Building staging/dataset from $DATA_DIR ..."
  mkdir -p "$STG/dataset/annotations" "$STG/kernel"
  
  # Format COCO annotations for YOLOX standard layout
  cp "$DATA_DIR/coco_train.json" "$STG/dataset/annotations/instances_train2017.json"
  cp "$DATA_DIR/coco_val.json"   "$STG/dataset/annotations/instances_val2017.json"
  cp "$DATA_DIR/coco_test.json"  "$STG/dataset/annotations/instances_test2017.json"

  for sp in train val test; do
    dst="$STG/dataset/${sp}2017"
    rm -rf "$dst" && mkdir -p "$dst"
    cp -al "$DATA_DIR/$sp/images/." "$dst/"
  done

  sub kaggle/dataset-metadata.json > "$STG/dataset/dataset-metadata.json"
  echo "Dataset staged in $STG/dataset ($(du -sh "$STG/dataset" | cut -f1))"
}

cmd_upload() {
  need
  cmd_build
  echo "Uploading dataset to Kaggle as $USER_/$SLUG-data..."
  # --dir-mode zip writes a zip of every folder to TMPDIR first: 18 GB for panels_v4, past /tmp's quota (EDQUOT).
  export TMPDIR="$PWD/$STG/tmp"; rm -rf "$TMPDIR"; mkdir -p "$TMPDIR"
  trap 'rm -rf "$TMPDIR"' EXIT
  if kaggle datasets status "$USER_/$SLUG-data" >/dev/null 2>&1; then
    kaggle datasets version -p "$STG/dataset" -m "panels data $(date +%F)" --dir-mode zip
  else
    kaggle datasets create -p "$STG/dataset" --dir-mode zip
  fi
  echo "Waiting for dataset to register..."
  sleep 30
  until kaggle datasets status "$USER_/$SLUG-data" 2>&1 | grep -qx ready; do
    echo "waiting for dataset..."
    sleep 20
  done
  echo "Dataset is READY on Kaggle!"
}

cmd_render() {
  need
  local mode="full"
  while [ $# -gt 0 ]; do
    case "$1" in
      --preflight) mode=preflight;;
      --full) mode=full;;
    esac
    shift
  done

  local run='{}'
  case "$mode" in
    preflight) run='{"preflight": True}';;
    full) run='{"preflight": False}';;
  esac

  mkdir -p "$STG/kernel" "$STG/kit"
  rm -rf "$STG/kit"/*
  cp -r src exps config.yaml requirements-kaggle.txt "$STG/kit/"
  find "$STG/kit" -name __pycache__ -prune -exec rm -rf {} +

  cp notebook.ipynb "$STG/kernel/notebook.ipynb"
  python3 ../set_run.py "$STG/kernel/notebook.ipynb" "$run" "$STG/kit"
  sub kaggle/kernel-metadata.json > "$STG/kernel/kernel-metadata.json"
  echo "Rendered $STG/kernel ($mode)"
}

cmd_push() {
  need
  cmd_render "$@"
  echo "Pushing notebook to Kaggle as $USER_/$SLUG..."
  kaggle kernels push -p "$STG/kernel"
}

cmd_status() {
  need
  kaggle kernels status "$USER_/$SLUG"
}

cmd_pull() {
  need
  local d="out/$(date +%Y%m%d-%H%M)"
  mkdir -p "$d"
  echo "Pulling kernel output to $d..."
  kaggle kernels output "$USER_/$SLUG" -p "$d"
  echo "Pulled to $d"
}

cmd_watch() {
  need
  while :; do
    s=$(kaggle kernels status "$USER_/$SLUG" 2>&1 || true)
    echo "$(date +%T) $s"
    case "$s" in
      *COMPLETE*|*ERROR*|*CANCEL*) break;;
    esac
    sleep 60
  done
  cmd_pull
}

c="${1:-}"; shift || true
case "$c" in
  dataset|build|upload|render|push|status|pull|watch) "cmd_$c" "$@";;
  *) sed -n 3p "$0"; exit 1;;
esac
