"""Shared plumbing: config, paths, log. No ML imports here."""
import os
import time
from glob import glob
from pathlib import Path

import yaml

KIT = Path(__file__).resolve().parent.parent  # faceid/ locally, the extracted kit on Kaggle
KAGGLE = Path(os.environ.get("FACEID_KAGGLE_ROOT", "/kaggle"))


def _merge(a: dict, b: dict) -> None:
    for k, v in b.items():
        if isinstance(v, dict) and isinstance(a.get(k), dict):
            _merge(a[k], v)
        else:
            a[k] = v


def load_config(run: dict | None = None) -> dict:
    """config.yaml, then the notebook's RUN_OVERRIDES: {"smoke": bool, "cfg": {deep overrides}}."""
    cfg = yaml.safe_load((KIT / "config.yaml").read_text())
    run = run or {}
    cfg["smoke"] = run.get("smoke", cfg["smoke"])
    if cfg["platform"] == "auto":
        cfg["platform"] = "kaggle" if (KAGGLE / "input").exists() else "local"
    if cfg["smoke"]:
        _merge(cfg, cfg["smoke_overrides"])
    _merge(cfg, run.get("cfg", {}))
    return cfg


def paths(cfg: dict) -> dict:
    """danbooru/ and mafia/ each hold manifest.jsonl + faces/. Kaggle: wherever the dataset got mounted."""
    if cfg["platform"] == "kaggle":
        hit = [Path(p).parent for p in glob(str(KAGGLE / "input" / "**" / "danbooru" / "manifest.jsonl"), recursive=True)]
        if not hit:
            raise FileNotFoundError(f"no danbooru/manifest.jsonl under {KAGGLE}/input: {sorted(map(str, (KAGGLE / 'input').glob('*/*')))[:20]}")
        mafia = [Path(p).parent for p in glob(str(KAGGLE / "input" / "**" / "mafia" / "manifest.jsonl"), recursive=True)]
        return {"danbooru": hit[0], "mafia": mafia[0] if mafia else hit[0].parent / "mafia", "out": KAGGLE / "working" / "out"}
    return {"danbooru": KIT / "datasets" / cfg["local_danbooru"], "mafia": KIT / "datasets" / "mafia", "out": KIT / "out" / "local"}


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)
