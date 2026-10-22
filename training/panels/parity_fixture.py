"""Dumps the panel detector's reference output (YOLOX ValTransform preprocessing + onnxruntime) for a few real
windows, so tools/evals/panel-parity.ts can prove the app's TS path (yoloxTensor + decodeYolox + standardNms) matches.

Run from the repo root with the training venv (docs/training/README.md):
  training/.venv/bin/python training/panels/parity_fixture.py
Windows are cut from raw chapter images found through a COPY of the dev app.db (read-only backup).

Reference = cv2.imread (BGR) -> YOLOX `preproc` (copied verbatim below) -> onnx -> obj*cls >= CONF -> greedy NMS.
"""
import json
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from chapter_images import ChapterImage  # noqa: E402

DESKTOP = Path(__file__).resolve().parents[2] / "apps/desktop"
MODEL = DESKTOP / "resources/models/panel_detector.onnx"
OUT = DESKTOP / "tools/evals/fixtures"
USER_DATA = Path.home() / ".config/my-nextron-app (development)"
INPUT = (1280, 256)
CONF, NMS_IOU = 0.3, 0.45  # NMS: greedy by score, a box is suppressed when IoU > NMS_IOU (what standardNms does)
# (series, chapter, y0 or None = the last stride-2000 window, i.e. the short one). >= 3 series.
WINDOWS = [
    ("morgana-and-oz", 3, 0),
    ("morgana-and-oz", 3, 70000),
    ("the-mafia-nanny-legacy", 40, 30000),
    ("return-of-the-mad-demon", 1, 50000),
    ("lore-olympus", 4, 20000),
    ("return-of-the-mad-demon", 1, 102000),
    ("the-mafia-nanny-legacy", 40, 100000),
    ("lore-olympus", 4, None),
]
WIN_H, STRIDE = 4000, 2000

Image.MAX_IMAGE_PIXELS = None


# Verbatim from YOLOX yolox/data/data_augment.py `preproc` (ValTransform calls it; the YOLOX checkout under
# out/full8/YOLOX ships without the yolox/ package, so this is the copy from modelscope's vendored YOLOX).
def preproc(img, input_size, swap=(2, 0, 1)):
    if len(img.shape) == 3:
        padded_img = np.ones((input_size[0], input_size[1], 3), dtype=np.uint8) * 114
    else:
        padded_img = np.ones(input_size, dtype=np.uint8) * 114

    r = min(input_size[0] / img.shape[0], input_size[1] / img.shape[1])
    resized_img = cv2.resize(
        img,
        (int(img.shape[1] * r), int(img.shape[0] * r)),
        interpolation=cv2.INTER_LINEAR,
    ).astype(np.uint8)
    padded_img[: int(img.shape[0] * r), : int(img.shape[1] * r)] = resized_img

    padded_img = padded_img.transpose(swap)
    padded_img = np.ascontiguousarray(padded_img, dtype=np.float32)
    return padded_img, r


def nms(boxes, iou_thr):
    order = np.argsort(-boxes[:, 4], kind="stable")
    keep = []
    for i in order:
        ok = True
        for k in keep:
            iw = min(boxes[i, 2], boxes[k, 2]) - max(boxes[i, 0], boxes[k, 0])
            ih = min(boxes[i, 3], boxes[k, 3]) - max(boxes[i, 1], boxes[k, 1])
            inter = max(0.0, iw) * max(0.0, ih)
            a = (boxes[i, 2] - boxes[i, 0]) * (boxes[i, 3] - boxes[i, 1])
            b = (boxes[k, 2] - boxes[k, 0]) * (boxes[k, 3] - boxes[k, 1])
            if inter > 0 and inter / (a + b - inter) > iou_thr:
                ok = False
                break
        if ok:
            keep.append(i)
    return boxes[keep]


tmp = Path(tempfile.mkdtemp())
src = sqlite3.connect(f"file:{USER_DATA / 'app.db'}?mode=ro", uri=True)
db = sqlite3.connect(tmp / "app.db")
src.backup(db)
src.close()

sess = ort.InferenceSession(str(MODEL), providers=["CPUExecutionProvider"])
name = sess.get_inputs()[0].name
(OUT / "panels").mkdir(parents=True, exist_ok=True)
for old in (OUT / "panels").glob("*.png"):  # a re-run replaces the set
    old.unlink()

windows = []
for series, ch, y0 in WINDOWS:
    (cid,) = db.execute(
        "select id from chapters where series_slug=? and chapter_number=?",
        (series, ch),
    ).fetchone()
    strip = ChapterImage(db, USER_DATA / "storage", cid)
    if y0 is None:
        y0 = 0  # the app's loop stops at the first window that reaches the image end
        while y0 + WIN_H < strip.height:
            y0 += STRIDE
    y1 = min(y0 + WIN_H, strip.height)
    file = f"{series}-ch{ch}-y{y0}.png"
    with strip.read_region((0, y0, strip.width, y1)) as crop:
        crop.save(OUT / "panels" / file, compress_level=9)
    strip.close()

    img = cv2.imread(str(OUT / "panels" / file))  # BGR, exactly what training read
    blob, r = preproc(img, INPUT)
    (out,) = sess.run(None, {name: blob[None]})
    p = out[0]
    score = p[:, 4] * p[:, 5]
    p, score = p[score >= CONF], score[score >= CONF]
    boxes = np.stack([(p[:, 0] - p[:, 2] / 2) / r, (p[:, 1] - p[:, 3] / 2) / r, (p[:, 0] + p[:, 2] / 2) / r, (p[:, 1] + p[:, 3] / 2) / r, score], 1)
    boxes = nms(boxes, NMS_IOU) if len(boxes) else boxes
    boxes = boxes[np.argsort(boxes[:, 1])] if len(boxes) else boxes
    windows.append({"file": file, "width": img.shape[1], "height": img.shape[0], "boxes": [[float(v) for v in b] for b in boxes]})
    print(file, f"{img.shape[1]}x{img.shape[0]}", len(boxes), "boxes")

(OUT / "panel-parity.json").write_text(json.dumps({"conf": CONF, "nmsIou": NMS_IOU, "inputSize": list(INPUT), "windows": windows}, indent=1))
shutil.rmtree(tmp)
