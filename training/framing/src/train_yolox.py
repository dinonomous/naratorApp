"""The one-GPU YOLOX runner (copied from training/panels)."""
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

from . import common
from .common import KIT


def setup(cfg: dict, work: Path) -> Path:
    checkout = work / "YOLOX"
    if not checkout.exists():
        subprocess.check_call(["git", "clone", "-q", "https://github.com/Megvii-BaseDetection/YOLOX.git", str(checkout)])
        subprocess.check_call(["git", "checkout", "-q", cfg["yolox"]["repo_commit"]], cwd=checkout)
    subprocess.check_call([sys.executable, "-m", "pip", "install", "-q", "loguru", "thop", "tabulate", "psutil", "tensorboard", "ninja", "pycocotools"])
    return checkout


def _weights(cfg: dict, work: Path) -> Path:
    path = work / "yolox_s.pth"
    if not path.exists():
        urllib.request.urlretrieve(cfg["yolox"]["weights_url"], path)
    return path


def _params(cfg: dict, coco: Path, out: Path, epochs: int) -> dict:
    y = cfg["yolox"]
    return {"num_classes": 1, "depth": y["depth"], "width": y["width"], "input_size": y["input"], "test_size": y["input"],
            "data_dir": str(coco), "train_ann": "instances_train2017.json", "val_ann": "instances_val2017.json",
            "mosaic_prob": y["mosaic_prob"], "mixup_prob": y["mixup_prob"], "hsv_prob": y["hsv_prob"], "flip_prob": y["flip_prob"],
            "warmup_epochs": y["warmup_epochs"], "basic_lr_per_img": y["basic_lr_per_img"], "max_epoch": epochs,
            "no_aug_epochs": min(y["no_aug_epochs"], max(1, epochs - 1)), "output_dir": str(out), "data_num_workers": y["data_workers"]}


def train(cfg: dict, coco: Path, work: Path, out: Path) -> Path:
    yolox = setup(cfg, work)
    epochs = 2 if cfg["preflight"] else cfg["yolox"]["epochs"]
    params = _params(cfg, coco, out, epochs)
    spec = work / "panel_exp.json"; spec.write_text(json.dumps(params))
    cmd = [sys.executable, "tools/train.py", "-f", str(KIT / "exps" / "yolox_s_frame.py"), "-d", "1", "-b", str(cfg["yolox"]["batch_per_gpu"]), "-o", "--fp16", "-c", str(_weights(cfg, work))]
    env = {**os.environ, "PANEL_EXP_JSON": str(spec), "PYTHONPATH": str(yolox) + os.pathsep + os.environ.get("PYTHONPATH", "")}
    # Output goes to a file, never the notebook's pipe: nobody drains that pipe, so it filled at 83,895 bytes of log
    # (epoch 25/50) and blocked train.py forever, twice (v6, v7). The preflight is too short to fill it.
    out.mkdir(parents=True, exist_ok=True)
    log_path = out / "train_stdout.log"
    with log_path.open("w") as lf:
        code = subprocess.call(cmd, cwd=yolox, env=env, stdout=lf, stderr=subprocess.STDOUT)
    if code != 0:
        raise RuntimeError(f"train.py exited {code}; last lines:\n" + "\n".join(log_path.read_text(errors="replace").splitlines()[-40:]))
    checkpoint = out / "run" / "latest_ckpt.pth"
    if not checkpoint.exists():
        raise RuntimeError("YOLOX completed without latest_ckpt.pth")
    return checkpoint


def export_onnx(cfg: dict, work: Path, checkpoint: Path, out: Path) -> Path:
    import torch
    yolox = setup(cfg, work)
    sys.path.insert(0, str(yolox))
    from yolox.exp import get_exp
    from yolox.models.network_blocks import SiLU
    from yolox.utils import replace_module
    spec = work / "panel_export.json"; spec.write_text(json.dumps(_params(cfg, Path("."), Path("."), 1)))
    os.environ["PANEL_EXP_JSON"] = str(spec)
    model = get_exp(str(KIT / "exps" / "yolox_s_frame.py"), None).get_model()
    state = torch.load(checkpoint, map_location="cpu", weights_only=False)
    model.load_state_dict(state["model"]); model = replace_module(model.eval(), torch.nn.SiLU, SiLU); model.head.decode_in_inference = True
    h, w = cfg["yolox"]["input"]
    torch.onnx.export(model, torch.zeros(1, 3, h, w), str(out), input_names=["images"], output_names=["output"], opset_version=17, dynamo=False)
    return out
