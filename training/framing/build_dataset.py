"""Hand video frames -> one JPEG per panel + COCO (one `frame` box each), for the YOLOX frame model.

    python build_dataset.py --db <app.db> --storage "<userData>/storage" --out datasets/frames_v1

A panel is an example when it has a HAND frame (`panels.trim_bbox`, set in the editor). The auto frame is never a
label: training on it would teach the rule, not the person. "Full panel" frames ([0,0,w,h]) are real choices and count.
Split by whole chapter, per series (config.yaml `split`). Each image is the panel crop, long side capped at
`max_side`; the box is scaled with it. stats.json also records, for the test panels, today's rule (auto_trim_bbox)
against the hand frame, so eval_local.py compares model and rule on the same panels.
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
Image.MAX_IMAGE_PIXELS = None


def split_of(series: str, chapter: int, cfg: dict) -> str:
    s = cfg["split"].get(series, {})
    return "test" if chapter in s.get("test", []) else "val" if chapter in s.get("val", []) else "train"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--storage", required=True)
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    cfg = yaml.safe_load((KIT / "config.yaml").read_text())
    src = Path(a.db).resolve()
    copy = a.out.parent / f"_db_copy_{a.out.name}.db"
    a.out.mkdir(parents=True, exist_ok=True)
    # sqlite's backup, never the live file: the running app keeps recent writes in the -wal file
    sqlite3.connect(f"file:{src}?mode=ro", uri=True).backup(dst := sqlite3.connect(copy))
    dst.close()
    db = sqlite3.connect(f"file:{copy}?mode=ro", uri=True)
    rows = db.execute(
        """select p.id, ch.series_slug, ch.chapter_number, ch.id, p.bbox_x1, p.bbox_y1, p.bbox_x2, p.bbox_y2,
                  p.trim_bbox, p.auto_trim_bbox
           from panels p join chapters ch on ch.id = p.chapter_id
           where p.trim_bbox is not null and p.bbox_x1 is not null order by ch.id, p.panel_index"""
    ).fetchall()
    coco = {s: {"images": [], "annotations": [], "categories": [{"id": 1, "name": "frame"}]} for s in ("train", "val", "test")}
    for s in coco:
        (a.out / s / "images").mkdir(parents=True, exist_ok=True)
    n, rule, cur, img = Counter(), [], None, None
    for pid, series, chn, cid, x1, y1, x2, y2, trim, auto in rows:
        if cur != cid:
            img, cur = ChapterImage(db, a.storage, cid), cid
        left, top = max(0, int(x1)), max(0, int(y1))
        w, h = min(img.width, int(x2)) - left, min(img.height, int(y2)) - top
        t = json.loads(trim)
        t = [max(0, t[0]), max(0, t[1]), min(w, t[2]), min(h, t[3])]
        if w < 64 or h < 64 or t[2] - t[0] < 16 or t[3] - t[1] < 16:
            n["skipped (tiny panel or frame)"] += 1
            continue
        sp = split_of(series, chn, cfg)
        k = min(1.0, cfg["max_side"] / max(w, h))
        name = f"{series}__ch{chn:03d}__p{pid}.jpg"
        with img.read_region((left, top, left + w, top + h)) as crop:
            crop = crop.convert("RGB")
            if k < 1:
                crop = crop.resize((round(w * k), round(h * k)), Image.BILINEAR)
            crop.save(a.out / sp / "images" / name, quality=cfg["jpeg_quality"])
        iid = len(coco[sp]["images"]) + 1
        bx = [v * k for v in t]
        coco[sp]["images"].append({"id": iid, "file_name": name, "width": round(w * k), "height": round(h * k), "panel_id": pid})
        coco[sp]["annotations"].append({"id": iid, "image_id": iid, "category_id": 1, "iscrowd": 0,
                                        "bbox": [bx[0], bx[1], bx[2] - bx[0], bx[3] - bx[1]], "area": (bx[2] - bx[0]) * (bx[3] - bx[1])})
        n[series, sp] += 1
        if sp == "test":
            rule.append({"file": name, "panel_id": pid, "w": w, "h": h, "hand": t, "auto": json.loads(auto) if auto else None})
    for s, c in coco.items():
        (a.out / f"coco_{s}.json").write_text(json.dumps(c))
    stats = {s: {"windows": len(c["images"])} for s, c in coco.items()}  # "windows": the key kaggle_run.sh writes into expect_images
    (a.out / "stats.json").write_text(json.dumps(stats, indent=1))
    (a.out / "test_panels.json").write_text(json.dumps(rule))
    for k_, v in sorted((k_, v) for k_, v in n.items() if isinstance(k_, tuple)):
        print(f"  {k_[0]:34} {k_[1]:5} {v:5}")
    print({k_: v for k_, v in n.items() if not isinstance(k_, tuple)}, stats)


if __name__ == "__main__":
    main()
