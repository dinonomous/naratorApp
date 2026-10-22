"""Two notebook steps: train, then prove the exported model runs (copied from training/panels)."""
import json
import time
from pathlib import Path

from .common import load_config, paths
from . import train_yolox


class SessionOut(Exception):
    pass


class Ctx:
    def __init__(self, run=None):
        self.cfg = load_config(run); self.P = paths(self.cfg); self.P["out"].mkdir(parents=True, exist_ok=True)
        self.run = {"train": True, "eval_export": True, **(run or {}).get("RUN", {})}


def phase_train(c: Ctx) -> None:
    c.checkpoint = train_yolox.train(c.cfg, c.P["coco"], c.P["work"], c.P["out"] / "run")


def stamp(onnx_path: Path, cfg: dict, version: str, data: str) -> None:
    """Owner, licence and provenance into the ONNX metadata (plan 15): anyone who opens the file sees whose it is."""
    import onnx
    m = onnx.load(str(onnx_path))
    meta = {"author": cfg["owner"], "license": "Proprietary - see MODEL-LICENSE.txt",
            "copyright": f"Copyright (c) {time.strftime('%Y')} {cfg['owner']}. All rights reserved.",
            "version": version, "framework": f"YOLOX-S {cfg['yolox']['repo_commit']} (Apache-2.0), COCO yolox_s.pth start",
            "input_contract": json.dumps({"input_hw": cfg["yolox"]["input"], "color": "BGR", "range": "0-255",
                                          "letterbox": "top-left, pad 114", "output": "[1,N,6] cx,cy,w,h,obj,cls decoded"}),
            "data": data}
    keep = [p for p in m.metadata_props if p.key.lower() not in {*meta, "licence", "description", "doc_string"}]
    del m.metadata_props[:]
    for p in keep:
        m.metadata_props.add(key=p.key, value=p.value)
    for k, v in meta.items():
        m.metadata_props.add(key=k, value=v)
    onnx.save(m, str(onnx_path))


def phase_eval_export(c: Ctx) -> None:
    checkpoint = getattr(c, "checkpoint", c.P["out"] / "run" / "run" / "latest_ckpt.pth")
    exported = train_yolox.export_onnx(c.cfg, c.P["work"], checkpoint, c.P["out"] / "frame_detector.onnx")
    stamp(exported, c.cfg, f"frame-detector-{time.strftime('%Y-%m-%d')}",
          f"hand video frames (panels.trim_bbox), expect_images {json.dumps(c.cfg.get('expect_images'))}")
    import onnxruntime as ort
    import numpy as np
    session = ort.InferenceSession(str(exported), providers=["CPUExecutionProvider"])
    h, w = c.cfg["yolox"]["input"]
    output = session.run(None, {session.get_inputs()[0].name: np.zeros((1, 3, h, w), np.float32)})[0]
    if output.ndim != 3 or output.shape[0] != 1 or output.shape[2] != 6:
        raise RuntimeError(f"unexpected YOLOX ONNX output: {output.shape}")
    report = {"input": [h, w], "onnx_output": list(output.shape), "test_images": len(list((c.P["coco"] / "test2017").glob("*.jpg")))}
    (c.P["out"] / "report.json").write_text(json.dumps(report, indent=1))
    print("ONNX export and inference passed:", report)
