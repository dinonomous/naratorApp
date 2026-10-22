#!/usr/bin/env python3
"""app.db copy -> staging/local_panels/ (+ manifest.json): one JPEG per stored panel.

    python export_local.py --db <COPY of app.db> --storage "<userData>/storage" [--out staging/local_panels]

Refuses a DB under ~/.config (the live one): copy it first. Crop geometry is cropWindow() in
main/shared/media/panelImage.ts (framed=false): left=max(0,x1), top=max(0,y1),
width=min(imgW,x2)-left, height=min(imgH,y2)-top.
"""
import argparse
import json
import sqlite3
import sys
from collections import Counter
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from chapter_images import ChapterImage  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent))
from src.common import KIT, load_config, log  # noqa: E402

Image.MAX_IMAGE_PIXELS = None  # raw strips are ~120k px tall


def split_of(series: str, chapter: int, chapters_of_series: list[int], cfg: dict) -> str:
    if chapter in cfg["split"]["test_chapters"].get(series, []):
        return "test"
    rest = [c for c in sorted(chapters_of_series) if c not in cfg["split"]["test_chapters"].get(series, [])]
    return "val" if rest.index(chapter) % cfg["split"]["val_every"] == cfg["split"]["val_every"] - 1 else "train"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--storage", required=True)
    ap.add_argument("--out", default=str(KIT / "staging" / "local_panels"))
    ap.add_argument("--config", default=str(KIT / "config.yaml"))
    a = ap.parse_args()
    cfg = load_config(Path(a.config))

    db_path = Path(a.db).resolve()
    if (Path.home() / ".config") in db_path.parents:
        sys.exit("refusing to open a DB under ~/.config: copy app.db elsewhere first")
    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    rows = db.execute(
        """select p.id, ch.series_slug, ch.chapter_number, p.panel_index, ch.id,
                  p.bbox_x1, p.bbox_y1, p.bbox_x2, p.bbox_y2, p.trim_bbox
           from panels p join chapters ch on ch.id = p.chapter_id
           where p.bbox_x1 is not null and p.bbox_y1 is not null and p.bbox_x2 is not null and p.bbox_y2 is not null
           order by ch.id, p.panel_index"""
    ).fetchall()

    chapters: dict[str, set[int]] = {}
    for r in rows:
        chapters.setdefault(r[1], set()).add(r[2])
    chapters = {s: sorted(c) for s, c in chapters.items()}

    out = Path(a.out)
    (out / "real").mkdir(parents=True, exist_ok=True)
    storage, q, min_side = Path(a.storage), cfg["export_local"]["jpeg_quality"], cfg["export_local"]["min_side"]
    manifest, cur, img = [], None, None
    for pid, series, chn, pidx, cid, x1, y1, x2, y2, trim in rows:
        if cur != cid:
            if img:
                img.close()
            img, cur = ChapterImage(db, storage, cid), cid
        iw, ih = img.size
        left, top = max(0, int(x1)), max(0, int(y1))
        w, h = min(iw, int(x2)) - left, min(ih, int(y2)) - top
        if w < min_side or h < min_side:
            continue
        name = f"real/{series}__ch{chn:03d}__p{pid}.jpg"
        with img.read_region((left, top, left + w, top + h)) as crop:
            crop.save(out / name, quality=q)
        manifest.append({
            "file": name, "panel_id": pid, "series": series, "chapter": chn, "panel_index": pidx,
            "w": w, "h": h, "split": split_of(series, chn, chapters[series], cfg),
            "trim_bbox": json.loads(trim) if trim else None,
        })
    if img:
        img.close()
    db.close()
    (out / "manifest.json").write_text(json.dumps(manifest))

    # a test chapter must never leak into train/val
    for m in manifest:
        assert (m["split"] == "test") == (m["chapter"] in cfg["split"]["test_chapters"].get(m["series"], [])), m
    cnt = Counter((m["series"], m["split"]) for m in manifest)
    for (s, sp), n in sorted(cnt.items()):
        log(f"{s:28} {sp:5} {n}")
    log(f"total {len(manifest)} panels, {sum(1 for m in manifest if m['trim_bbox'])} with trim_bbox")


if __name__ == "__main__":
    main()
