"""fp32 frame model -> int8 (static QDQ, per-channel), with the whole YOLOX head kept fp32. Runs locally on CPU.

    python quantize.py out/<run>/out/frame_detector.onnx [datasets/frames_v2]

Writes frame_detector_int8.onnx beside the input and scores both on the test split (same yardstick as eval_local.py).
The head stays fp32 because its output concatenates 0-1 scores with raw box offsets in one tensor: one int8 scale
cannot hold both, and quantizing it turned every box to garbage (IoU 0 on all 242 test panels). The int8 graph is
for the CPU provider only: on WebGPU its QDQ ops ran ~800 ms a panel against 45 ms for fp32 (docs/training/framing.md).
"""
import json
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import onnx
import onnxruntime as ort
from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
from onnxruntime.quantization.shape_inference import quant_pre_process
from PIL import Image

HW = (960, 640)  # config.yaml yolox.input
CALIBRATION = 64  # val images


def tensor(path: Path) -> tuple[np.ndarray, float]:
    """The app's preprocessing (shared/media/rawImage.ts yoloxTensor): cv2 INTER_LINEAR, top-left pad 114, BGR 0-255."""
    rgb = np.asarray(Image.open(path).convert("RGB"))
    h, w = rgb.shape[:2]
    r = min(HW[0] / h, HW[1] / w)
    small = cv2.resize(rgb, (round(w * r), round(h * r)), interpolation=cv2.INTER_LINEAR)
    canvas = np.full((HW[0], HW[1], 3), 114, np.uint8)
    canvas[: small.shape[0], : small.shape[1]] = small[:, :, ::-1]
    return canvas.transpose(2, 0, 1)[None].astype(np.float32), r


class Calibration(CalibrationDataReader):
    def __init__(self, folder: Path):
        self.files = iter(sorted(folder.glob("*.jpg"))[:CALIBRATION])

    def get_next(self):
        f = next(self.files, None)
        return None if f is None else {"images": tensor(f)[0]}


def iou(a, b) -> float:
    i = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i)


def score(model: Path, data: Path) -> str:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 8
    sess = ort.InferenceSession(str(model), opts, providers=["CPUExecutionProvider"])
    coco = json.loads((data / "coco_test.json").read_text())
    v, spent = [], 0.0
    for im, an in zip(coco["images"], coco["annotations"]):
        x, r = tensor(data / "test" / "images" / im["file_name"])
        t = time.perf_counter()
        out = sess.run(None, {"images": x})[0][0]
        spent += time.perf_counter() - t
        k = int(np.argmax(out[:, 4] * out[:, 5]))
        cx, cy, w, h = out[k, :4] / r
        bx, by, bw, bh = an["bbox"]
        v.append(iou([cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2], [bx, by, bx + bw, by + bh]))
    v = np.array(v)
    return (f"{model.name}: {spent / len(v) * 1000:.0f} ms/panel (CPU, 8 threads), median IoU {np.median(v):.3f}, "
            f">=0.85 {np.mean(v >= .85) * 100:.1f}%, >=0.95 {np.mean(v >= .95) * 100:.1f}%, {model.stat().st_size / 1e6:.1f} MB")


def main() -> None:
    src = Path(sys.argv[1])
    data = Path(sys.argv[2] if len(sys.argv) > 2 else "datasets/frames_v2")
    pre = src.with_name("frame_detector_pre.onnx")
    dst = src.with_name("frame_detector_int8.onnx")
    quant_pre_process(str(src), str(pre))
    head = [n.name for n in onnx.load(str(pre)).graph.node if n.name.startswith("/head/")]
    quantize_static(str(pre), str(dst), Calibration(data / "val" / "images"), quant_format=QuantFormat.QDQ,
                    activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8, per_channel=True, nodes_to_exclude=head)
    pre.unlink()
    print(score(src, data))
    print(score(dst, data))


if __name__ == "__main__":
    main()
