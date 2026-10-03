#!/usr/bin/env python3
"""Panel detector training dataset export  (plan 11, §B).

Reads a READ-ONLY COPY of app.db (never the live DB) and the storage root.
Writes PNG windows + YOLO labels + COCO JSON + QA sheets under --out/.

Rules enforced (all from docs/plans/desktop/11-panel-detector.md §B):

  1. LABEL MODE (config `label_mode`).
     `clipped` (v2, 2026-10-03, the user's choice: the OLD model's behaviour, which the app's
     pickPanels combine was built around): every panel is labelled in every window it overlaps, as
     its visible piece (panel ∩ window), kept when at least `min_clipped_h` px survive. The model
     learns to draw a cut panel up to the window edge; the combine joins/picks across windows.
     `whole` (v1): a panel is labelled only where it is 100 % inside the window.

  2. EXTRA CENTRED WINDOW FOR TALL PANELS (`whole` mode only).
     Every panel >= tall_panel_px gets one additional window placed so the
     panel is centred. This guarantees even a 3,700 px panel is labelled
     somewhere despite the fixed stride.

  3. NEGATIVE WINDOWS KEPT.
     ~10 % of windows that contain no whole panel are saved to teach the
     model that not every crop has a panel.

  4. PER-SERIES CAP.
     No series may exceed max_series_fraction of the final training split.
     Windows are randomly dropped (with a fixed seed) until the cap holds.

  5. TEST CHAPTERS NEVER IN TRAIN/VAL.
     Split is by chapter, not by window. Train, val and test chapters are
     listed explicitly in config.yaml.

  6. OUTPUT.
     - PNG windows (lossless, matching inference)
     - YOLO .txt labels  (one file per window, class 0 = panel)
     - data.yaml for YOLOX/Ultralytics training
     - coco_train.json / coco_val.json / coco_test.json
     - stats.json  (counts, size distributions — self-check data)
     - qa/<split>/<stem>.jpg  — window with coloured bboxes drawn on it

Performance: each chapter's raw image is opened ONCE and all its windows
are written in that single open. The two-pass approach (plan → write)
works on in-memory plan objects, not on the image pixels.

Usage (normally through ./kaggle_run.sh dataset, which also updates expect_images):
    cd training/panels
    uv run --with pyyaml --with pillow python build_dataset.py --out datasets/panels_v3
"""

from __future__ import annotations

import argparse
import json
import random
import shutil
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path
from typing import NamedTuple

import yaml
from PIL import Image, ImageDraw

Image.MAX_IMAGE_PIXELS = None   # strip images can exceed Pillow's default bomb limit

SCRIPT_DIR = Path(__file__).parent
APP_DIR = Path.home() / ".config" / "my-nextron-app (development)"

QA_JPEG_QUALITY = 82
QA_BOX_COLOR   = (0, 200, 80)
QA_CUT_COLOR   = (255, 150, 0)
QA_NEG_TINT    = (40, 40, 40)
QA_TEXT_COLOR  = (255, 255, 255)


# ─────────────────────────── geometry helpers ────────────────────────────────

def sliding_windows(img_h: int, window_h: int, stride: int) -> list[tuple[int, int]]:
    """Identical layout to chunk.ts slidingWindowDetect()."""
    wins: list[tuple[int, int]] = []
    y = 0
    while y < img_h:
        y_end = min(y + window_h, img_h)
        if y_end - y < 64:
            break
        wins.append((y, y_end))
        if y_end == img_h:
            break
        y += stride
    return wins


def is_whole(panel: "PanelBox", win_y0: int, win_y1: int) -> bool:
    return panel.y1 >= win_y0 and panel.y2 <= win_y1


def clip_to_window(p: "PanelBox", img_w: int, win_y0: int, win_y1: int) -> "PanelBox":
    """The panel's visible piece in this window (export_panels.py's old labelling)."""
    return PanelBox(max(0, p.x1), max(win_y0, p.y1), min(img_w, p.x2), min(win_y1, p.y2), p.panel_index)


