"""Stamp the final ONNX (owner, licence, contract, provenance), hash it, write model_card.md."""
import hashlib
import json
import time
from pathlib import Path


def stamp(onnx_path: Path, out_path: Path, cfg: dict, contract: dict, framework: str, data_note: str) -> str:
    import onnx
    m = onnx.load(str(onnx_path))
    drop = {"author", "license", "licence", "description", "doc_string"}
    keep = [p for p in m.metadata_props if p.key.lower() not in drop]
    del m.metadata_props[:]
    for p in keep:
        m.metadata_props.add(key=p.key, value=p.value)
    meta = {
        "author": cfg["owner"], "license": "Proprietary - see MODEL-LICENSE.txt",
        "version": f"facebubble-{time.strftime('%Y-%m-%d')}", "classes": json.dumps(cfg["classes"]),
        "input_contract": json.dumps(contract), "framework": framework,
        "teachers": "faces: Fuyucchi/yolov8_animeface (AGPL-3.0) pseudo-labels; bubbles: ogkalu/comic-text-and-bubble-detector (Apache-2.0)",
        "data": data_note,
    }
    for k, v in meta.items():
        m.metadata_props.add(key=k, value=v)
    onnx.save(m, str(out_path))
    return hashlib.sha256(out_path.read_bytes()).hexdigest()


def model_card(path: Path, sha: str, cfg: dict, contract: dict, teacher_report: dict, eval_report: dict, latency: dict, extra: str = "") -> None:
    rows = "\n".join(
        f"| {c} | {v['precision']:.3f} | {v['recall']:.3f} | {v['threshold']} | {v['gate']['precision']}/{v['gate']['recall']} | {'PASS' if v['pass'] else 'FAIL'} |"
        for c, v in eval_report["classes"].items())
    path.write_text(f"""# facebubble model card

- owner: {cfg['owner']} (proprietary, see MODEL-LICENSE.txt)
- sha256: `{sha}`
- classes: {cfg['classes']}
- input contract: `{json.dumps(contract)}`
- teacher report: `{json.dumps(teacher_report)}`
- face boxes are enlarged by `face_expand` {cfg['teachers']['face_expand']} (hair/head); the app's own faceMargin applies on top

## Gates (held-out test chapters, vs teacher labels, IoU 0.5)

| class | precision | recall | threshold | gate P/R | |
|---|---|---|---|---|---|
{rows}

## Latency (CPU, {cfg['eval']['ort_threads']} threads, preprocessing included)

`{json.dumps(latency)}`

{extra}
""")
