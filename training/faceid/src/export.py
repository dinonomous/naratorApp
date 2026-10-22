"""Trained weights -> candidate ONNX files (one per blend with the stock weights), stamped and scored.

    training/.venv/bin/python -m src.export --stock <dir>     # from training/faceid: the stock model through this
                                                              # exact export, to prove it reproduces the shipped file
    training/.venv/bin/python -m src.export --fp16 <in.onnx> <out.onnx>   # half-precision weights, same contract
    training/.venv/bin/python -m src.export --int8 <in.onnx> <out.onnx>   # 8-bit weights (dynamic quantisation)
"""
import hashlib
import json
import sys
import time
from pathlib import Path

import torch

from .common import log
from .model import load_encoder


class Embeds(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, pixel_values):
        return self.model(pixel_values=pixel_values).image_embeds


def to_onnx(model, path: Path, cfg: dict, note: str) -> str:
    """vision_model.onnx's contract: `pixel_values` [batch,3,224,224] -> `image_embeds` [batch,512]."""
    import onnx

    path.parent.mkdir(parents=True, exist_ok=True)
    model = model.cpu().eval().float()
    torch.onnx.export(Embeds(model), torch.zeros(1, 3, 224, 224), str(path), input_names=["pixel_values"], output_names=["image_embeds"],
                      dynamic_axes={"pixel_values": {0: "batch_size"}, "image_embeds": {0: "batch_size"}}, opset_version=cfg["export"]["opset"], dynamo=False)
    m = onnx.load(str(path))
    for k, v in {"author": cfg["owner"], "license": "Proprietary - see MODEL-LICENSE.txt", "version": f"face-embed-{time.strftime('%Y-%m-%d')}",
                 "framework": f"{cfg['base_model']} (MIT), fine-tuned", "data": note}.items():
        m.metadata_props.add(key=k, value=v)
    onnx.save(m, str(path))
    return hashlib.sha256(path.read_bytes()).hexdigest()


def export_blends(cfg: dict, parts: dict, out: Path) -> None:
    from .data import Faces, describe, eval_transform, loader
    from .model import embed, metrics

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    trained = torch.load(out / "best.pt", map_location="cpu")
    model = load_encoder(cfg)
    stock = {k: v.clone() for k, v in model.state_dict().items() if k in trained}
    sets = {name: loader(Faces(parts[name], eval_transform()), cfg) for name in ("val", "test")}
    report = {"data": describe(parts), "history": json.loads((out / "history.json").read_text()), "blends": {}}
    for blend in [0.0, *cfg["export"]["blends"]]:
        model.load_state_dict({k: stock[k] + blend * (trained[k] - stock[k]) for k in trained}, strict=False)
        model.to(device)
        row = {name: metrics(*embed(model, dl, device)) for name, dl in sets.items()}
        if blend:
            row["sha256"] = to_onnx(model, out / f"blend-{blend}" / "vision_model.onnx", cfg, report["data"])
        report["blends"][str(blend)] = row
        log(f"blend {blend}: {row}")
    (out / "report.json").write_text(json.dumps(report, indent=1))


def to_fp16(src: Path, dst: Path) -> str:
    """Weights and maths in 16-bit floats; `pixel_values` and `image_embeds` stay float32, so the app's
    preprocessing and vector code are untouched. Normalisation and softmax stay float32 where the converter
    judges 16 bits unsafe (its default block list)."""
    import onnx
    from onnxruntime.transformers import float16  # onnxconverter-common's copy leaves the patch Conv half-cast

    dst.parent.mkdir(parents=True, exist_ok=True)
    m = float16.convert_float_to_float16(onnx.load(str(src)), keep_io_types=True)
    m.metadata_props.add(key="precision", value="fp16 (weights and activations), fp32 inputs and outputs")
    onnx.save(m, str(dst))
    return hashlib.sha256(dst.read_bytes()).hexdigest()


def to_int8(src: Path, dst: Path) -> str:
    """Weights of the MatMul/Gemm layers stored as 8-bit integers, activations quantised on the fly at run time.
    Inputs and outputs stay float32. No calibration set needed (dynamic quantisation)."""
    from onnxruntime.quantization import QuantType, quantize_dynamic

    dst.parent.mkdir(parents=True, exist_ok=True)
    quantize_dynamic(str(src), str(dst), weight_type=QuantType.QInt8, per_channel=True)
    return hashlib.sha256(dst.read_bytes()).hexdigest()


if __name__ == "__main__":
    from .common import load_config

    if sys.argv[1] in ("--fp16", "--int8"):
        print((to_fp16 if sys.argv[1] == "--fp16" else to_int8)(Path(sys.argv[2]), Path(sys.argv[3])))
        sys.exit()
    assert sys.argv[1] == "--stock", __doc__
    cfg = load_config()
    print(to_onnx(load_encoder(cfg), Path(sys.argv[2]) / "vision_model.onnx", cfg, "stock weights, no training"))
