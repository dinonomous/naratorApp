"""Model vs today's rule, on the held-out test panels, against the hand frames. Runs locally on CPU (inference only).

    python eval_local.py out/<run>/out/frame_detector.onnx [datasets/frames_v1]

The model's frame = its single most confident box (obj x cls), mapped back to panel px. The rule's frame =
`auto_trim_bbox` (castId's framing.ts), when the panel has one. Both are scored by IoU with the hand frame.
"""
import json
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
import yaml
from PIL import Image

KIT = Path(__file__).resolve().parent


def iou(a, b) -> float:
    i = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    u = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i
    return i / u if u > 0 else 0.0


def predict(sess, path: Path, hw) -> tuple[list, float]:
    """YOLOX's own eval preprocessing: keep ratio, top-left pad 114, BGR 0-255. Returns the box in image px."""
    im = Image.open(path).convert("RGB")
    r = min(hw[0] / im.height, hw[1] / im.width)
    small = im.resize((round(im.width * r), round(im.height * r)), Image.BILINEAR)
    canvas = np.full((hw[0], hw[1], 3), 114, np.uint8)
    canvas[: small.height, : small.width] = np.asarray(small)[:, :, ::-1]
    x = canvas.transpose(2, 0, 1)[None].astype(np.float32)
    out = sess.run(None, {sess.get_inputs()[0].name: x})[0][0]
    k = int(np.argmax(out[:, 4] * out[:, 5]))
    cx, cy, w, h = out[k, :4] / r
    return [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], float(out[k, 4] * out[k, 5])


PRESETS = [16 / 9, 4 / 5, 1.0, 9 / 16]  # main/features/cast/framingPresets.ts


def snap(box, w, h):
    """The nearest preset ratio (in log space), same centre and area, shrunk to fit and slid inside the panel."""
    bw, bh = box[2] - box[0], box[3] - box[1]
    if bw <= 0 or bh <= 0:
        return box
    r = min(PRESETS, key=lambda p: abs(np.log(p) - np.log(bw / bh)))
    area = bw * bh
    nw, nh = (area * r) ** 0.5, (area / r) ** 0.5
    k = min(1.0, w / nw, h / nh)
    nw, nh = nw * k, nh * k
    cx, cy = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    x1 = min(max(0, cx - nw / 2), w - nw)
    y1 = min(max(0, cy - nh / 2), h - nh)
    return [x1, y1, x1 + nw, y1 + nh]


def summary(name: str, v: list) -> str:
    v = np.array(v)
    return f"{name:28} n={len(v):4}  median IoU {np.median(v):.3f}  IoU>=0.7 {np.mean(v >= 0.7):5.1%}  IoU>=0.85 {np.mean(v >= 0.85):5.1%}  mean {v.mean():.3f}"


def main() -> None:
    onnx = sys.argv[1]
    data = Path(sys.argv[2]) if len(sys.argv) > 2 else KIT / "datasets" / "frames_v1"
    hw = yaml.safe_load((KIT / "config.yaml").read_text())["yolox"]["input"]
    sess = ort.InferenceSession(onnx, providers=["CPUExecutionProvider"])
    rows = json.loads((data / "test_panels.json").read_text())
    model, rule, both_m, both_r, by = [], [], [], [], {}
    snapped, both_s, hand_preset = [], [], 0
    for r in rows:
        p = data / "test" / "images" / r["file"]
        k = Image.open(p).width / r["w"]  # stored image px per panel px
        box, _ = predict(sess, p, hw)
        box = [v / k for v in box]
        m = iou(box, r["hand"])
        model.append(m)
        snapped.append(iou(snap(box, r["w"], r["h"]), r["hand"]))
        hw_, hh_ = r["hand"][2] - r["hand"][0], r["hand"][3] - r["hand"][1]
        hand_preset += min(abs(np.log(p) - np.log(hw_ / hh_)) for p in PRESETS) < 0.02
        series = r["file"].split("__")[0]
        by.setdefault(series, {"model": [], "rule": []})["model"].append(m)
        if r["auto"]:
            a = iou(r["auto"], r["hand"])
            rule.append(a)
            both_m.append(m)
            both_s.append(snapped[-1])
            both_r.append(a)
            by[series]["rule"].append(a)
    print(summary("model, all test panels", model))
    print(summary("model snapped to presets", snapped))
    print(f"hand frames at a preset ratio: {hand_preset}/{len(rows)}")
    if rule:
        print(summary("model, panels with a rule frame", both_m))
        print(summary("  same, snapped to presets", both_s))
        print(summary("rule (auto_trim_bbox)", both_r))
    for s, d in by.items():
        print(f"  {s}")
        print("  " + summary("model", d["model"]))
        if d["rule"]:
            print("  " + summary("rule", d["rule"]))


if __name__ == "__main__":
    main()
