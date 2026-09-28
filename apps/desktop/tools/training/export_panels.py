#!/usr/bin/env python3
"""Dump stored panel bboxes as a YOLO detection dataset, for retraining the
panel detector (resources/models/best.onnx, a fine-tuned yolo11m).

Raw chapter images are sliced with the SAME sliding window the chunk stage runs
inference on (main/features/chunking/chunk.ts :: slidingWindowDetect, sized by
chunkerConfig.yoloWindowHeight/yoloStride). Training data has to look like what
the model actually sees, overlap included: a panel shows up cut at the edge in
one window and whole in the next, which is exactly the case the stitching logic
downstream depends on the model handling.

    python3 tools/training/export_panels.py --out tools/training/datasets/panels \\
        --series the-mafia-nanny-legacy,morgana-and-oz

Val split is by CHAPTER, not by window — neighbouring windows share 50% of their
pixels, so a per-image split would put the same panels on both sides.

Images are written as PNG, matching what the app itself decodes at inference
(sharp reads the raw PNG chapter strip directly, see main/shared/media/rawImage.ts)
rather than re-introducing JPEG compression artifacts training never has to see.
"""

import argparse
import sqlite3
import sys
from pathlib import Path

from PIL import Image

# Chapter strips are ~120k px tall; Pillow calls anything over 0.18 GPix a bomb.
Image.MAX_IMAGE_PIXELS = None

# main/core/config.ts :: chunkerConfig — keep in sync with it, that is the point.
WINDOW_H = 4000
STRIDE = 2000
# A panel sliced at a window edge is kept only if this much of it survives —
# a 10px sliver is noise to train on.
MIN_CLIPPED_H = 40

APP_DIR = Path.home() / ".config" / "my-nextron-app (development)"


def windows(img_h: int):
    """Identical layout to slidingWindowDetect()'s loop."""
    y = 0
    while y < img_h:
        y_end = min(y + WINDOW_H, img_h)
        if y_end - y < 64:
            break
        yield y, y_end
        if y_end == img_h:
            break
        y += STRIDE


def export_chapter(raw: Path, panels, stem_base: str, images_dir: Path, labels_dir: Path) -> int:
    written = 0
    with Image.open(raw) as img:
        img = img.convert("RGB")
        img_w, img_h = img.size
        for k, (y0, y1) in enumerate(windows(img_h)):
            win_h = y1 - y0
            lines = []
            for x1, py1, x2, py2 in panels:
                cx1, cx2 = max(0, min(img_w, x1)), max(0, min(img_w, x2))
                cy1, cy2 = max(y0, min(y1, py1)), max(y0, min(y1, py2))
                if cy2 - cy1 < MIN_CLIPPED_H or cx2 - cx1 < 1:
                    continue
                lines.append(
                    "0 %.6f %.6f %.6f %.6f"
                    % (
                        (cx1 + cx2) / 2 / img_w,
                        (cy1 + cy2 - 2 * y0) / 2 / win_h,
                        (cx2 - cx1) / img_w,
                        (cy2 - cy1) / win_h,
                    )
                )
            if not lines:
                continue  # blank crop with no panel teaches nothing here
            stem = f"{stem_base}_w{k:03d}"
            img.crop((0, y0, img_w, y1)).save(images_dir / f"{stem}.png")
            (labels_dir / f"{stem}.txt").write_text("\n".join(lines) + "\n")
            written += 1
    return written


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True, help="dataset root to create")
    ap.add_argument("--db", type=Path, default=APP_DIR / "app.db")
    ap.add_argument("--storage", type=Path, default=APP_DIR / "storage")
    ap.add_argument("--val-every", type=int, default=5, help="hold out every Nth chapter for val")
    ap.add_argument(
        "--series",
        type=str,
        default=None,
        help="comma-separated series_slug allowlist (default: every series with panels)",
    )
    ap.add_argument(
        "--pin-train",
        type=str,
        default=None,
        help=(
            "comma-separated slug:chapter pairs (e.g. the-mafia-nanny-legacy:2,"
            "the-mafia-nanny-legacy:3) that must always land in train, never val — "
            "for chapters a PRIOR checkpoint already trained on, where a val split "
            "would just be measuring memorization instead of generalization"
        ),
    )
    args = ap.parse_args()
    series_filter = {s.strip() for s in args.series.split(",")} if args.series else None
    pinned: set[tuple[str, int]] = set()
    if args.pin_train:
        for pair in args.pin_train.split(","):
            slug, _, num = pair.strip().rpartition(":")
            pinned.add((slug, int(num)))

    db = sqlite3.connect(f"file:{args.db}?mode=ro", uri=True)
    chapters = db.execute(
        """SELECT c.id, c.series_slug, c.chapter_number, a.rel_path
             FROM chapters c JOIN assets a ON a.id = c.raw_image_asset_id
            WHERE EXISTS (SELECT 1 FROM panels p WHERE p.chapter_id = c.id AND p.bbox_x1 IS NOT NULL)
            ORDER BY c.series_slug, c.chapter_number"""
    ).fetchall()
    if series_filter is not None:
        chapters = [c for c in chapters if c[1] in series_filter]
    if not chapters:
        print(f"no chapters with panels in {args.db} matching {series_filter or 'any series'}", file=sys.stderr)
        return 1

    dirs = {}
    for split in ("train", "val"):
        for kind in ("images", "labels"):
            d = args.out / split / kind
            d.mkdir(parents=True, exist_ok=True)
            dirs[(split, kind)] = d

    totals = {"train": 0, "val": 0}
    # Per-series index, not a global one — a global counter would starve a short
    # series (morgana-and-oz's 3 chapters) of any val split at all once a longer
    # series (the-mafia-nanny-legacy) shifts where the "every Nth" boundary falls.
    series_seen: dict[str, int] = {}
    for cid, slug, num, rel_path in chapters:
        raw = args.storage / rel_path
        if not raw.exists():
            print(f"  skip {slug} ch{num}: raw image missing ({rel_path})")
            continue
        panels = db.execute(
            """SELECT bbox_x1, bbox_y1, bbox_x2, bbox_y2 FROM panels
                WHERE chapter_id = ? AND bbox_x1 IS NOT NULL ORDER BY panel_index""",
            (cid,),
        ).fetchall()
        if (slug, num) in pinned:
            split = "train"  # doesn't consume a rotation slot — see --pin-train's help text
        else:
            i = series_seen.get(slug, 0)
            series_seen[slug] = i + 1
            split = "val" if i % args.val_every == args.val_every - 1 else "train"
        n = export_chapter(
            raw, panels, f"{slug}_ch{num:03d}", dirs[(split, "images")], dirs[(split, "labels")]
        )
        totals[split] += n
        print(f"  {slug} ch{num}: {len(panels)} panels -> {n} {split} windows")

    # No absolute `path:` key — ultralytics resolves train/val relative to
    # data.yaml's own directory when it's absent, which is what keeps this
    # dataset portable: zip the `panels/` folder as-is and it works wherever
    # it's extracted (this machine, Colab, a rented GPU box), no path editing.
    (args.out / "data.yaml").write_text("train: train/images\nval: val/images\nnc: 1\nnames: [panel]\n")
    print(f"\n{args.out}: {totals['train']} train + {totals['val']} val windows from {len(chapters)} chapters")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
