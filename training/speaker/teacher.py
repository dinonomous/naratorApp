"""MagiV2 as a TEACHER: run it over panel crops and keep its raw speaker evidence, per panel.

    python teacher.py --frames <dir with manifest.json + real/> --out teacher.json [--limit N]

MagiV2 (Sachdeva, Shin, Zisserman, "Tails Tell Tales", 2024) detects texts, characters (BODY boxes) and speech-bubble
tails, and scores text->character and text->tail links. Its licence allows personal, research, non-commercial use
only; anything else needs the author's written permission (docs/training/speaker-assignment.md). This script only
produces evidence: score_teacher.py measures it against the hand labels before anything is trained on it.

Per panel it writes texts / characters / tails (crop px, x1y1x2y2), `tc` text x character and `tt` text x tail
sigmoid scores, and `essential` (dialogue vs sound effect). Texts keep detection order: Magi's reading-order sort is
switched off so the score rows line up with `texts`.
"""
import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image

Image.MAX_IMAGE_PIXELS = None


def load(device: str):
    from transformers import AutoModel
    model = AutoModel.from_pretrained("ragavsachdeva/magiv2", trust_remote_code=True).to(device).eval()
    mod = sys.modules[type(model).__module__]
    mod.sort_text_boxes_in_reading_order = lambda texts, panels: list(range(len(texts)))  # keep rows = detection order
    got = {}
    for name in ("_get_text_character_affinity_matrices", "_get_text_tail_affinity_matrices", "_get_text_classification"):
        fn = getattr(model, name)
        def wrap(*a, _fn=fn, _name=name, **k):
            got[_name] = r = _fn(*a, **k)
            return r
        setattr(model, name, wrap)
    return model, got


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--frames", type=Path, required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--limit", type=int, default=0, help="keep N panels, spread evenly over the manifest (every series)")
    ap.add_argument("--batch", type=int, default=8)
    a = ap.parse_args()
    manifest = json.loads((a.frames / "manifest.json").read_text())
    if a.limit:
        manifest = manifest[:: max(1, len(manifest) // a.limit)][: a.limit]
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model, got = load(device)
    print(f"magiv2 on {device}, {len(manifest)} panels", flush=True)
    out, t0 = [], time.time()
    for i in range(0, len(manifest), a.batch):
        chunk = manifest[i : i + a.batch]
        # the model card's own reading: greyscale, then back to 3 channels (Magi was trained on black-and-white manga)
        imgs = [np.array(Image.open(a.frames / m["file"]).convert("L").convert("RGB")) for m in chunk]
        with torch.no_grad():
            res = model.predict_detections_and_associations(imgs)
        tc = got["_get_text_character_affinity_matrices"]
        tt = got["_get_text_tail_affinity_matrices"]
        ess = got["_get_text_classification"]
        for j, (m, r) in enumerate(zip(chunk, res)):
            assert len(r["texts"]) == tc[j].shape[0] == tt[j].shape[0], "score rows no longer line up with texts"
            out.append({
                "panel_id": m.get("panel_id"), "file": m["file"],
                "texts": r["texts"], "characters": r["characters"], "tails": r["tails"],
                "tc": tc[j].float().cpu().numpy().round(4).tolist(),
                "tt": tt[j].float().cpu().numpy().round(4).tolist(),
                "essential": torch.as_tensor(ess[j]).float().sigmoid().cpu().numpy().round(4).tolist(),
            })
        done = i + len(chunk)
        if done % 80 < a.batch or done == len(manifest):
            print(f"{done}/{len(manifest)}  {(time.time() - t0) / done:.2f} s/panel", flush=True)
    a.out.parent.mkdir(parents=True, exist_ok=True)
    a.out.write_text(json.dumps(out))
    print(f"wrote {a.out} ({len(out)} panels)")


if __name__ == "__main__":
    main()
