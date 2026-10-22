"""Dumps Student.predict (rfdetr branch, the reference) for a few real panel crops, so
tools/evals/facebubble-parity.ts can prove the app's sharp/TS path reproduces it.

Run from the repo root with the training venv (docs/training/README.md):
  training/.venv/bin/python training/facebubble/parity_fixture.py
Panels are cut from a COPY of the dev app.db (read-only backup), with the app's own crop window.
"""
import json
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from chapter_images import ChapterImage  # noqa: E402

sys.path.insert(0, str(HERE))
from src.evaluate import Student  # noqa: E402

DESKTOP = Path(__file__).resolve().parents[2] / "apps/desktop"
MODEL = DESKTOP / "resources/models/facebubble.onnx"
OUT = DESKTOP / "tools/evals/fixtures"
USER_DATA = Path.home() / ".config/my-nextron-app (development)"
CLASSES = ["face", "bubble", "text_free"]
THRESH = {"face": 0.45, "bubble": 0.35, "text_free": 0.4}
# (series, chapter): two series at least. Panels with a face AND a bubble, taken in order with a stride.
CHAPTERS = [("morgana-and-oz", 1), ("the-mafia-nanny-legacy", 26), ("the-mafia-nanny-legacy", 31)]
PER_CHAPTER, MAX_H = 2, 1400

Image.MAX_IMAGE_PIXELS = None
tmp = Path(tempfile.mkdtemp())
src = sqlite3.connect(f"file:{USER_DATA / 'app.db'}?mode=ro", uri=True)
db = sqlite3.connect(tmp / "app.db")
src.backup(db)
src.close()

student = Student(MODEL, "rfdetr", 768, CLASSES)
(OUT / "facebubble").mkdir(parents=True, exist_ok=True)
for old in (OUT / "facebubble").glob("*.png"):  # a re-run replaces the set
    old.unlink()
panels = []
for series, ch in CHAPTERS:
    cid, = db.execute(
        "select id from chapters where series_slug=? and chapter_number=?",
        (series, ch),
    ).fetchone()
    rows = db.execute(
        "select p.id,p.bbox_x1,p.bbox_y1,p.bbox_x2,p.bbox_y2 from panels p join chapters c on c.id=p.chapter_id "
        "where c.series_slug=? and c.chapter_number=? and p.bbox_x1 is not null order by p.panel_index",
        (series, ch),
    ).fetchall()
    strip = ChapterImage(db, USER_DATA / "storage", cid)
    taken = 0
    for pid, x1, y1, x2, y2 in rows[::3]:
        left, top = max(0, x1), max(0, y1)
        right, bottom = min(strip.width, x2), min(strip.height, y2)
        if right - left < 200 or not 200 <= bottom - top <= MAX_H:
            continue
        crop = strip.read_region((left, top, right, bottom))
        raw = student.predict(crop, conf=min(THRESH.values()))
        res = {c: [[float(v) for v in b] for b in raw[c] if b[4] >= THRESH[c]] for c in CLASSES}
        if not (res["face"] and res["bubble"]):
            continue
        name = f"{series}-ch{ch}-p{pid}.png"
        crop.save(OUT / "facebubble" / name)
        panels.append({"file": name, "width": crop.width, "height": crop.height, "boxes": res})
        taken += 1
        if taken == PER_CHAPTER:
            break
    strip.close()
(OUT / "facebubble-parity.json").write_text(json.dumps({"thresholds": THRESH, "panels": panels}, indent=1))
shutil.rmtree(tmp)
print(f"{len(panels)} panels", {c: sum(len(p['boxes'][c]) for p in panels) for c in CLASSES})
