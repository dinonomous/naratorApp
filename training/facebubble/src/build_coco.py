"""labels/*.json + images -> COCO for YOLOX and RF-DETR, stats, QA sheets."""
import json
import os
import random
import shutil
from pathlib import Path

from PIL import Image, ImageDraw

from .common import log
from .teachers import CLASSES

Image.MAX_IMAGE_PIXELS = None
COL = {"face": "red", "bubble": "lime", "text_free": "blue"}


def expand_face(b, w, h, e):
    bw, bh = b[2] - b[0], b[3] - b[1]
    return (max(0, b[0] - e["side"] * bw), max(0, b[1] - e["top"] * bh), min(w, b[2] + e["side"] * bw), min(h, b[3] + e["bottom"] * bh))


def split_of(l: dict, cfg: dict) -> str:
    if l["source"] == "real":
        return l["split"]
    return "val" if int(Path(l["file"]).stem, 16) % round(1 / cfg["split"]["safebooru_val_frac"]) == 0 else "train"


def build(cfg: dict, items: list[dict], labels_dir: Path, out: Path, ratio_long: int = 1600) -> dict:
    """items: [{path, source}] (same as label_all). Returns stats."""
    rng = random.Random(7)
    for d in ("images", "coco", "rfd", "qa"):
        shutil.rmtree(out / d, ignore_errors=True)
    (out / "images").mkdir(parents=True)
    ann = {s: {"images": [], "annotations": [], "categories": [{"id": i + 1, "name": c} for i, c in enumerate(CLASSES)]} for s in ("train", "val", "test")}
    ids = {"img": 1, "ann": 1}
    stats = {s: {"images": 0, **{c: 0 for c in CLASSES}} for s in ann}
    sizes = {c: [] for c in CLASSES}
    by_src = {"real": [], "safebooru": []}
    path_of = {Path(it["path"]).stem: it["path"] for it in items}

    for lp in sorted(labels_dir.glob("*.json")):
        if lp.name == "teacher_report.json":
            continue
        l = json.loads(lp.read_text())
        sp = split_of(l, cfg)
        if l["dropped"] and sp != "test":
            continue
        src = path_of.get(lp.stem)
        if not src:
            continue
        im = Image.open(src).convert("RGB")
        k = min(1.0, ratio_long / max(im.size))
        if k < 1:
            im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
        fn = Path(l["file"]).with_suffix(".jpg").name
        im.save(out / "images" / fn, quality=95)
        copies = cfg["split"]["real_oversample"] if (sp == "train" and l["source"] == "real") else 1
        for c in range(copies):
            iid = ids["img"]; ids["img"] += 1
            a = ann[sp]
            a["images"].append({"id": iid, "file_name": fn, "width": im.width, "height": im.height, "ambiguous": [[*(v * k for v in b[:4]), b[5]] for b in l.get("ambiguous", [])] if sp == "test" else []})
            for ci, cname in enumerate(CLASSES):
                for x1, y1, x2, y2, s in l[cname]:
                    x1, y1, x2, y2 = x1 * k, y1 * k, x2 * k, y2 * k
                    if cname == "face":
                        x1, y1, x2, y2 = expand_face((x1, y1, x2, y2), im.width, im.height, cfg["teachers"]["face_expand"])
                    w, h = x2 - x1, y2 - y1
                    if w < 2 or h < 2:
                        continue
                    a["annotations"].append({"id": ids["ann"], "image_id": iid, "category_id": ci + 1, "bbox": [x1, y1, w, h], "area": w * h, "iscrowd": 0})
                    ids["ann"] += 1
                    stats[sp][cname] += 1
                    if c == 0:
                        sizes[cname].append(max(w, h))
            stats[sp]["images"] += 1
        by_src[l["source"]].append((fn, l, k))

    # YOLOX layout + RF-DETR layout, images symlinked once
    (out / "coco" / "annotations").mkdir(parents=True)
    for s, name in (("train", "train2017"), ("val", "val2017"), ("test", "test2017")):
        d = out / "coco" / name; d.mkdir()
        rd = out / "rfd" / {"train": "train", "val": "valid", "test": "test"}[s]; rd.mkdir(parents=True)
        for im in ann[s]["images"]:
            for base in (d, rd):
                if not (base / im["file_name"]).exists():
                    os.symlink((out / "images" / im["file_name"]).resolve(), base / im["file_name"])
        (out / "coco" / "annotations" / f"instances_{name}.json").write_text(json.dumps(ann[s]))
        (rd / "_annotations.coco.json").write_text(json.dumps(ann[s]))
    # 40% stratified subset for the bake-off (real vs safebooru)
    tr = [im for im in ann["train"]["images"]]
    real = [i["id"] for i in tr if "__ch" in i["file_name"]]
    sb = [i["id"] for i in tr if "__ch" not in i["file_name"]]
    sub = rng.sample(real, int(.4 * len(real))) + rng.sample(sb, int(.4 * len(sb)))
    (out / "coco" / "train_subset40.json").write_text(json.dumps(sorted(sub)))

    def pct(v, q): return sorted(v)[int(q * (len(v) - 1))] if v else 0
    st = {"splits": stats, "size_px_p10_p50_p90": {c: [pct(v, .1), pct(v, .5), pct(v, .9)] for c, v in sizes.items()},
          "faces_under_32px": sum(1 for v in sizes["face"] if v < 32) / max(1, len(sizes["face"]))}
    (out / "coco" / "stats.json").write_text(json.dumps(st, indent=1))
    log(json.dumps(st))

    # QA sheets: 40 random per source, 20 tiles each
    (out / "qa").mkdir()
    for src, rows in by_src.items():
        rng.shuffle(rows)
        for si in range(0, min(40, len(rows)), 20):
            sheet = Image.new("RGB", (370 * 5, 385 * 4), "white")
            for j, (fn, l, k) in enumerate(rows[si:si + 20]):
                im = Image.open(out / "images" / fn).convert("RGB"); dr = ImageDraw.Draw(im); lw = max(3, im.width // 150)
                for c in CLASSES:
                    for b in l[c]:
                        bb = expand_face([v * k for v in b[:4]], im.width, im.height, cfg["teachers"]["face_expand"]) if c == "face" else [v * k for v in b[:4]]
                        dr.rectangle(bb, outline=COL[c], width=lw)
                im.thumbnail((360, 360)); t = Image.new("RGB", (370, 385), "white"); t.paste(im, (5, 20))
                ImageDraw.Draw(t).text((5, 4), fn[:48], fill="black")
                sheet.paste(t, ((j % 5) * 370, (j // 5) * 385))
            sheet.save(out / "qa" / f"sheet_{src}_{si // 20}.jpg", quality=80)
    return st