def yolo_box(p: "PanelBox", img_w: int, win_y0: int, win_y1: int) -> str:
    win_h = win_y1 - win_y0
    cx = (p.x1 + p.x2) / 2 / img_w
    cy = (p.y1 + p.y2 - 2 * win_y0) / 2 / win_h
    w  = (p.x2 - p.x1) / img_w
    h  = (p.y2 - p.y1) / win_h
    return f"0 {cx:.6f} {cy:.6f} {w:.6f} {h:.6f}"


# ─────────────────────────── data model ──────────────────────────────────────

class PanelBox(NamedTuple):
    x1: int
    y1: int
    x2: int
    y2: int
    panel_index: int


class ChapterMeta(NamedTuple):
    slug: str
    chapter_number: float
    rel_path: str
    panels: list[PanelBox]
    split: str   # "train" | "val" | "test"


class WindowPlan(NamedTuple):
    """Describes one window to write — no pixel data, just coordinates + metadata."""
    chapter: ChapterMeta
    win_y0: int
    win_y1: int
    whole_panels: list[PanelBox]   # the window's labels: whole panels, or clipped pieces in `clipped` mode
    is_negative: bool
    stem: str


# ─────────────────────────── DB loading ──────────────────────────────────────

def load_chapters(db_path: Path, storage: Path, cfg: dict) -> list[ChapterMeta]:
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    golden: dict[str, dict] = cfg["golden"]
    chapters: list[ChapterMeta] = []

    for slug, ch_cfg in golden.items():
        train_chs = set(ch_cfg.get("train", []))
        val_chs   = set(ch_cfg.get("val",   []))
        test_chs  = set(ch_cfg.get("test",  []))
        all_wanted = train_chs | val_chs | test_chs

        rows = con.execute(
            """SELECT c.chapter_number, a.rel_path, c.id
               FROM chapters c
               JOIN assets a ON a.id = c.raw_image_asset_id
               WHERE c.series_slug = ?
               ORDER BY c.chapter_number""",
            (slug,),
        ).fetchall()

        for ch_num, rel_path, cid in rows:
            ch_key = round(ch_num)
            if ch_key not in all_wanted:
                continue

            raw_path = storage / rel_path
            if not raw_path.exists():
                print(f"  WARN  {slug} ch{ch_num}: raw image missing — skip", file=sys.stderr)
                continue

            panel_rows = con.execute(
                """SELECT bbox_x1, bbox_y1, bbox_x2, bbox_y2, panel_index
                   FROM panels
                   WHERE chapter_id = ? AND bbox_x1 IS NOT NULL
                   ORDER BY panel_index""",
                (cid,),
            ).fetchall()

            if not panel_rows:
                print(f"  WARN  {slug} ch{ch_num}: no panels — skip", file=sys.stderr)
                continue

            panels = [PanelBox(*r) for r in panel_rows]

            if ch_key in test_chs:
                split = "test"
            elif ch_key in val_chs and ch_key not in train_chs:
                split = "val"
            else:
                split = "train"

            chapters.append(ChapterMeta(slug, ch_num, rel_path, panels, split))
            print(f"  loaded  {slug} ch{ch_num}: {len(panels)} panels  [{split}]")

    con.close()
    return chapters


# ─────────────────────────── window planning ─────────────────────────────────

