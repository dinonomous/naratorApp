"""The app's hand-made speaker labels -> one JPEG per labelled panel + manifest.json, in the SAME manifest format as
build_dataset.py (Manga109), so src/pipeline.py reads both. Runs locally on a COPY of app.db.

    python build_manhwa.py --db <COPY of app.db> --storage "<userData>/storage" --out staging/dataset_manhwa/frames

How a label becomes an example (docs/training/speaker-assignment.md "Labelling manhwa in the app"):
- a bubble linked to a DETECTED face  -> that face is the answer;
- off-panel, narration, or a face the person had to DRAW (the detector has no object there) -> speakers [-1]:
  among the faces the detector offers, the right answer is "none of them";
- a bubble the person drew is skipped: the detector has no object to attach the label to.
Split is by whole chapter: per series the last labelled chapter is test, the one before it val when the series has
three or more.
"""
import argparse
import json
import sqlite3
import sys
from collections import Counter
from pathlib import Path

import yaml
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from chapter_images import ChapterImage  # noqa: E402

KIT = Path(__file__).resolve().parent
Image.MAX_IMAGE_PIXELS = None  # raw strips are ~120k px tall


def iou(a, b) -> float:
    i = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i
    return i / u if u > 0 else 0.0


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--storage", required=True)
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    cfg = yaml.safe_load((KIT / "config.yaml").read_text())
    db_path = Path(a.db).resolve()
    if (Path.home() / ".config") in db_path.parents:
        sys.exit("refusing to open a DB under ~/.config: copy app.db elsewhere first")
    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)

    labels: dict = {}
    for pid, *row in db.execute("select panel_id, bx1,by1,bx2,by2, speaker, thought, fx1,fy1,fx2,fy2 from speaker_labels order by id"):
        labels.setdefault(pid, []).append(row)
    detected = {"face": {}, "bubble": {}}
    for pid, *b in db.execute("select panel_id,x1,y1,x2,y2 from panel_faces"):
        detected["face"].setdefault(pid, []).append(b)
    for pid, *b in db.execute("select panel_id,x1,y1,x2,y2 from panel_bubbles where kind='bubble'"):
        detected["bubble"].setdefault(pid, []).append(b)
    panels = db.execute(
        f"""select p.id, ch.series_slug, ch.chapter_number, ch.id, p.bbox_x1, p.bbox_y1, p.bbox_x2, p.bbox_y2
            from panels p join chapters ch on ch.id = p.chapter_id
            where p.id in ({','.join(map(str, labels)) or 'null'}) and p.bbox_x1 is not null order by ch.id, p.panel_index"""
    ).fetchall()

    chapters: dict = {}
    for _, series, chn, *_ in panels:
        chapters.setdefault(series, set()).add(chn)
    split = {}
    for series, chs in chapters.items():
        chs = sorted(chs)
        for c in chs:
            split[series, c] = "test" if c == chs[-1] and len(chs) > 1 else "val" if len(chs) >= 3 and c == chs[-2] else "train"

    (a.out / "real").mkdir(parents=True, exist_ok=True)
    manifest, n, cur, img = [], Counter(), None, None
    for pid, series, chn, cid, x1, y1, x2, y2 in panels:
        if cur != cid:
            if img and img.legacy:
                img.legacy.close()
            img, cur = ChapterImage(db, a.storage, cid), cid
        left, top = max(0, int(x1)), max(0, int(y1))
        w, h = min(img.width, int(x2)) - left, min(img.height, int(y2)) - top
        faces, texts = [], []
        for bx1, by1, bx2, by2, speaker, thought, fx1, fy1, fx2, fy2 in labels[pid]:
            bubble = [bx1, by1, bx2, by2]
            if not any(iou(bubble, d) >= 0.5 for d in detected["bubble"].get(pid, [])):
                n["bubbles drawn by hand (skipped)"] += 1
                continue
            who = -1
            if speaker == "face":
                face = [fx1, fy1, fx2, fy2]
                if any(iou(face, d) >= 0.5 for d in detected["face"].get(pid, [])):
                    if face not in faces:
                        faces.append(face)
                    who = faces.index(face)
                else:
                    n["speaker's face drawn by hand (-> nobody among the detected faces)"] += 1
            n[f"{'linked to a face' if who >= 0 else speaker if speaker != 'face' else 'drawn face'}"] += 1
            texts.append({"box": bubble, "speakers": [who], "thought": bool(thought), "label": speaker})
        if not texts or w < 64 or h < 64:
            continue
        name = f"real/{series}__ch{chn:03d}__p{pid}.jpg"
        with img.read_region((left, top, left + w, top + h)) as crop:
            crop.convert("RGB").save(a.out / name, quality=cfg["manga109"]["jpeg_quality"])
        manifest.append({"file": name, "book": series, "chapter": chn, "panel_id": pid, "split": split[series, chn], "w": w, "h": h, "faces": faces, "texts": texts})
    (a.out / "manifest.json").write_text(json.dumps(manifest))

    per = Counter((m["book"], m["split"]) for m in manifest)
    bub = Counter()
    for m in manifest:
        bub[m["book"], m["split"]] += len(m["texts"])
    for (s, sp), k in sorted(per.items()):
        chs = sorted({m["chapter"] for m in manifest if m["book"] == s and m["split"] == sp})
        print(f"{s:34} {sp:5} {k:4} panels {bub[s, sp]:4} bubbles  chapters {chs}")
    print(f"total {len(manifest)} panels, {sum(bub.values())} bubbles: {dict(n)}")
    print("split totals:", {sp: sum(k for (_, s2), k in per.items() if s2 == sp) for sp in ("train", "val", "test")})


if __name__ == "__main__":
    main()
