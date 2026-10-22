#!/usr/bin/env bash
# Local driver for the Kaggle run.  Usage: ./kaggle_run.sh build|upload|build-manhwa|upload-manhwa|render|push [--preflight|--full|--finetune]|status|pull|watch
#        ./kaggle_run.sh teacher [--preflight]   MagiV2 over the labelled manhwa panels (score with score_teacher.py)
# Prerequisites (you, once): docs/training/README.md "One-time setup", plus Manga109-s on disk (config.yaml manga109).
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"   # uv tool install puts kaggle here
cd "$(dirname "$0")"
STG=staging
SLUG=narrator-speaker

need() {
  [ -z "${SP_OFFLINE:-}" ] || { USER_=offline; return; }   # SP_OFFLINE=1: build the staging dirs without Kaggle credentials
  command -v kaggle >/dev/null || { echo "missing: kaggle CLI (uv tool install kaggle)"; exit 1; }
  [ -f ~/.kaggle/access_token ] || [ -f ~/.kaggle/kaggle.json ] || { echo "missing: ~/.kaggle/access_token or kaggle.json (kaggle.com > Settings > API > Create New Token)"; exit 1; }
  USER_=$(kaggle config view 2>/dev/null | sed -n 's/^- username: //p')
  [ -n "$USER_" ] || { echo "kaggle CLI found no username: check the token"; exit 1; }
}

sub() { sed "s#@@USER@@#$USER_#g" "$1"; }

# Manga109-s -> frame crops + manifest, plus the frozen detector. Writes the frame count into config.yaml
# (expect_frames), which the notebook checks against what Kaggle mounted.
cmd_build() {
  need
  rm -rf "$STG/dataset"; mkdir -p "$STG/dataset/model" "$STG/kernel"
  uv run --quiet --with pyyaml --with pillow python build_dataset.py --out "$STG/dataset/frames" ${BOOKS:+--books "$BOOKS"}
  cp "$(python3 -c "import re,sys;print(re.search(r'^  model: (\S+)', open('config.yaml').read(), re.M).group(1))")" "$STG/dataset/model/facebubble.onnx"
  python3 - <<'PY'
import json, re
n = len(json.load(open("staging/dataset/frames/manifest.json")))
cfg = open("config.yaml").read()
assert re.search(r"^expect_frames: \d+$", cfg, flags=re.M), "config.yaml lost its expect_frames line"
open("config.yaml", "w").write(re.sub(r"^expect_frames: \d+$", f"expect_frames: {n}", cfg, flags=re.M))
print(f"config.yaml expect_frames: {n}")
PY
  sub kaggle/dataset-metadata.json > "$STG/dataset/dataset-metadata.json"
  echo "built: $(du -sh "$STG/dataset" | cut -f1) dataset in $STG/dataset"
}

# upload <staging dir> <dataset slug>
upload_dir() {
  # A dir staged with SP_OFFLINE=1 carries the placeholder user "offline". Kaggle refuses it, the CLI still exits 0,
  # and the wait below then never ends (it cost an hour once): stop here instead.
  grep -q "\"id\": \"$USER_/$2\"" "$1/dataset-metadata.json" || { echo "$1 was not staged for $USER_/$2 (built with SP_OFFLINE?): rebuild it first"; exit 1; }
  if kaggle datasets status "$USER_/$2" >/dev/null 2>&1; then
    kaggle datasets version -p "$1" -m "speaker data $(date +%F)" --dir-mode zip
  else
    kaggle datasets create -p "$1" --dir-mode zip
  fi
  sleep 60   # status reports the OLD version as ready until the new one registers
  local tries=0
  until [ "$(kaggle datasets status "$USER_/$2" 2>&1)" = ready ]; do
    tries=$((tries + 1)); [ "$tries" -le 45 ] || { echo "dataset $USER_/$2 not ready after 15 min: $(kaggle datasets status "$USER_/$2" 2>&1 | tail -1)"; exit 1; }
    echo "waiting for dataset..."; sleep 20
  done
  echo "dataset ready"
}

cmd_upload() { need; upload_dir "$STG/dataset" "$SLUG-data"; }

