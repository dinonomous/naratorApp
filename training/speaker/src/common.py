"""Shared plumbing: config, paths, session clock. No ML imports here. Same shape as facebubble/src/common.py."""
import json
import os
import time
from glob import glob
from pathlib import Path

import yaml

KIT = Path(__file__).resolve().parent.parent  # speaker/ locally, the extracted kit on Kaggle
# Kaggle's root. SP_KAGGLE_ROOT points it at a local folder so the exact Kaggle code path can run on this machine first.
KAGGLE = Path(os.environ.get("SP_KAGGLE_ROOT", "/kaggle"))


def _merge(a: dict, b: dict) -> None:
    for k, v in b.items():
        if isinstance(v, dict) and isinstance(a.get(k), dict):
            _merge(a[k], v)
        else:
            a[k] = v


def load_config(run: dict | None = None) -> dict:
    """run = the notebook's RUN_OVERRIDES: {"preflight": bool, "RUN": {phase: bool}, "cfg": {deep overrides}}"""
    cfg = yaml.safe_load((KIT / "config.yaml").read_text())
    cfg["run"] = run or {}
    if cfg["platform"] == "auto":
        cfg["platform"] = "kaggle" if (KAGGLE / "input").exists() else "local"
    if cfg["run"].get("preflight"):  # every step for real on a few frames, fail fast
        cfg["limit"] = {"train": 600, "val": 150, "test": 150}
        cfg["head"]["epochs"] = 2
        cfg["detector"]["calibrate_on"] = 50
        cfg["budget_hours"].update(features=0.5, train=0.1, eval_export=0.1, session_hard_stop=1.0)
    if cfg["run"].get("finetune"):  # the app's own labelled panels instead of Manga109: a few hundred frames, minutes
        cfg["expect_frames"] = cfg["expect_frames_manhwa"]
    if cfg["run"].get("cfg"):
        _merge(cfg, cfg["run"]["cfg"])
    return cfg


def paths(cfg: dict) -> dict:
    """frames = the folder holding manifest.json + real/; model = the detector ONNX; pretrained = the heads to continue from."""
    ft = bool(cfg["run"].get("finetune"))
    if cfg["platform"] == "kaggle":
        # wherever Kaggle unpacked it: a single-zip upload lands in the dataset root, a multi-zip one in named folders
        hit = [Path(p).parent for p in glob(str(KAGGLE / "input" / "**" / "manifest.json"), recursive=True) if (Path(p).parent / "real").is_dir()]
        model = glob(str(KAGGLE / "input" / "**" / "facebubble.onnx"), recursive=True)
        if not hit or not model:
            seen = sorted(str(p) for p in (KAGGLE / "input").glob("*/*/*"))[:40]
            raise FileNotFoundError(f"need manifest.json + real/ and facebubble.onnx under {KAGGLE}/input. Mounted: {seen}")
        pre = glob(str(KAGGLE / "input" / "**" / "head_full.pth"), recursive=True)
        if ft and not pre:
            raise FileNotFoundError(f"--finetune needs head_full.pth (the Manga109-trained heads) under {KAGGLE}/input")
        pretrained = Path(pre[0]).parent if pre else None
        frames, model, work, scratch = hit[0], Path(model[0]), KAGGLE / "working", KAGGLE / "temp"
    else:
        frames, model = KIT / "staging" / ("dataset_manhwa" if ft else "dataset") / "frames", (KIT / cfg["detector"]["model"]).resolve()
        work, scratch, pretrained = KIT / "out" / "local", KIT / "out" / "local" / "scratch", KIT / cfg["finetune"]["pretrained"]
    # Kaggle has mounted a STALE dataset version right after an upload said "ready". `./kaggle_run.sh build` writes the
    # frame count into config.yaml; a mismatch stops here, before any GPU time.
    got, want = len(json.loads((frames / "manifest.json").read_text())), cfg.get("expect_frames")
    if want and got != want:
        raise RuntimeError(f"dataset has {got} frames, config.yaml expects {want}: stale or wrong dataset version")
    return {"frames": frames, "model": model, "work": work, "scratch": scratch, "out": work / "out", "pretrained": pretrained}


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


class Clock:
    """Session clock. Each phase asks fits(phase_hours) before starting (Kaggle sessions die at 12 h)."""

    def __init__(self, hard_stop_h: float):
        self.t0, self.hard = time.time(), hard_stop_h

    def elapsed_h(self) -> float:
        return (time.time() - self.t0) / 3600

    def fits(self, phase_h: float) -> bool:
        return self.elapsed_h() + phase_h < self.hard


def ngpu() -> int:
    try:
        import torch
        return torch.cuda.device_count()
    except ImportError:
        return 0
