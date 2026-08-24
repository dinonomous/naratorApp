"""One-time .pt -> .onnx export for the anime face detector.

Ultralytics/torch are the ONLY way to read a YOLO .pt checkpoint, so this one
step can't be plain Node. It is an offline developer step, not a sidecar: it
runs once, writes resources/models/anime-face-detector.onnx, and nothing at app
runtime ever imports Python again.

    python3 -m venv ~/.cache/yolo-export-venv
    ~/.cache/yolo-export-venv/bin/pip install \
        --index-url https://download.pytorch.org/whl/cpu torch torchvision
    ~/.cache/yolo-export-venv/bin/pip install ultralytics onnx onnxslim
    ~/.cache/yolo-export-venv/bin/python exportDetector.py ~/Downloads/yolov8x6_animeface.pt

The CPU-only torch index is not optional in practice: the default index pulls
~2.5GB of CUDA wheels, which an ONNX *export* never uses, and which blew the
disk quota on /tmp here. Not ~3.10 either — ultralytics has no wheels for the
3.14 that's on PATH on this machine.

Note: ultralytics is AGPL-3.0, and so is Fuyucchi/yolov8_animeface. That's fine
for a venv that only ever runs on a dev machine, but the *weights* landing in
resources/models/ means the packaged app would redistribute an AGPL model —
decide that before shipping (see PLAN.md open question 5).
"""
import shutil
import sys
from pathlib import Path

from ultralytics import YOLO

# Must match config.js faceDetectorInputSize. yolov8x6 is a P6 model trained at
# 1280; exporting at 640 silently halves its small-face recall.
IMGSZ = 1280

DEST = Path(__file__).resolve().parent.parent / "resources" / "models" / "anime-face-detector.onnx"


def main(pt_path: str) -> None:
    src = Path(pt_path).expanduser()
    if not src.exists():
        sys.exit(f"checkpoint not found: {src}")

    # opset 12 + no dynamic axes: fixed [1,3,1280,1280] in, [1,5,N] out — the
    # single-class head geometry.js::decodeYoloOutput already expects.
    out = YOLO(str(src)).export(format="onnx", imgsz=IMGSZ, opset=12, simplify=True, dynamic=False)

    DEST.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(out), DEST)
    print(f"exported -> {DEST} ({DEST.stat().st_size} bytes)")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else str(Path.home() / "Downloads" / "yolov8x6_animeface.pt"))
