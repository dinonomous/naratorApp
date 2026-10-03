"""YOLOX-S trainer: exp JSON -> epoch-budget calibration -> train.py subprocess with watchdog -> ONNX export.

YOLOX ONNX contract (verified against yolox/data/data_augment.py preproc/ValTransform at the pinned commit):
BGR, float32 0-255 (no mean/std), CHW, TOP-LEFT letterbox onto an SxS canvas padded with 114, scale r=min(S/h,S/w);
output [1,N,5+nc] = cx,cy,w,h (canvas px), objectness, class scores (decode_in_inference).
"""
import json
import math
import os
import re
import statistics
import subprocess
import sys
from pathlib import Path

from .common import KIT, log, run_watchdog


def setup(cfg: dict, work: Path) -> Path:
    """Clone YOLOX at the pinned commit and install it editable. Returns the checkout."""
    try:  # already importable (local dev venv): trust it
        import yolox
        return Path(yolox.__file__).resolve().parent.parent
    except ImportError:
        pass
    d = work / "YOLOX"
    if not d.exists():
        subprocess.check_call(["git", "clone", "-q", "https://github.com/Megvii-BaseDetection/YOLOX.git", str(d)])
        subprocess.check_call(["git", "checkout", "-q", cfg["yolox"]["repo_commit"]], cwd=d)
        # onnx-simplifier==0.4.10 fails to build on new Pythons and we do not use it
        subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "loguru", "thop", "tabulate", "psutil", "tensorboard", "ninja", "pycocotools"])
        # no `pip install -e .`: setup.py develop failed on Kaggle's image and YOLOX is pure python (the JIT cocoeval op is optional),
        # so the checkout is put on sys.path / PYTHONPATH instead
    sys.path.insert(0, str(d))
    return d


def _weights(cfg: dict, work: Path) -> Path:
    w = work / "yolox_s.pth"
    if not w.exists():
        import urllib.request
        urllib.request.urlretrieve(cfg["yolox"]["weights_url"], w)
    return w


def exp_params(cfg: dict, coco_dir: Path, out_dir: Path, epochs: int, train_ann: str, size: int | None = None) -> dict:
    y = cfg["yolox"]
    s = size or y["input"]
    return {
        "num_classes": len(cfg["classes"]), "depth": y["depth"], "width": y["width"],
        "input_size": [s, s], "test_size": [s, s], "multiscale_range": y["multiscale_range"],
        "data_dir": str(coco_dir), "train_ann": train_ann, "val_ann": "instances_val2017.json", "test_ann": "instances_test2017.json",
        "mosaic_prob": y["mosaic_prob"], "mixup_prob": y["mixup_prob"], "hsv_prob": y["hsv_prob"], "flip_prob": y["flip_prob"],
        "degrees": y["degrees"], "shear": y["shear"], "mosaic_scale": y["mosaic_scale"],
        "warmup_epochs": y["warmup_epochs"], "basic_lr_per_img": y["basic_lr_per_img"],
        "max_epoch": epochs, "no_aug_epochs": max(1, round(y["no_aug_frac"] * epochs)),
        "eval_interval": y["eval_interval"], "print_interval": 20, "output_dir": str(out_dir),
        "data_num_workers": y["data_workers"],
    }


def subset_ann(coco_dir: Path, ids_file: Path | None, name: str, n: int | None = None) -> str:
    """Write annotations/<name> holding only the listed image ids (or the first n)."""
    ann = json.loads((coco_dir / "annotations" / "instances_train2017.json").read_text())
    ids = set(json.loads(ids_file.read_text())) if ids_file else {i["id"] for i in ann["images"][:n]}
    ann["images"] = [i for i in ann["images"] if i["id"] in ids]
    ann["annotations"] = [a for a in ann["annotations"] if a["image_id"] in ids]
    (coco_dir / "annotations" / name).write_text(json.dumps(ann))
    return name


