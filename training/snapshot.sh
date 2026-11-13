#!/usr/bin/env bash
# Keep everything a future model can be trained from: the dev app's labels (a consistent copy of app.db) and the
# original chapter images (storage/media, HARDLINKED: no extra disk, and they survive the app deleting its files).
# Rendered datasets (datasets/*) are one model's input size; any of them can be rebuilt from a snapshot with the kit code
# at the commit in MANIFEST.txt (DB=<snapshot>/app.db STORAGE=<snapshot>/storage ./kaggle_run.sh dataset).
#
#   training/snapshot.sh            -> ~/narrator-datasets/<date>/
#   SNAPSHOTS=/path training/snapshot.sh
#
# Hardlinks share the disk: copy the folder to an external drive for a real backup (cp -a keeps nothing linked there).
set -euo pipefail
APP="${APP:-$HOME/.config/my-nextron-app (development)}"
OUT="${SNAPSHOTS:-$HOME/narrator-datasets}/$(date +%F)"
REPO="$(cd "$(dirname "$0")/.." && pwd)"

[ -e "$OUT" ] && { echo "$OUT exists; delete it or set SNAPSHOTS" >&2; exit 1; }
mkdir -p "$OUT/storage" "$OUT/configs"

# sqlite's backup API: a consistent copy even with the app open (a plain cp can miss the WAL).
python3 - "$APP/app.db" "$OUT/app.db" <<'PY'
import sqlite3, sys
src = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
dst = sqlite3.connect(sys.argv[2]); src.backup(dst); dst.close()
PY
cp -al "$APP/storage/media" "$OUT/storage/media"
for k in "$REPO"/training/*/config.yaml; do cp "$k" "$OUT/configs/$(basename "$(dirname "$k")").yaml"; done

python3 - "$OUT/app.db" > "$OUT/MANIFEST.txt" <<PY
import sqlite3, sys
c = sqlite3.connect(sys.argv[1])
print("snapshot  $(date -Is)")
print("commit    $(git -C "$REPO" rev-parse HEAD)$(git -C "$REPO" diff --quiet || echo ' (dirty tree)')")
q = lambda s: c.execute(s).fetchone()[0]
for name, sql in [
    ("panels", "select count(*) from panels"),
    ("hand frames (trim_bbox)", "select count(*) from panels where trim_bbox is not null"),
    ("speaker labels", "select count(*) from speaker_labels"),
    ("text-checked panels", "select count(*) from text_reviews"),
    ("text boxes", "select count(*) from text_labels"),
    ("named faces", "select count(*) from panel_faces where name is not null"),
]:
    print(f"{name:24}{q(sql)}")
PY
cat "$OUT/MANIFEST.txt"
echo "-> $OUT"
