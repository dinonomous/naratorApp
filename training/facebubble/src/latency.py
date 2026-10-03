"""CPU latency (onnxruntime, N threads, preprocessing included) for students and the face teacher."""
import shutil
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from .evaluate import Student


def bench_student(st: Student, images: list[Path], n: int, warm: int = 5) -> dict:
    ims = [Image.open(p).convert("RGB") for p in images[:n]]
    for im in ims[:warm]:
        st.predict(im)
    ts = []
    for im in ims:
        t0 = time.perf_counter(); st.predict(im); ts.append(time.perf_counter() - t0)
    return {"p50": float(np.percentile(ts, 50)), "p90": float(np.percentile(ts, 90)), "n": len(ts)}


def export_teacher_onnx(cfg: dict, out: Path) -> Path:
    from huggingface_hub import hf_hub_download
    from ultralytics import YOLO
    t = cfg["teachers"]["face"]
    p = YOLO(hf_hub_download(t["repo"], t["file"])).export(format="onnx", imgsz=1280, device="cpu")
    shutil.move(str(p), out)
    return out


def bench_teacher(onnx: Path, images: list[Path], n: int, threads: int, warm: int = 3) -> dict:
    """Ultralytics-style preprocess (letterbox 1280, RGB/255) + the raw forward pass; NMS cost ignored (favours the teacher)."""
    import onnxruntime as ort
    so = ort.SessionOptions(); so.intra_op_num_threads = threads
    sess = ort.InferenceSession(str(onnx), so, providers=["CPUExecutionProvider"])
    name = sess.get_inputs()[0].name

    def run(p):
        a = np.asarray(Image.open(p).convert("RGB")); h, w = a.shape[:2]; r = min(1280 / h, 1280 / w)
        c = np.full((1280, 1280, 3), 114, np.uint8); nh, nw = round(h * r), round(w * r)
        c[(1280 - nh) // 2:(1280 - nh) // 2 + nh, (1280 - nw) // 2:(1280 - nw) // 2 + nw] = cv2.resize(a, (nw, nh))
        sess.run(None, {name: (c.transpose(2, 0, 1)[None].astype(np.float32) / 255)})
    for p in images[:warm]:
        run(p)
    ts = []
    for p in images[:n]:
        t0 = time.perf_counter(); run(p); ts.append(time.perf_counter() - t0)
    return {"p50": float(np.percentile(ts, 50)), "p90": float(np.percentile(ts, 90)), "n": len(ts)}


def ratio(student: dict, teacher: dict) -> float:
    return student["p50"] / teacher["p50"]
