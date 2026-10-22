#!/usr/bin/env bash
# Local driver for the Kaggle run.  Usage: ./kaggle_run.sh build|upload|render|push [--smoke|--full] [--resume-from <kernel>] [--set '<python dict>']|status|pull|watch
# build stages datasets/full (the Danbooru pull) and datasets/mafia: run build_dataset.py for both first.
# --set deep-overrides config.yaml for one run, e.g. Run B: --set '{"data": {"include_mafia": False}}'
# KERNEL=<name> runs under another notebook, so two runs can sit side by side:
#   KERNEL=narrator-faceid-arcface ./kaggle_run.sh push --full --set '{"train": {"loss": "arcface"}}'
# Prerequisites (you, once): docs/training/README.md "One-time setup".
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"   # uv tool install puts kaggle here
cd "$(dirname "$0")"
STG=staging
SLUG=narrator-faceid
KERNEL=${KERNEL:-$SLUG}

need() {
  command -v kaggle >/dev/null || { echo "missing: kaggle CLI (uv tool install kaggle)"; exit 1; }
  [ -f ~/.kaggle/access_token ] || [ -f ~/.kaggle/kaggle.json ] || { echo "missing: ~/.kaggle/access_token or kaggle.json"; exit 1; }
  USER_=$(kaggle config view 2>/dev/null | sed -n 's/^- username: //p')
  [ -n "$USER_" ] || { echo "kaggle CLI found no username: check the token"; exit 1; }
}

sub() { sed "s#@@USER@@#$USER_#g" "$1"; }

cmd_build() {
  need
  for d in full mafia; do [ -f "datasets/$d/manifest.jsonl" ] || { echo "missing datasets/$d/manifest.jsonl: run build_dataset.py first"; exit 1; }; done
  rm -rf "$STG/dataset"; mkdir -p "$STG/dataset/danbooru" "$STG/dataset/mafia"
  # hard links, not copies: the crops are ~9 GB
  cp -al datasets/full/faces "$STG/dataset/danbooru/faces"; cp datasets/full/manifest.jsonl "$STG/dataset/danbooru/"
  [ ! -f datasets/full/reject.txt ] || cp datasets/full/reject.txt "$STG/dataset/danbooru/"
  cp -al datasets/mafia/faces "$STG/dataset/mafia/faces"; cp datasets/mafia/manifest.jsonl "$STG/dataset/mafia/"
  sub kaggle/dataset-metadata.json > "$STG/dataset/dataset-metadata.json"
  echo "built: $(du -sh "$STG/dataset" | cut -f1) in $STG/dataset"
}

cmd_upload() {
  need
  if kaggle datasets status "$USER_/$SLUG-data" >/dev/null 2>&1; then
    kaggle datasets version -p "$STG/dataset" -m "faceid data $(date +%F)" --dir-mode zip
  else
    kaggle datasets create -p "$STG/dataset" --dir-mode zip
  fi
  sleep 60   # status reports the OLD version as ready until the new one registers
  until [ "$(kaggle datasets status "$USER_/$SLUG-data" 2>&1)" = ready ]; do echo "waiting for dataset..."; sleep 20; done
  echo "dataset ready"
}

# render the exact notebook that push sends: code kit embedded + run overrides. Usable without credentials.
cmd_render() {
  [ -n "${USER_:-}" ] || USER_=$(kaggle config view 2>/dev/null | sed -n 's/^- username: //p'); USER_=${USER_:-offline}
  local smoke="" resume="" set_="{}"
  while [ $# -gt 0 ]; do case "$1" in --smoke) smoke=True;; --full) smoke=False;; --resume-from) resume="$2"; shift;; --set) set_="$2"; shift;; esac; shift; done
  [ -n "$smoke" ] || { echo "needs --smoke or --full"; exit 1; }
  mkdir -p "$STG/kernel"
  rm -rf "$STG/kit"; mkdir -p "$STG/kit"; cp -r src config.yaml requirements-kaggle.txt "$STG/kit/"   # always the current code
  find "$STG/kit" -name __pycache__ -prune -exec rm -rf {} +
  cp notebook.ipynb "$STG/kernel/notebook.ipynb"
  python3 ../set_run.py "$STG/kernel/notebook.ipynb" "{\"smoke\": $smoke, \"cfg\": $set_}" "$STG/kit"
  sub kaggle/kernel-metadata.json | sed "s#/$SLUG\"#/$KERNEL\"#; s#\"title\": \"$SLUG\"#\"title\": \"$KERNEL\"#" > "$STG/kernel/kernel-metadata.json"
  [ -z "$resume" ] || python3 - "$resume" <<'PY'
import json, sys
p = "staging/kernel/kernel-metadata.json"; m = json.load(open(p)); m["kernel_sources"] = [sys.argv[1]]; json.dump(m, open(p, "w"), indent=2)
PY
  echo "rendered $STG/kernel (smoke=$smoke, set=$set_)"
}

cmd_push() { need; cmd_render "$@"; kaggle kernels push -p "$STG/kernel"; }

cmd_status() { need; kaggle kernels status "$USER_/$KERNEL"; }

cmd_pull() { need; local d="out/$KERNEL-$(date +%Y%m%d-%H%M)"; mkdir -p "$d"; kaggle kernels output "$USER_/$KERNEL" -p "$d"; echo "pulled to $d"; }

cmd_watch() {
  need
  while :; do
    s=$(kaggle kernels status "$USER_/$KERNEL" 2>&1); echo "$(date +%T) $s"
    case "$s" in *COMPLETE*|*ERROR*|*CANCEL*) break;; esac
    sleep 300
  done
  cmd_pull
}

c="${1:-}"; shift || true
case "$c" in build|upload|render|push|status|pull|watch) "cmd_$c" "$@";; *) sed -n 2,4p "$0"; exit 1;; esac
