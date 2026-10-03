"""RF-DETR trainer (rfdetr==1.11.1, Apache-2.0).

ONNX contract (rfdetr/export/_onnx/inference.py): RGB, /255, ImageNet mean/std, plain bilinear SQUASH resize to RxR (no letterbox),
input [1,3,R,R]; outputs `dets` [1,Q,4] normalised cx,cy,w,h and `labels` [1,Q,C+1] logits (sigmoid; last slot = background).
rfdetr maps our COCO ids 1..3 to labels 0..2 (datasets/coco.py), so logit columns 0..2 are face, bubble, text_free.
Single GPU on purpose (ponytail: rfdetr's DDP path untested here; the 2nd T4 only serves YOLOX).
"""
import json
import math
import os
import shutil
import sys
import time
from pathlib import Path

from .common import log, ngpu, run_watchdog


VAL_CAP = 400  # validation images RF-DETR scores every epoch (best-checkpoint pick); the real test is ours, on held-out chapters


def make_dir(rfd: Path, dst: Path, train_ids: set | None, n_train: int | None = None, n_val: int | None = None) -> Path:
    """Symlinked dataset dir with a filtered train (and optionally val) split."""
    shutil.rmtree(dst, ignore_errors=True)
    for split in ("train", "valid", "test"):
        (dst / split).mkdir(parents=True)
        ann = json.loads((rfd / split / "_annotations.coco.json").read_text())
        keep = ann["images"]
        if split == "train" and train_ids is not None:
            keep = [i for i in keep if i["id"] in train_ids]
        if split == "train" and n_train:
            keep = keep[:n_train]
        if split == "valid" and n_val:
            keep = keep[:n_val]
        if split == "test":
            keep = keep[:2]  # rfdetr wants a test split to exist; we evaluate the real test set ourselves
        ids = {i["id"] for i in keep}
        ann["images"], ann["annotations"] = keep, [a for a in ann["annotations"] if a["image_id"] in ids]
        for im in keep:
            if not (dst / split / im["file_name"]).exists():
                os.symlink((rfd / split / im["file_name"]).resolve(), dst / split / im["file_name"])
        (dst / split / "_annotations.coco.json").write_text(json.dumps(ann))
    return dst


def _worker(spec: dict) -> None:
    from rfdetr import RFDETRMedium, RFDETRSmall
    cls = {"small": RFDETRSmall, "medium": RFDETRMedium}[spec["size"]]
    m = cls(resolution=spec["resolution"], **({"pretrain_weights": spec["pretrain"]} if spec.get("pretrain") else {}))
    kw = dict(dataset_dir=spec["dataset"], epochs=spec["epochs"], batch_size=spec["batch_size"], grad_accum_steps=spec["grad_accum_steps"],
              lr=spec["lr"], output_dir=spec["output_dir"], num_workers=spec["workers"], early_stopping=False, tensorboard=False,
              device=spec["device"])
    if spec.get("resume"):
        kw["resume"] = spec["resume"]
    m.train(**kw)


def _spec(cfg, dataset, out, epochs, resume=None, device=None) -> dict:
    r = cfg["rfdetr"]
    import torch
    return {"size": r["size"], "resolution": r["resolution"], "dataset": str(dataset), "epochs": epochs, "batch_size": r["batch_size"],
            "grad_accum_steps": r["grad_accum_steps"], "workers": r["workers"], "lr": r["lr"], "output_dir": str(out),
            "resume": str(resume) if resume else None, "device": device or ("cuda" if torch.cuda.is_available() else "cpu")}


def _run(spec: dict, work: Path, tag: str, budget_s: float) -> tuple[float, int]:
    sj = work / f"rfd_{tag}.json"
    sj.write_text(json.dumps(spec))
    t0 = time.time()
    rc = run_watchdog([sys.executable, "-m", "src.train_rfdetr", "--worker", str(sj)], budget_s, work / f"train_{tag}.log",
                      cwd=Path(__file__).resolve().parent.parent)
    return time.time() - t0, rc


def done_epochs(ckpt: Path) -> int:
    import torch
    return int(torch.load(ckpt, map_location="cpu", weights_only=False).get("epoch", -1)) + 1


