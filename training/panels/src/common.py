"""Shared panel-training paths and config."""
import os
from glob import glob
from pathlib import Path

import yaml

from .merge_datasets import dataset_roots, merge_datasets

KIT = Path(__file__).resolve().parent.parent
KAGGLE = Path(os.environ.get("PANEL_KAGGLE_ROOT", "/kaggle"))


def load_config(run: dict | None = None) -> dict:
    cfg = yaml.safe_load((KIT / "config.yaml").read_text())
    if not isinstance(cfg["yolox"]["basic_lr_per_img"], (int, float)):
        raise TypeError("yolox.basic_lr_per_img must be a YAML number")
    cfg["platform"] = "kaggle" if cfg["platform"] == "auto" and (KAGGLE / "input").exists() else cfg["platform"]
    cfg["preflight"] = bool((run or {}).get("preflight"))
    return cfg


def paths(cfg: dict) -> dict:
    if cfg["platform"] == "kaggle":
        roots = dataset_roots(KAGGLE)
        if not roots:
            raise FileNotFoundError("Kaggle dataset has no annotations/instances_train2017.json")
        work = KAGGLE / "working"
        if len(roots) > 1 or cfg.get("merge"):
            root = work / "merged_dataset"
            merge_datasets(roots, root, (cfg.get("merge") or {}).get("drop"))
        else:
            root = roots[0]
    else:
        root, work = KIT / "staging" / "dataset", KIT / "out"
    # Kaggle has mounted a STALE dataset version right after an upload said "ready" (twice, facebubble kit). The export
    # writes its counts into config.yaml `expect_images`; a mismatch stops here, before any GPU time.
    for split, want in (cfg.get("expect_images") or {}).items():
        got = len(glob(str(root / f"{split}2017" / "*.png")))
        if got != want:
            raise RuntimeError(f"dataset {split}2017 has {got} images, expected {want}: stale or wrong Kaggle dataset version")
    return {"coco": root, "work": work, "out": work / "out"}


def ngpu() -> int:
    try:
        import torch
        return torch.cuda.device_count()
    except ImportError:
        return 0