def _launch(cfg, yolox_dir, params, work, tag, budget_s, resume=None, ckpt=None) -> int:
    """One GPU (-d 1): DDP on Kaggle's 2xT4 is a known hang source, and our first 2-GPU run did hang."""
    pj = work / f"exp_{tag}.json"
    pj.write_text(json.dumps(params))
    cmd = [sys.executable, "tools/train.py", "-f", str(KIT / "exps" / "yolox_s_facebubble.py"), "-d", "1", "-b", str(cfg["yolox"]["batch_per_gpu"]), "-o"]
    if cfg["yolox"]["fp16"]:
        cmd.append("--fp16")
    if resume:
        cmd += ["--resume", "-c", str(resume)]
    elif ckpt:
        cmd += ["-c", str(ckpt)]
    pp = str(yolox_dir) + os.pathsep + os.environ.get("PYTHONPATH", "")
    return run_watchdog(cmd, budget_s, work / f"train_{tag}.log", env={"FB_EXP_JSON": str(pj), "PYTHONPATH": pp}, cwd=yolox_dir)


def parse_calib(text: str) -> tuple[float, float, str]:
    """From a 2-epoch YOLOX train_log: (s/iter = median of epoch 1's later half, per-epoch overhead s, gpu mem MB).
    Overhead = epoch 1 wall time (its 'start train' to epoch 2's) minus the sum of its iteration times: the checkpoint
    save and loader restart every epoch pays. Ignoring it made a smoke run take 2.2x its prediction (run 8)."""
    from datetime import datetime
    ts = lambda l: datetime.strptime(l[:19], "%Y-%m-%d %H:%M:%S").timestamp()
    lines = text.splitlines()
    starts = {int(l.rsplit("epoch", 1)[1]): ts(l) for l in lines if "---> start train epoch" in l}
    e1 = [l for l in lines if "epoch: 1/2" in l]
    its = [float(x) for x in re.findall(r"iter_time:\s*([0-9.]+)s", "\n".join(e1))]
    mem = re.findall(r"gpu mem:\s*([0-9.]+)Mb", "\n".join(e1))
    if len(its) < 2 or 1 not in starts or 2 not in starts:
        raise ValueError(f"unparsable calibration log ({len(its)} iterations, epoch starts {sorted(starts)})")
    spi = statistics.median(its[len(its) // 2:])
    overhead = max(0.0, starts[2] - starts[1] - sum(its))
    return spi, overhead, mem[-1] if mem else "?"


def calibrate(cfg, yolox_dir, coco_dir, work) -> tuple[float, float]:
    """(seconds per iteration, per-epoch overhead) at the configured size and batch, mosaic on."""
    bs = cfg["yolox"]["batch_per_gpu"]
    name = subset_ann(coco_dir, None, "instances_calib2017.json", n=bs * cfg["yolox"]["calib_iters"])
    # 2 epochs, no_aug 0: epoch 1/2 runs WITH mosaic (the real data-loading cost), then YOLOX switches mosaic off
    params = exp_params(cfg, coco_dir, work / "calib_out", 2, name)
    params.update(print_interval=1, no_aug_epochs=0, warmup_epochs=1)
    rc = _launch(cfg, yolox_dir, params, work, "calib", 900, ckpt=_weights(cfg, work))
    if os.environ.get("FB_DRY"):
        return 0.5
    lg = work / "calib_out" / "run" / "train_log.txt"
    try:
        if rc != 0:
            raise ValueError(f"exit {rc}")
        spi, overhead, mem = parse_calib(lg.read_text())
    except (OSError, ValueError) as e:
        raise RuntimeError(f"YOLOX calibration failed ({e}); see {work / 'train_calib.log'}") from None
    log(f"yolox calibration: batch {bs}, gpu mem {mem} MB, {spi:.3f} s/iter, {overhead:.1f} s/epoch overhead")
    return spi, overhead


def done_epochs(ckpt: Path) -> int:
    import torch
    return int(torch.load(ckpt, map_location="cpu", weights_only=False).get("start_epoch", 0))


def train(cfg, work: Path, coco_dir: Path, hours: float, out_dir: Path, subset: bool = False, resume: Path | None = None,
          fixed_epochs: int | None = None) -> Path:
    """Returns the latest_ckpt.pth path (saved every epoch)."""
    import time
    t0 = time.time()
    yolox_dir = setup(cfg, work)
    ann = json.loads((coco_dir / "annotations" / "instances_train2017.json").read_text())
    if subset:
        train_ann = subset_ann(coco_dir, coco_dir / "train_subset40.json", "instances_train_sub2017.json")
        n_train = len(json.loads((coco_dir / "annotations" / train_ann).read_text())["images"])
    else:
        train_ann, n_train = "instances_train2017.json", len(ann["images"])
    spi, overhead = calibrate(cfg, yolox_dir, coco_dir, work)
    left_s = hours * 3600 - (time.time() - t0)  # calibration comes out of the same budget
    ipe = math.ceil(n_train / cfg["yolox"]["batch_per_gpu"])
    epoch_s = ipe * spi + overhead
    epochs = min(300, max(2, math.floor(left_s / (epoch_s * 1.05))))
    prev = done_epochs(resume) if resume else 0
    if fixed_epochs:
        epochs = fixed_epochs
    log(f"yolox: {n_train} imgs, {ipe} it/epoch, {spi:.2f} s/it -> {epochs} new epochs (+{prev} done) in {left_s / 3600:.2f} h")
    params = exp_params(cfg, coco_dir, out_dir, prev + epochs, train_ann)
    t_main = time.time()
    rc = _launch(cfg, yolox_dir, params, work, "main", max(left_s, 300), resume=resume, ckpt=None if resume else _weights(cfg, work))
    log(f"yolox timing: predicted {epochs * epoch_s:.0f} s for {epochs} epochs, took {time.time() - t_main:.0f} s (incl. ~60 s startup)")
    ck = out_dir / "run" / "latest_ckpt.pth"  # YOLOX saves <name>_ckpt.pth every epoch
    if os.environ.get("FB_DRY"):
        return ck
    if not ck.exists():
        raise RuntimeError(f"YOLOX produced no checkpoint (exit {rc}); see {work / 'train_main.log'}")
    if rc != 0:
        log(f"WARNING: YOLOX exited {rc} (watchdog stop?); using the last saved epoch ({done_epochs(ck)} of {prev + epochs})")
    return ck


def export_onnx(cfg, work: Path, ckpt: Path, out_path: Path, size: int | None = None) -> Path:
    """Own exporter (tools/export_onnx.py uses a private torch API): SiLU swap, decode_in_inference, opset 17, batch 1."""
    import torch
    from torch import nn
    d = setup(cfg, work)
    sys.path.insert(0, str(d))
    from yolox.exp import get_exp
    from yolox.models.network_blocks import SiLU
    from yolox.utils import replace_module

    pj = work / "exp_export.json"
    pj.write_text(json.dumps(exp_params(cfg, Path("."), Path("."), 1, "x", size)))
    os.environ["FB_EXP_JSON"] = str(pj)
    exp = get_exp(str(KIT / "exps" / "yolox_s_facebubble.py"), None)
    model = exp.get_model()
    sd = torch.load(ckpt, map_location="cpu", weights_only=False)
    model.load_state_dict(sd["model"] if "model" in sd else sd)
    model = replace_module(model.eval(), nn.SiLU, SiLU)
    model.head.decode_in_inference = True
    s = size or cfg["yolox"]["input"]
    torch.onnx.export(model, torch.zeros(1, 3, s, s), str(out_path), input_names=["images"], output_names=["output"],
                      opset_version=17, dynamo=False)
    return out_path
