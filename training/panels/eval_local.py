"""Panel models on the held-out test windows (config.yaml golden `test` chapters), locally on CPU (inference only).

    ../.venv/bin/python eval_local.py <model.onnx> [<other.onnx> ...] [--data datasets/panels_v3]

Per model and per series: labelled panels found (a box at IoU >= 0.5), extra boxes, at the app's settings
(conf 0.5, NMS 0.7), the same yardstick as v2's "92 % of labelled panels found" (docs/training/panels.md).
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

import cv2
import numpy as np
import onnxruntime as ort


KIT = Path(__file__).resolve().parent
INPUT = (1280, 256)


# preproc and nms: copied from parity_fixture.py, which copies the dev DB when imported.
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


def iou(a, b) -> float:
    i = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i
    return i / u if u > 0 else 0.0


def detect(sess, img, conf=0.5, nms_iou=0.7) -> np.ndarray:
    x, r = preproc(img, INPUT)
    out = sess.run(None, {sess.get_inputs()[0].name: x[None]})[0][0]
    s = out[:, 4] * out[:, 5]
    o = out[s >= conf]
    if not len(o):
        return np.zeros((0, 5))
    b = np.stack([o[:, 0] - o[:, 2] / 2, o[:, 1] - o[:, 3] / 2, o[:, 0] + o[:, 2] / 2, o[:, 1] + o[:, 3] / 2], 1) / r
    return nms(np.concatenate([b, s[s >= conf][:, None]], 1), nms_iou)


def main() -> None:
    args = sys.argv[1:]
    data = Path(args[args.index("--data") + 1]) if "--data" in args else KIT / "datasets" / "panels_v3"
    models = [a for a in args if a.endswith(".onnx")]
    coco = json.loads((data / "coco_test.json").read_text())
    gt = defaultdict(list)
    for a in coco["annotations"]:
        x, y, w, h = a["bbox"]
        gt[a["image_id"]].append([x, y, x + w, y + h])
    for m in models:
        sess = ort.InferenceSession(m, providers=["CPUExecutionProvider"])
        tot = defaultdict(lambda: [0, 0, 0])  # labels, found, extra boxes
        for im in coco["images"]:
            series = im["file_name"].split("_ch")[0]
            boxes = detect(sess, cv2.imread(str(data / "test" / "images" / im["file_name"])))
            labels = gt[im["id"]]
            used = set()
            for g in labels:
                hit = max(range(len(boxes)), key=lambda k: iou(boxes[k], g), default=None)
                if hit is not None and hit not in used and iou(boxes[hit], g) >= 0.5:
                    used.add(hit)
            for key in (series, "ALL"):
                t = tot[key]
                t[0] += len(labels)
                t[1] += len(used)
                t[2] += len(boxes) - len(used)
        print(f"\n{m}")
        for k, (n, f, e) in sorted(tot.items(), key=lambda kv: kv[0] == "ALL"):
            print(f"  {k:34} found {f:4}/{n:<4} {f / max(n, 1):6.1%}   extra boxes {e}")


if __name__ == "__main__":
    main()