# The app's own hand-made speaker labels (Cast ID > All panels > Label speakers) -> panel crops + manifest, plus the
# detector and the Manga109-trained heads to continue from. Reads a COPY of the dev DB, never the live file.
DB="${DB:-$HOME/.config/my-nextron-app (development)/app.db}"
STORAGE="${STORAGE:-$HOME/.config/my-nextron-app (development)/storage}"
cmd_build-manhwa() {
  need
  rm -rf "$STG/dataset_manhwa"; mkdir -p "$STG/dataset_manhwa/model" "$STG/dataset_manhwa/pretrained"
  DB="$DB" python3 -c "import os,sqlite3; s=sqlite3.connect('file:'+os.environ['DB']+'?mode=ro',uri=True); d=sqlite3.connect('$STG/app.db.copy'); s.backup(d)"
  uv run --quiet --with pyyaml --with pillow python build_manhwa.py --db "$STG/app.db.copy" --storage "$STORAGE" --out "$STG/dataset_manhwa/frames"
  cp "$(python3 -c "import re;print(re.search(r'^  model: (\S+)', open('config.yaml').read(), re.M).group(1))")" "$STG/dataset_manhwa/model/facebubble.onnx"
  local pre; pre=$(python3 -c "import re;print(re.search(r'pretrained: ([^ }]+)', open('config.yaml').read()).group(1))")
  cp "$pre/head_full.pth" "$pre/head_geometry.pth" "$STG/dataset_manhwa/pretrained/"
  python3 - <<'PY'
import json, re
n = len(json.load(open("staging/dataset_manhwa/frames/manifest.json")))
cfg = open("config.yaml").read()
assert re.search(r"^expect_frames_manhwa: \d+$", cfg, flags=re.M), "config.yaml lost its expect_frames_manhwa line"
open("config.yaml", "w").write(re.sub(r"^expect_frames_manhwa: \d+$", f"expect_frames_manhwa: {n}", cfg, flags=re.M))
print(f"config.yaml expect_frames_manhwa: {n}")
PY
  sub kaggle/dataset-manhwa-metadata.json > "$STG/dataset_manhwa/dataset-metadata.json"
  echo "built: $(du -sh "$STG/dataset_manhwa" | cut -f1) dataset in $STG/dataset_manhwa"
}

cmd_upload-manhwa() { need; upload_dir "$STG/dataset_manhwa" "$SLUG-manhwa-data"; }

# render the exact notebook that push sends: code kit embedded + run overrides. Usable without credentials.
cmd_render() {
  [ -n "${USER_:-}" ] || USER_=$(kaggle config view 2>/dev/null | sed -n 's/^- username: //p'); USER_=${USER_:-offline}
  local mode=""
  while [ $# -gt 0 ]; do case "$1" in --preflight) mode=preflight;; --full) mode=full;; --finetune) mode=finetune;; esac; shift; done
  [ -n "$mode" ] || { echo "needs --preflight, --full or --finetune"; exit 1; }
  local run='{}'
  [ "$mode" = preflight ] && run='{"preflight": True}'
  [ "$mode" = finetune ] && run='{"finetune": True}'
  mkdir -p "$STG/kernel"
  rm -rf "$STG/kit"; mkdir -p "$STG/kit"; cp -r src config.yaml requirements-kaggle.txt "$STG/kit/"   # always the current code
  find "$STG/kit" -name __pycache__ -prune -exec rm -rf {} +
  cp notebook.ipynb "$STG/kernel/notebook.ipynb"
  python3 ../set_run.py "$STG/kernel/notebook.ipynb" "$run" "$STG/kit"
  sub kaggle/kernel-metadata.json > "$STG/kernel/kernel-metadata.json"
  # --finetune mounts the manhwa dataset INSTEAD of the Manga109 one: paths() takes the first manifest it finds
  [ "$mode" != finetune ] || sed -i "s#$SLUG-data\"#$SLUG-manhwa-data\"#" "$STG/kernel/kernel-metadata.json"
  echo "rendered $STG/kernel ($mode)"
}

cmd_push() {
  need
  cmd_render "$@"
  kaggle kernels push -p "$STG/kernel"
}

# MagiV2 as teacher: its own kernel, on the already-uploaded manhwa dataset. --preflight = 16 panels.
cmd_teacher() {
  need
  local run='{}'; [ "${1:-}" = --preflight ] && run='{"limit": 16}'
  rm -rf "$STG/teacher_kernel" "$STG/teacher_kit"; mkdir -p "$STG/teacher_kernel" "$STG/teacher_kit"
  cp teacher.py "$STG/teacher_kit/"; cp teacher.ipynb "$STG/teacher_kernel/teacher.ipynb"
  python3 ../set_run.py "$STG/teacher_kernel/teacher.ipynb" "$run" "$STG/teacher_kit"
  sub kaggle/kernel-teacher-metadata.json > "$STG/teacher_kernel/kernel-metadata.json"
  kaggle kernels push -p "$STG/teacher_kernel"
}

cmd_status() { need; kaggle kernels status "$USER_/${KERNEL:-$SLUG}"; }

cmd_pull() { need; local d="out/$(date +%Y%m%d-%H%M)"; mkdir -p "$d"; kaggle kernels output "$USER_/${KERNEL:-$SLUG}" -p "$d"; echo "pulled to $d"; }

cmd_watch() {
  need
  while :; do
    s=$(kaggle kernels status "$USER_/${KERNEL:-$SLUG}" 2>&1); echo "$(date +%T) $s"
    case "$s" in *COMPLETE*|*ERROR*|*CANCEL*) break;; esac
    sleep 120
  done
  cmd_pull
}

c="${1:-}"; shift || true
case "$c" in build|upload|build-manhwa|upload-manhwa|render|push|teacher|status|pull|watch) "cmd_$c" "$@";; *) sed -n 2,3p "$0"; exit 1;; esac