def train(cfg, work: Path, rfd: Path, hours: float, out_dir: Path, subset_ids: set | None = None, resume: Path | None = None,
          fixed_epochs: int | None = None) -> Path:
    """Returns the output dir (checkpoints inside). Seconds per image come from two 1-epoch runs of different sizes
    (the difference cancels model build + validation overhead)."""
    t_start = time.time()
    n_train = len(json.loads((rfd / "train" / "_annotations.coco.json").read_text())["images"]) if subset_ids is None else len(subset_ids)
    n_val = len(json.loads((rfd / "valid" / "_annotations.coco.json").read_text())["images"])
    # three runs, same validation set as the real run: (n1, 1 ep), (n1, 2 ep), (n2, 1 ep).
    # B - A = one whole epoch at n1 (validation + checkpointing included); (C - A)/(n2 - n1) = cost per extra train image.
    # Run 8 showed per-epoch overhead dominating small runs (predicted 10 min, took 21).
    n1, n2 = min(n_train, 64), min(n_train, 256)
    runs = [(n1, 1), (n1, 2)] + ([(n2, 1)] if n2 > n1 else [])
    ts = []
    for n, ep in runs:
        d = make_dir(rfd, work / "rfd_calib", subset_ids, n_train=n, n_val=VAL_CAP)
        t, rc = _run(_spec(cfg, d, work / f"rfd_calib_{n}_{ep}", ep), work, f"calib{n}x{ep}", 1500)
        if rc != 0 and not os.environ.get("FB_DRY"):
            raise RuntimeError(f"RF-DETR calibration run failed (exit {rc}); see {work / f'train_calib{n}x{ep}.log'}")
        ts.append(t)
    epoch_n1 = max(ts[1] - ts[0], 1.0)
    s_img = max((ts[2] - ts[0]) / (n2 - n1), 0.0) if len(ts) == 3 else 0.0
    epoch_s = epoch_n1 + s_img * (n_train - n1)
    left_s = hours * 3600 - (time.time() - t_start)
    epochs = fixed_epochs or min(200, max(2, math.floor(left_s / (epoch_s * 1.05))))
    prev = done_epochs(resume) if resume else 0
    log(f"rfdetr: epoch@{n1} {epoch_n1:.1f} s, {s_img:.3f} s/extra img, {n_train} train imgs -> {epoch_s:.0f} s/epoch, "
        f"{epochs} new epochs (+{prev} done) in {left_s / 3600:.2f} h")
    d = make_dir(rfd, work / "rfd_main", subset_ids, n_val=VAL_CAP)
    t, rc = _run(_spec(cfg, d, out_dir, prev + epochs, resume), work, "main", max(left_s, 300))
    log(f"rfdetr timing: predicted {epochs * epoch_s:.0f} s for {epochs} epochs, took {t:.0f} s (incl. model build)")
    if not os.environ.get("FB_DRY"):
        best_ckpt(out_dir)  # raises when the run left nothing usable
        if rc != 0:
            log(f"WARNING: RF-DETR exited {rc} (watchdog stop?); using its best saved checkpoint")
    return out_dir


def best_ckpt(out_dir: Path) -> Path:
    for n in ("checkpoint_best_total.pth", "checkpoint_best_ema.pth", "checkpoint_best_regular.pth"):
        if (out_dir / n).exists():
            return out_dir / n
    c = sorted(out_dir.glob("checkpoint*.pth"), key=lambda p: p.stat().st_mtime)
    if not c:
        raise FileNotFoundError(f"no rfdetr checkpoint in {out_dir}")
    return c[-1]


def export_onnx(cfg, ckpt: Path, out_path: Path, resolution: int | None = None) -> Path:
    from rfdetr import RFDETRMedium, RFDETRSmall
    r = cfg["rfdetr"]; res = resolution or r["resolution"]
    m = {"small": RFDETRSmall, "medium": RFDETRMedium}[r["size"]](pretrain_weights=str(ckpt), resolution=res, num_classes=len(cfg["classes"]))
    tmp = out_path.parent / f"_rfd_export_{res}"
    p = m.export(output_dir=str(tmp), shape=(res, res), opset_version=17, verbose=False)
    shutil.move(str(p), out_path)
    shutil.rmtree(tmp, ignore_errors=True)
    return out_path


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--worker":
        _worker(json.loads(Path(sys.argv[2]).read_text()))
