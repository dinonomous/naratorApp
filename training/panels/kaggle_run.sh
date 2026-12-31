#!/usr/bin/env bash
# Local driver for the Panel Detector Kaggle run. Runbook: docs/training/panels.md
# Usage: ./kaggle_run.sh dataset [--overwrite]|build|upload|render|push [--preflight|--full]|status|pull|watch
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
cd "$(dirname "$0")"

STG=staging
SLUG=narrator-panels
DATA_DIR="${DATA_DIR:-datasets/panels_v5_delta}"   # v5: only new windows + moved chapters; old v4 dataset stays on Kaggle
DATA_SLUG="${DATA_SLUG:-narrator-panels-v5-delta}"
DB="${DB:-$HOME/.config/my-nextron-app (development)/app.db}"
STORAGE="${STORAGE:-$HOME/.config/my-nextron-app (development)/storage}"

# config.yaml golden chapters -> PNG windows + labels + COCO in $DATA_DIR (works on a copy of app.db). v5 builds the
# DELTA only; Kaggle merges it with the old full dataset via src/merge_datasets.py and checks config expect_images.
cmd_dataset() {
  uv run --quiet --with pyyaml --with pillow python build_dataset.py --out "$DATA_DIR" --db "$DB" --storage "$STORAGE" "$@"
  # v5 is the delta: config.yaml expect_images is the MERGED count (old v4 + delta - merge.drop), set once from the
  # merged result, not overwritten with this delta's own count.
  python3 - "$DATA_DIR" <<'PY'
import os, sys
n = {k: len(os.listdir(os.path.join(sys.argv[1], k, "images"))) for k in ("train", "val", "test")}
print("delta images:", n)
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
  echo "Building staging/delta from $DATA_DIR ..."
  mkdir -p "$STG/delta/annotations" "$STG/kernel"
  cp "$DATA_DIR/coco_train.json" "$STG/delta/annotations/instances_train2017.json"
  cp "$DATA_DIR/coco_val.json"   "$STG/delta/annotations/instances_val2017.json"
  cp "$DATA_DIR/coco_test.json"  "$STG/delta/annotations/instances_test2017.json"
  for sp in train val test; do
    dst="$STG/delta/${sp}2017"
    rm -rf "$dst" && mkdir -p "$dst"
    cp -al "$DATA_DIR/$sp/images/." "$dst/"
  done
  sub kaggle/delta-dataset-metadata.json > "$STG/delta/dataset-metadata.json"
  echo "Delta staged in $STG/delta ($(du -sh "$STG/delta" | cut -f1))"
}

cmd_upload() {
  need
  cmd_build
  echo "Uploading delta dataset to Kaggle as $USER_/$DATA_SLUG..."
  # --dir-mode zip writes a zip of every folder to TMPDIR first; point it at staging so /tmp's quota is untouched.
  export TMPDIR="$PWD/$STG/tmp"; rm -rf "$TMPDIR"; mkdir -p "$TMPDIR"
  trap 'rm -rf "$TMPDIR"' EXIT
  if kaggle datasets status "$USER_/$DATA_SLUG" >/dev/null 2>&1; then
    kaggle datasets version -p "$STG/delta" -m "panels v5 delta $(date +%F)" --dir-mode zip
  else
    kaggle datasets create -p "$STG/delta" --dir-mode zip
  fi
  echo "Waiting for dataset to register..."
  sleep 30
  until kaggle datasets status "$USER_/$DATA_SLUG" 2>&1 | grep -qx ready; do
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
