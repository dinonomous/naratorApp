"""Shared plumbing: config, paths, session clock, box maths. No ML imports here."""
import json
import os
import time
from pathlib import Path

import yaml

KIT = Path(__file__).resolve().parent.parent  # facebubble/ locally, the extracted kit on Kaggle
# Kaggle's root. FB_KAGGLE_ROOT points it at a local folder so the exact Kaggle code path runs on this machine first.
KAGGLE = Path(os.environ.get("FB_KAGGLE_ROOT", "/kaggle"))


def _merge(a: dict, b: dict) -> None:
    for k, v in b.items():
        if isinstance(v, dict) and isinstance(a.get(k), dict):
            _merge(a[k], v)
        else:
            a[k] = v


def load_config(path: Path | None = None, run: dict | None = None) -> dict:
    cfg = yaml.safe_load((path or KIT / "config.yaml").read_text())
    if run:  # the notebook's RUN_OVERRIDES: {"smoke": bool, "RUN": {phase: bool}, "winner": str, "cfg": {deep overrides}}
        cfg["run"] = run
        cfg["smoke"] = run.get("smoke", cfg["smoke"])
    if cfg["platform"] == "auto":
        cfg["platform"] = "kaggle" if (KAGGLE / "input").exists() else "local"
    if cfg["smoke"]:  # prove installs, GPU, both trainers, export, eval, collection and resume in <= 45 min
        cfg["teachers"]["face"]["passes"] = cfg["teachers"]["face"]["passes"][:2]
        cfg["teachers"]["calibrate_on"] = 10
        cfg["budget_hours"].update(labels=0.3, tails=0.3, bakeoff_each=0.1, full_train=0.17, eval_export=0.15)
        cfg["eval"].update(int8_calib_images=20, sheets_max=20, latency_images=10)
        cfg["yolox"]["calib_iters"] = 5
    if run and run.get("preflight"):  # GPU preflight: every step for real, fixed tiny epochs, fail fast (~20 min)
        cfg["smoke"] = True
        cfg["teachers"]["face"]["passes"] = cfg["teachers"]["face"]["passes"][:2]
        cfg["teachers"]["calibrate_on"] = 10
        cfg["budget_hours"].update(labels=0.3, tails=0.3, bakeoff_each=0.15, full_train=0.15, eval_export=0.15, session_hard_stop=1.5)
        cfg["eval"].update(int8_calib_images=20, sheets_max=20, latency_images=10)
        cfg["yolox"]["calib_iters"] = 5
        cfg["preflight_epochs"] = 2
    if run and run.get("cfg"):
        _merge(cfg, run["cfg"])
    return cfg


def paths(cfg: dict) -> dict:
    """Where things live. Local: <facebubble>/staging (inputs) and out/ (results)."""
    if cfg["platform"] == "kaggle":
        work, scratch = KAGGLE / "working", KAGGLE / "temp"
        from glob import glob
        # The panels folder is wherever manifest.json sits next to real/: Kaggle unpacks a single-zip upload straight into
        # the dataset root, a multi-zip one into named folders (run 10 died on that), and the mount prefix changes too.
        hit = [Path(p).parent for p in glob(str(KAGGLE / "input" / "**" / "manifest.json"), recursive=True)
               if (Path(p).parent / "real").is_dir() and "/out/" not in p]
        if not hit:
            seen = sorted(str(p) for p in (KAGGLE / "input").glob("*/*/*"))[:40]
            raise FileNotFoundError(f"no manifest.json + real/ under {KAGGLE}/input. Mounted: {seen}")
        return {"panels": hit[0], "work": work, "scratch": scratch, "out": work / "out"}
    return {
        "panels": KIT / "staging" / "dataset" / "local_panels",
        "work": KIT / "out",
        "scratch": KIT / "out" / "scratch",
        "out": KIT / "out",
    }


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


class Clock:
    """Session clock. Each phase asks fits(phase_hours) before starting (kaggle sessions die at 12 h)."""

    def __init__(self, hard_stop_h: float):
        self.t0, self.hard = time.time(), hard_stop_h

    def elapsed_h(self) -> float:
        return (time.time() - self.t0) / 3600

    def fits(self, phase_h: float) -> bool:
        return self.elapsed_h() + phase_h < self.hard


def iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    i = ix * iy
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i
    return i / u if u > 0 else 0.0


def nms(boxes: list, thr: float) -> list:
    """boxes: [x1,y1,x2,y2,score,...]; greedy, highest score first."""
    keep = []
    for b in sorted(boxes, key=lambda b: -b[4]):
        if all(iou(b, k) < thr for k in keep):
            keep.append(b)
    return keep


def os_nice() -> None:
    try:
        os.nice(5)
    except (AttributeError, OSError):
        pass


def ngpu() -> int:
    try:
        import torch
        return torch.cuda.device_count()
    except ImportError:
        return 0


def run_watchdog(cmd: list[str], budget_s: float, log_path: Path, env: dict | None = None, cwd: Path | None = None,
                 grace_s: float | None = None) -> int:
    """Run cmd, output to log_path. The trainers stop on their own (epoch count from calibration); this is the backstop:
    at budget_s + grace_s (default 10% of the budget, 60-600 s) SIGINT the process group, after 120 s SIGKILL it.
    FB_DRY=1 only prints the command (notebook dry run). The trainers checkpoint every epoch, so a kill loses < 1 epoch."""
    import signal
    import subprocess
    if os.environ.get("FB_DRY"):
        log("DRY: " + " ".join(map(str, cmd)))
        return 0
    log_path.parent.mkdir(parents=True, exist_ok=True)
    if grace_s is None:
        grace_s = min(600.0, max(60.0, 0.1 * budget_s))
    t0, sent = time.time(), None
    with log_path.open("a") as lf:
        # own process group: DDP launchers spawn workers, and killing only the parent left them holding the GPUs
        p = subprocess.Popen(cmd, stdout=lf, stderr=subprocess.STDOUT, env={**os.environ, **(env or {})}, cwd=cwd, start_new_session=True)
        killed = False
        while p.poll() is None:
            time.sleep(5)
            if sent is None and time.time() - t0 > budget_s + grace_s:
                log(f"watchdog: {log_path.name} over budget, SIGINT")
                os.killpg(p.pid, signal.SIGINT)
                sent = time.time()
            elif sent and not killed and time.time() - sent > 120:
                log("watchdog: SIGKILL")
                os.killpg(p.pid, signal.SIGKILL)
                killed = True
    try:
        os.killpg(p.pid, signal.SIGKILL)  # stragglers (dataloader workers, DDP ranks)
    except ProcessLookupError:
        pass
    if p.returncode != 0 or sent:
        log(f"{log_path.name} exited {p.returncode}; last lines:\n" + "\n".join(log_path.read_text(errors="replace").splitlines()[-40:]))
    return p.returncode
