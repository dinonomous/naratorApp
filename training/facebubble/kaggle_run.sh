#!/usr/bin/env bash
# Local driver for the Kaggle run.  Usage: ./kaggle_run.sh build|upload|render|push [--preflight|--smoke|--full] [--labels] [--resume-from <kernel>]|status|pull|watch
#   --labels: phase A only (teacher labels incl. MagiV2 tails + QA sheets); a later --full --resume-from reuses them
# Prerequisites (you, once): Kaggle account + phone verification, kaggle.json in ~/.kaggle (chmod 600), `uv tool install kaggle`.
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"   # uv tool install puts kaggle here
cd "$(dirname "$0")"
DB="${DB:-$HOME/.config/my-nextron-app (development)/app.db}"
STORAGE="${STORAGE:-$HOME/.config/my-nextron-app (development)/storage}"
STG=staging
SLUG=narrator-facebubble

need() {
  [ -z "${FB_OFFLINE:-}" ] || { USER_=offline; return; }   # FB_OFFLINE=1: build the staging dirs without Kaggle credentials
  command -v kaggle >/dev/null || { echo "missing: kaggle CLI (uv tool install kaggle)"; exit 1; }
  [ -f ~/.kaggle/access_token ] || [ -f ~/.kaggle/kaggle.json ] || { echo "missing: ~/.kaggle/access_token or kaggle.json (kaggle.com > Settings > API > Create New Token)"; exit 1; }
  USER_=$(kaggle config view 2>/dev/null | sed -n 's/^- username: //p')
  [ -n "$USER_" ] || { echo "kaggle CLI found no username: check the token"; exit 1; }
  grep -q '<FULL LEGAL NAME>' config.yaml && { echo "set owner: in config.yaml first (it is stamped into the model)"; exit 1; } || true
}

sub() { sed "s#@@USER@@#$USER_#g" "$1"; }

cmd_build() {
  need
  mkdir -p "$STG/dataset" "$STG/kernel"
  # never read the live DB; sqlite's backup, not cp: the running app keeps recent writes in the -wal file
  DB="$DB" python3 -c "import os,sqlite3; s=sqlite3.connect('file:'+os.environ['DB']+'?mode=ro',uri=True); d=sqlite3.connect('$STG/app.db.copy'); s.backup(d)"
  uv run --quiet --with pyyaml --with pillow python build_dataset.py --db "$STG/app.db.copy" --storage "$STORAGE" --out "$STG/dataset/local_panels"
  rm -rf "$STG/dataset/kit" "$STG/kit"; mkdir -p "$STG/kit"   # code ships inside the notebook (set_run.py), not the dataset
  cp -r src exps config.yaml requirements-kaggle.txt "$STG/kit/"
  sub kaggle/dataset-metadata.json > "$STG/dataset/dataset-metadata.json"
  cp notebook.ipynb "$STG/kernel/notebook.ipynb"
  echo "built: $(du -sh "$STG/dataset" | cut -f1) dataset in $STG/dataset"
}

cmd_upload() {
  need
  if kaggle datasets status "$USER_/$SLUG-data" >/dev/null 2>&1; then
    kaggle datasets version -p "$STG/dataset" -m "facebubble data $(date +%F)" --dir-mode zip
  else
    kaggle datasets create -p "$STG/dataset" --dir-mode zip
  fi
  sleep 60   # status reports the OLD version as ready until the new one registers; a push right after mounted stale code once
  until kaggle datasets status "$USER_/$SLUG-data" 2>&1 | grep -qx ready; do echo "waiting for dataset..."; sleep 20; done
  echo "dataset ready"
}

# render the exact notebook that push sends: code kit embedded + run overrides. Usable without credentials.
cmd_render() {
  [ -n "${USER_:-}" ] || USER_=$(kaggle config view 2>/dev/null | sed -n 's/^- username: //p'); USER_=${USER_:-offline}
  local mode="" resume="" labels=""
  while [ $# -gt 0 ]; do case "$1" in --preflight) mode=preflight;; --smoke) mode=smoke;; --full) mode=full;; --labels) labels=1;; --resume-from) resume="$2"; shift;; esac; shift; done
  [ -n "$mode" ] || { echo "needs --preflight, --smoke or --full"; exit 1; }
  local run='{}'
  case "$mode" in preflight) run='{"preflight": True}';; smoke) run='{"smoke": True}';; full) run='{"smoke": False}';; esac
  [ -z "$labels" ] || run="${run%\}}, \"RUN\": {\"B_bakeoff\": False, \"C_train\": False, \"D_eval_export\": False}}"
  mkdir -p "$STG/kernel"
  rm -rf "$STG/kit"; mkdir -p "$STG/kit"; cp -r src exps config.yaml requirements-kaggle.txt "$STG/kit/"   # always the current code
  find "$STG/kit" -name __pycache__ -prune -exec rm -rf {} +
  cp notebook.ipynb "$STG/kernel/notebook.ipynb"
  python3 ../set_run.py "$STG/kernel/notebook.ipynb" "$run" "$STG/kit"
  sub kaggle/kernel-metadata.json > "$STG/kernel/kernel-metadata.json"
  [ -z "$resume" ] || python3 - "$resume" <<'PY'
import json, sys
p = "staging/kernel/kernel-metadata.json"; m = json.load(open(p)); m["kernel_sources"] = [sys.argv[1]]; json.dump(m, open(p, "w"), indent=2)
PY
  echo "rendered $STG/kernel ($mode)"
}

cmd_push() {
  need
  cmd_render "$@"
  kaggle kernels push -p "$STG/kernel"
}

cmd_status() { need; kaggle kernels status "$USER_/$SLUG"; }

cmd_pull() { need; local d="out/$(date +%Y%m%d-%H%M)"; mkdir -p "$d"; kaggle kernels output "$USER_/$SLUG" -p "$d"; echo "pulled to $d"; }

cmd_watch() {
  need
  while :; do
    s=$(kaggle kernels status "$USER_/$SLUG" 2>&1); echo "$(date +%T) $s"
    case "$s" in *COMPLETE*|*ERROR*|*CANCEL*) break;; esac
    sleep 300
  done
  cmd_pull
}

c="${1:-}"; shift || true
case "$c" in build|upload|render|push|status|pull|watch) "cmd_$c" "$@";; *) sed -n 2,3p "$0"; exit 1;; esac
