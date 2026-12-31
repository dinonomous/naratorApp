"""Merge every panel dataset mounted under /kaggle/input into one COCO root.

v5 keeps the old full dataset (`narrator-panels-data`) and uploads only new windows and the chapters that moved
splits as `narrator-panels-v5-delta`. Kaggle mounts both read-only; this writes a tiny merged annotation pair and a
symlink tree in /kaggle/working, so training sees one ordinary YOLOX dataset without copying any image bytes.

`merge.drop` in config.yaml removes old split files the delta replaces (`the_mafia_nanny_legacy_ch036` from val,
`..._ch040` from test — both are in the delta as train now). Refuses duplicate file names in the same split, so a
stale delta mount cannot silently shadow an image.
"""
from __future__ import annotations

import glob
import json
import os
import shutil
from pathlib import Path

SPLITS = ("train", "val", "test")


def dataset_roots(kaggle: Path) -> list[Path]:
    return sorted({Path(p).resolve().parent.parent for p in glob.glob(str(kaggle / "input" / "**" / "annotations" / "instances_train2017.json"), recursive=True)})


def merge_datasets(roots: list[Path], dest: Path, drop: dict[str, list[str]] | None = None) -> dict[str, int]:
    drop = drop or {}
    if dest.exists():
        shutil.rmtree(dest)
    for split in SPLITS:
        (dest / f"{split}2017").mkdir(parents=True)
    (dest / "annotations").mkdir(parents=True)

    counts: dict[str, int] = {}
    for split in SPLITS:
        prefixes = tuple(drop.get(split, []))
        images: list[dict] = []
        annotations: list[dict] = []
        next_image = 1
        next_ann = 1
        for root in roots:
            coco_file = root / "annotations" / f"instances_{split}2017.json"
            if not coco_file.exists():
                raise FileNotFoundError(f"missing {coco_file}")
            coco = json.loads(coco_file.read_text())
            if coco.get("categories") and [(c["id"], c["name"]) for c in coco["categories"]] != [(1, "panel")]:
                raise ValueError(f"{coco_file}: unexpected categories {coco['categories']}")
            for png in sorted((root / f"{split}2017").glob("*.png")):
                if png.name.startswith(prefixes):
                    continue
                dst = dest / f"{split}2017" / png.name
                if dst.exists() or dst.is_symlink():
                    raise RuntimeError(f"duplicate image in {split}: {png.name} ({root})")
                os.symlink(png.resolve(), dst)
            id_map: dict[int, int] = {}
            for img in coco.get("images", []):
                if img["file_name"].startswith(prefixes):
                    continue
                id_map[img["id"]] = next_image
                images.append({**img, "id": next_image})
                next_image += 1
            for ann in coco.get("annotations", []):
                if ann["image_id"] not in id_map:
                    continue
                annotations.append({**ann, "id": next_ann, "image_id": id_map[ann["image_id"]], "category_id": 1})
                next_ann += 1
        (dest / "annotations" / f"instances_{split}2017.json").write_text(
            json.dumps(
                {
                    "info": {"description": f"Panel detector training dataset v5 merged ({split})"},
                    "categories": [{"id": 1, "name": "panel", "supercategory": "panel"}],
                    "images": images,
                    "annotations": annotations,
                }
            )
        )
        counts[split] = sum(1 for _ in (dest / f"{split}2017").glob("*.png"))
        print(f"[merge] {split}: {counts[split]} images, {len(images)} annotated, {len(annotations)} boxes from {len(roots)} dataset root(s)")
    return counts