def plan_chapter_windows(
    ch: ChapterMeta,
    storage: Path,
    window_h: int,
    stride: int,
    tall_panel_px: int,
    neg_fraction: float,
    rng: random.Random,
    label_mode: str = "whole",
    min_clipped_h: int = 40,
) -> tuple[list[WindowPlan], int, int]:
    """
    Compute all WindowPlan objects for one chapter WITHOUT opening the image pixels.
    We only need img dimensions, which we get from Image.open() metadata (fast).
    Returns (plans, n_positive, n_negative).
    """
    raw_path = storage / ch.rel_path
    with Image.open(raw_path) as img:
        img_w, img_h = img.size

    slug_tag = ch.slug.replace("-", "_")
    ch_tag   = f"ch{int(ch.chapter_number):03d}"

    std_wins  = sliding_windows(img_h, window_h, stride)
    std_set   = set(std_wins)

    # Extra centred windows for tall panels (whole mode: a clipped label already covers them)
    extra_wins: list[tuple[int, int]] = []
    for p in (ch.panels if label_mode == "whole" else []):
        h = p.y2 - p.y1
        if h < tall_panel_px:
            continue
        centre = (p.y1 + p.y2) // 2
        y0 = max(0, centre - window_h // 2)
        y1 = min(img_h, y0 + window_h)
        y0 = max(0, y1 - window_h)
        w  = (y0, y1)
        if w not in std_set:
            extra_wins.append(w)

    all_wins = std_wins + extra_wins

    pos_plans: list[WindowPlan] = []
    neg_candidates: list[WindowPlan] = []

    for idx, (y0, y1) in enumerate(all_wins):
        is_extra = (y0, y1) not in std_set
        extra_tag = "_X" if is_extra else ""
        stem = f"{slug_tag}_{ch_tag}_w{idx:04d}{extra_tag}"
        if label_mode == "clipped":
            whole = [clip_to_window(p, img_w, y0, y1) for p in ch.panels
                     if min(p.y2, y1) - max(p.y1, y0) >= min_clipped_h]
        else:
            whole = [p for p in ch.panels if is_whole(p, y0, y1)]
        if whole:
            pos_plans.append(WindowPlan(ch, y0, y1, whole, False, stem))
        else:
            neg_candidates.append(WindowPlan(ch, y0, y1, [], True, stem))

    target_neg  = max(0, round(neg_fraction * (len(pos_plans) + len(neg_candidates))))
    neg_sampled = rng.sample(neg_candidates, min(target_neg, len(neg_candidates)))

    return pos_plans + neg_sampled, len(pos_plans), len(neg_sampled)


# ─────────────────────────── series-cap enforcement ──────────────────────────

def enforce_series_cap(
    plans_by_series: dict[str, list[WindowPlan]],
    max_fraction: float,
    rng: random.Random,
) -> list[WindowPlan]:
    total = sum(len(v) for v in plans_by_series.values())
    if total == 0:
        return []
    result: list[WindowPlan] = []
    for slug, plans in plans_by_series.items():
        cap = int(total * max_fraction)
        if len(plans) > cap:
            kept = rng.sample(plans, cap)
            print(f"  cap   {slug}: {len(plans)} → {cap} windows (dropped {len(plans)-cap})")
        else:
            kept = plans
        result.extend(kept)
    rng.shuffle(result)
    return result


# ─────────────────────────── pixel writing ───────────────────────────────────

def write_windows_for_chapter(
    ch: ChapterMeta,
    plans: list[WindowPlan],
    storage: Path,
    dirs: dict[tuple[str, str], Path],
    qa_root: Path | None,
    coco: "CocoBuilder",
) -> None:
    """
    Open the chapter image ONCE and write all its windows.
    This is the key performance fix: one disk read per chapter, not one per window.
    """
    if not plans:
        return
    raw_path = storage / ch.rel_path
    with Image.open(raw_path) as img:
        img = img.convert("RGB")
        img_w, img_h = img.size

        for wp in plans:
            crop = img.crop((0, wp.win_y0, img_w, wp.win_y1))
            stem_png  = dirs[(ch.split, "images")] / f"{wp.stem}.png"
            stem_lbl  = dirs[(ch.split, "labels")] / f"{wp.stem}.txt"

            # PNG window (lossless)
            crop.save(stem_png, optimize=False)

            # YOLO label
            lines = [yolo_box(p, img_w, wp.win_y0, wp.win_y1) for p in wp.whole_panels]
            stem_lbl.write_text("\n".join(lines) + ("\n" if lines else ""))

            # COCO entry (only positive windows)
            if wp.whole_panels:
                coco.add_window(wp.stem, img_w, wp.win_y1 - wp.win_y0,
                                wp.whole_panels, wp.win_y0)

            # QA sheet
            if qa_root is not None:
                qa_dir = qa_root / ch.split
                qa_crop = crop.copy()
                draw = ImageDraw.Draw(qa_crop)
                for p in wp.whole_panels:
                    cut = (p.y1 <= wp.win_y0 and wp.win_y0 > 0) or (p.y2 >= wp.win_y1 and wp.win_y1 < img_h)
                    x1 = max(0, p.x1)
                    y1 = max(0, p.y1 - wp.win_y0)
                    x2 = min(img_w - 1, p.x2)
                    y2 = min(wp.win_y1 - wp.win_y0 - 1, p.y2 - wp.win_y0)
                    # green = whole panel, orange = a piece cut by this window's edge
                    draw.rectangle([x1, y1, x2, y2], outline=QA_CUT_COLOR if cut else QA_BOX_COLOR, width=3)
                    draw.text((x1 + 4, y1 + 2), f"p{p.panel_index}", fill=QA_TEXT_COLOR)
                if wp.is_negative:
                    overlay = Image.new("RGB", qa_crop.size, QA_NEG_TINT)
                    qa_crop = Image.blend(qa_crop, overlay, alpha=0.15)
                    draw = ImageDraw.Draw(qa_crop)
                    draw.text((4, 4), "NEG", fill=(255, 80, 80))
                draw.text((4, wp.win_y1 - wp.win_y0 - 18), wp.stem, fill=(200, 200, 200))
                qa_crop.save(qa_dir / f"{wp.stem}.jpg", quality=QA_JPEG_QUALITY)


# ─────────────────────────── COCO builder ────────────────────────────────────

class CocoBuilder:
    def __init__(self) -> None:
        self.images: list[dict] = []
        self.annotations: list[dict] = []
        self._img_id = 0
        self._ann_id = 0

    def add_window(self, stem: str, img_w: int, win_h: int,
                   panels: list[PanelBox], win_y0: int) -> None:
        self._img_id += 1
        self.images.append({"id": self._img_id, "file_name": f"{stem}.png",
                             "width": img_w, "height": win_h})
        for p in panels:
            self._ann_id += 1
            bw = p.x2 - p.x1
            bh = p.y2 - p.y1
            self.annotations.append({
                "id": self._ann_id, "image_id": self._img_id, "category_id": 1,
                "bbox": [p.x1, p.y1 - win_y0, bw, bh],
                "area": bw * bh, "iscrowd": 0,
            })

    def to_dict(self) -> dict:
        return {
            "info": {"description": "Panel detector training dataset (plan 11)"},
            "categories": [{"id": 1, "name": "panel", "supercategory": "panel"}],
            "images": self.images, "annotations": self.annotations,
        }


# ─────────────────────────── self-check ──────────────────────────────────────

def self_check(chapters: list[ChapterMeta]) -> bool:
    ok = True
    by_series: dict[str, dict[str, list]] = defaultdict(lambda: defaultdict(list))
    for ch in chapters:
        by_series[ch.slug][ch.split].append(ch.chapter_number)
    for slug, splits in by_series.items():
        test_set  = set(splits.get("test",  []))
        train_set = set(splits.get("train", []))
        val_set   = set(splits.get("val",   []))
        overlap = test_set & (train_set | val_set)
        if overlap:
            print(f"  FAIL  {slug}: test chapters in train/val: {overlap}", file=sys.stderr)
            ok = False
        if not train_set:
            print(f"  FAIL  {slug}: no train chapters", file=sys.stderr)
            ok = False
    return ok


# ─────────────────────────── stats ───────────────────────────────────────────

class Stats:
    def __init__(self) -> None:
        self.d: dict[str, dict] = defaultdict(lambda: {
            "chapters": [], "windows": 0, "neg_windows": 0,
            "panel_count": 0, "panel_heights": [], "panel_widths": [],
        })

    def record(self, split: str, slug: str, ch: float,
               panels: list[PanelBox], n_win: int, n_neg: int) -> None:
        s = self.d[split]
        s["chapters"].append(f"{slug}:ch{ch}")
        s["windows"] += n_win
        s["neg_windows"] += n_neg
        s["panel_count"] += len(panels)
        for p in panels:
            s["panel_heights"].append(p.y2 - p.y1)
            s["panel_widths"].append(p.x2 - p.x1)

    def to_dict(self) -> dict:
        out = {}
        for split, s in self.d.items():
            def pct(lst, p):
                if not lst: return 0
                return sorted(lst)[int(len(lst) * p / 100)]
            hs, ws = s["panel_heights"], s["panel_widths"]
            out[split] = {
                "chapters": s["chapters"], "windows": s["windows"],
                "neg_windows": s["neg_windows"], "panel_count": s["panel_count"],
                "panel_h_p10_p50_p90": [pct(hs,10), pct(hs,50), pct(hs,90)],
                "panel_w_p10_p50_p90": [pct(ws,10), pct(ws,50), pct(ws,90)],
            }
        return out


# ─────────────────────────── main ────────────────────────────────────────────

def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out",     type=Path, required=True)
    ap.add_argument("--db",      type=Path, default=None)
    ap.add_argument("--storage", type=Path, default=None)
    ap.add_argument("--config",  type=Path, default=SCRIPT_DIR / "config.yaml")
    ap.add_argument("--overwrite", action="store_true")
    ap.add_argument("--seed",    type=int,  default=42)
    ap.add_argument("--no-qa",   action="store_true",
                    help="Skip QA JPEG sheets (much faster, less disk)")
    args = ap.parse_args()

    db_src  = args.db      or (APP_DIR / "app.db")
    storage = args.storage or (APP_DIR / "storage")

    if not db_src.exists():
        print(f"app.db not found at {db_src}", file=sys.stderr); return 1
    if not storage.is_dir():
        print(f"storage not found at {storage}", file=sys.stderr); return 1

    with open(args.config) as f:
        cfg = yaml.safe_load(f)

    window_h      = int(cfg["window_h"])
    stride        = int(cfg["stride"])
    tall_panel_px = int(cfg["tall_panel_px"])
    neg_fraction  = float(cfg["neg_fraction"])
    label_mode    = cfg.get("label_mode", "whole")
    min_clipped_h = int(cfg.get("min_clipped_h", 40))
    max_fraction  = float(cfg["max_series_fraction"])
    rng           = random.Random(args.seed)

    # ── DB copy ──────────────────────────────────────────────────────────────
    db_copy = args.out.parent / f"_db_copy_{args.out.name}.db"
    args.out.parent.mkdir(parents=True, exist_ok=True)
    print(f"Copying DB → {db_copy} …")
    shutil.copy2(db_src, db_copy)

    # ── output dirs ──────────────────────────────────────────────────────────
    if args.out.exists():
        if args.overwrite:
            shutil.rmtree(args.out)
        else:
            print(f"--out {args.out} already exists; pass --overwrite", file=sys.stderr)
            db_copy.unlink(missing_ok=True); return 1

    dirs: dict[tuple[str, str], Path] = {}
    for split in ("train", "val", "test"):
        for kind in ("images", "labels"):
            d = args.out / split / kind
            d.mkdir(parents=True, exist_ok=True)
            dirs[(split, kind)] = d
    qa_root = None
    if not args.no_qa:
        for split in ("train", "val", "test"):
            (args.out / "qa" / split).mkdir(parents=True, exist_ok=True)
        qa_root = args.out / "qa"

    # ── load chapters ────────────────────────────────────────────────────────
    print("\nLoading chapters from DB …")
    chapters = load_chapters(db_copy, storage, cfg)
    if not chapters:
        print("No chapters loaded.", file=sys.stderr)
        db_copy.unlink(missing_ok=True); return 1

    print("\nRunning self-checks …")
    if not self_check(chapters):
        print("Self-check FAILED.", file=sys.stderr)
        db_copy.unlink(missing_ok=True); return 1
    print("  OK")

    # ── PASS 1: plan all windows (metadata only, no pixel I/O) ───────────────
    # Each chapter's image is opened once just to get dimensions (very fast).
    print("\nPlanning windows …")
    stats = Stats()
    train_by_series: dict[str, list[WindowPlan]] = defaultdict(list)
    direct_plans: list[WindowPlan] = []   # val + test go straight through

    for ch in chapters:
        plans, n_pos, n_neg = plan_chapter_windows(
            ch, storage, window_h, stride, tall_panel_px, neg_fraction, rng, label_mode, min_clipped_h)
        stats.record(ch.split, ch.slug, ch.chapter_number, ch.panels,
                     n_pos + n_neg, n_neg)
        print(f"  {ch.slug} ch{ch.chapter_number} [{ch.split}]:  "
              f"{n_pos} pos + {n_neg} neg = {n_pos+n_neg} windows")
        if ch.split == "train":
            train_by_series[ch.slug].extend(plans)
        else:
            direct_plans.extend(plans)

    # ── series-cap enforcement (pure list operations, no I/O) ────────────────
    print("\nEnforcing series cap …")
    train_plans = enforce_series_cap(train_by_series, max_fraction, rng)
    all_plans   = train_plans + direct_plans
    print(f"  Total: {len(train_plans)} train  "
          f"{sum(1 for p in direct_plans if p.chapter.split=='val')} val  "
          f"{sum(1 for p in direct_plans if p.chapter.split=='test')} test  windows")

    # ── PASS 2: write — one image open per chapter ───────────────────────────
    # Group all plans by chapter so we open each strip image exactly once.
    print("\nWriting windows (one image open per chapter) …")
    coco_train = CocoBuilder()
    coco_val   = CocoBuilder()
    coco_test  = CocoBuilder()
    coco_map   = {"train": coco_train, "val": coco_val, "test": coco_test}

    plans_by_chapter: dict[tuple[str, float], list[WindowPlan]] = defaultdict(list)
    for wp in all_plans:
        plans_by_chapter[(wp.chapter.slug, wp.chapter.chapter_number)].append(wp)

    for (slug, ch_num), wp_list in plans_by_chapter.items():
        split = wp_list[0].chapter.split
        print(f"  writing {slug} ch{ch_num} [{split}] — {len(wp_list)} windows …",
              flush=True)
        write_windows_for_chapter(
            wp_list[0].chapter, wp_list, storage,
            dirs, qa_root, coco_map[split])

    # ── COCO JSON ────────────────────────────────────────────────────────────
    print("Writing COCO JSON …")
    (args.out / "coco_train.json").write_text(json.dumps(coco_train.to_dict(), indent=2))
    (args.out / "coco_val.json" ).write_text(json.dumps(coco_val.to_dict(),   indent=2))
    (args.out / "coco_test.json").write_text(json.dumps(coco_test.to_dict(),  indent=2))

    # ── data.yaml ────────────────────────────────────────────────────────────
    (args.out / "data.yaml").write_text(
        "train: train/images\nval:   val/images\ntest:  test/images\n"
        "nc: 1\nnames: [panel]\n")

    # ── stats ────────────────────────────────────────────────────────────────
    s = stats.to_dict()
    (args.out / "stats.json").write_text(json.dumps(s, indent=2))

    # ── summary ──────────────────────────────────────────────────────────────
    print("\n─── Export summary ───────────────────────────────────────────────")
    for split in ("train", "val", "test"):
        if split not in s:
            continue
        d = s[split]
        print(f"  {split:5s}: {d['windows']:4d} windows  ({d['neg_windows']} neg)  "
              f"{d['panel_count']} panels  from {len(d['chapters'])} chapters")
        print(f"         panel h p10/p50/p90: {d['panel_h_p10_p50_p90']}")
    print(f"\n  Output: {args.out.resolve()}")
    if qa_root:
        print(f"  QA sheets: {qa_root.resolve()}")
    print("  self-check: PASS")
    db_copy.unlink(missing_ok=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
