"""Tail teacher: MagiV2 (Sachdeva, Shin, Zisserman 2024) -> speech-bubble tail boxes (docs/training/tail-detection.md).

MagiV2 is used with its author's written permission (2026-10-14); its weights and code never ship. It is remote code
written for transformers 4.4x and fails to load under the 5.x this kit needs, so it runs in its OWN venv (system
torch, pinned transformers) as a subprocess: `ensure_env` builds it, `teacher_main` is what runs inside it.

Per image the RAW evidence is stored in data/tails/<stem>.json (texts, tails + detection score, text x tail scores),
so the keep rules in `finalize_tails` can be re-tuned without re-running the teacher. A tail is kept only when Magi
links it to a text that sits inside one of the bubble teacher's kept bubbles: a tail is only useful attached to a
bubble the student also learns.
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ENV_PKGS = ["einops", "pulp", "shapely", "networkx", "timm"]


def _inside(p, b) -> bool:
    return b[0] <= p[0] <= b[2] and b[1] <= p[1] <= b[3]


def finalize_tails(magi: dict, bubbles: list, t: dict) -> dict:
    """magi: raw teacher output for one image; bubbles: the kept bubble boxes. -> {tail, tail_ambiguous}.
    A tail counts when its best link goes to a text whose centre lies in a kept bubble and that link scores >= link_conf.
    Linked tails in [band_lo, keep_conf) are ambiguous (the build drops the image, like faces/bubbles)."""
    lo, keep, link = t["ambiguous_band"][0], t["keep_conf"], t["link_conf"]
    in_bubble = [any(_inside(((x[0] + x[2]) / 2, (x[1] + x[3]) / 2), b) for b in bubbles) for x in magi["texts"]]
    out = {"tail": [], "tail_ambiguous": []}
    for j, tail in enumerate(magi["tails"]):
        best = max((magi["tt"][i][j] for i in range(len(magi["texts"])) if in_bubble[i]), default=0.0)
        if best < link:
            continue
        if tail[4] >= keep:
            out["tail"].append(tail)
        elif tail[4] >= lo:
            out["tail_ambiguous"].append(tail)
    return out


# ---------- inside the Magi venv ----------

def teacher_main(items_path: str, out_dir: str, batch: int, detect_conf: float) -> None:
    import numpy as np
    import torch
    from PIL import Image
    from transformers import AutoModel

    Image.MAX_IMAGE_PIXELS = None
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    items = [it for it in json.loads(Path(items_path).read_text()) if not (out / f"{Path(it['path']).stem}.json").exists()]
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    model = AutoModel.from_pretrained("ragavsachdeva/magiv2", trust_remote_code=True).to(dev).eval()
    sys.modules[type(model).__module__].sort_text_boxes_in_reading_order = lambda texts, panels: list(range(len(texts)))
    got = {}

    def capture(obj, name):
        fn = getattr(obj, name)
        def wrap(*a, **k):
            got[name] = r = fn(*a, **k)
            return r
        setattr(obj, name, wrap)

    capture(model, "_get_predicted_bboxes_and_classes")
    capture(model, "_get_text_tail_affinity_matrices")
    capture(model.processor, "_get_indices_of_tails_to_keep")
    print(f"magiv2 on {dev}: {len(items)} images to label", flush=True)
    t0 = time.time()
    for i in range(0, len(items), batch):
        chunk = items[i:i + batch]
        # greyscale, as the model card reads pages: Magi was trained on black-and-white manga
        imgs = [np.array(Image.open(it["path"]).convert("L").convert("RGB")) for it in chunk]
        with torch.no_grad():
            res = model.predict_detections_and_associations(imgs, tail_detection_threshold=detect_conf)
        scores = got["_get_predicted_bboxes_and_classes"][0].max(-1).values.sigmoid()
        idx, tt = got["_get_indices_of_tails_to_keep"], got["_get_text_tail_affinity_matrices"]
        for k, (it, r) in enumerate(zip(chunk, res)):
            s = scores[k][torch.as_tensor(idx[k], dtype=torch.long)].tolist() if len(idx[k]) else []
            assert len(s) == len(r["tails"]) and tuple(tt[k].shape) == (len(r["texts"]), len(r["tails"])), "Magi internals moved"
            rec = {"w": imgs[k].shape[1], "h": imgs[k].shape[0], "texts": [[round(v, 1) for v in b] for b in r["texts"]],
                   "tails": [[*[round(v, 1) for v in b], round(sc, 4)] for b, sc in zip(r["tails"], s)],
                   "tt": [[round(v, 4) for v in row] for row in tt[k].float().cpu().tolist()]}
            (out / f"{Path(it['path']).stem}.json").write_text(json.dumps(rec))
        done = i + len(chunk)
        if done % 400 < batch:
            print(f"tails {done}/{len(items)}  {(time.time() - t0) / done:.2f}s/img", flush=True)


# ---------- driven from the main kit ----------

def ensure_env(cfg: dict, scratch: Path) -> str:
    """A venv that sees the system torch but has its own transformers. FB_MAGI_PYTHON overrides (local runs)."""
    if os.environ.get("FB_MAGI_PYTHON"):
        return os.environ["FB_MAGI_PYTHON"]
    env = scratch / "magi_env"
    py = env / "bin" / "python"
    if not py.exists():
        import importlib.metadata as md
        cons = scratch / "magi_constraints.txt"
        cons.write_text("".join(f"{p}=={md.version(p)}\n" for p in ("torch", "torchvision", "numpy")))
        pkgs = [f"transformers=={cfg['teachers']['tail']['transformers']}", *ENV_PKGS, "-c", str(cons)]
        if subprocess.run([sys.executable, "-m", "venv", "--system-site-packages", str(env)]).returncode == 0:
            subprocess.check_call([str(py), "-m", "pip", "install", "-q", *pkgs])
        else:  # an image without ensurepip: a pip-less venv, filled by the system pip
            subprocess.check_call([sys.executable, "-m", "venv", "--system-site-packages", "--without-pip", "--clear", str(env)])
            subprocess.check_call([sys.executable, "-m", "pip", "--python", str(py), "install", "-q", *pkgs])
    return str(py)


def run(cfg: dict, items: list[dict], data: Path, scratch: Path, budget_h: float) -> dict:
    """Label every item's tails (resumable), then report what the keep rules make of them."""
    t = cfg["teachers"]["tail"]
    tails_dir = data / "tails"
    py = ensure_env(cfg, scratch)
    ip = scratch / "tail_items.json"
    ip.write_text(json.dumps([{"path": it["path"]} for it in items]))
    kit = Path(__file__).resolve().parents[1]
    subprocess.run([py, "-m", "src.tails", str(ip), str(tails_dir), str(t["batch"]), str(t["detect_conf"])],
                   cwd=kit, check=True, timeout=budget_h * 3600)
    rep = {"images": 0, "tails_kept": 0, "tails_ambiguous": 0, "images_with_tail": 0, "real_bubbles": 0, "real_tails": 0}
    for it in items:
        stem = Path(it["path"]).stem
        lp, tp = data / "labels" / f"{stem}.json", tails_dir / f"{stem}.json"
        if not (lp.exists() and tp.exists()):
            continue
        lab = json.loads(lp.read_text())
        f = finalize_tails(json.loads(tp.read_text()), lab.get("bubble", []), t)
        rep["images"] += 1
        rep["tails_kept"] += len(f["tail"])
        rep["tails_ambiguous"] += len(f["tail_ambiguous"])
        rep["images_with_tail"] += bool(f["tail"])
        if it["source"] == "real":
            rep["real_bubbles"] += len(lab.get("bubble", []))
            rep["real_tails"] += len(f["tail"])
    return rep


def qa_sheets(items: list[dict], data: Path, out: Path, t: dict, n: int, per_sheet: int = 12) -> int:
    """Contact sheets of app panels: bubbles blue, kept tails red, ambiguous tails yellow. For the step 3 review."""
    import random
    from PIL import Image, ImageDraw

    real = [it for it in items if it["source"] == "real" and (data / "tails" / f"{Path(it['path']).stem}.json").exists()]
    random.Random(5).shuffle(real)
    real = real[:n]
    out.mkdir(parents=True, exist_ok=True)
    cell_w, cell_h, cols = 360, 540, 4
    for s in range(0, len(real), per_sheet):
        group = real[s:s + per_sheet]
        sheet = Image.new("RGB", (cols * cell_w, -(-len(group) // cols) * cell_h), "white")
        for k, it in enumerate(group):
            stem = Path(it["path"]).stem
            lab = json.loads((data / "labels" / f"{stem}.json").read_text())
            f = finalize_tails(json.loads((data / "tails" / f"{stem}.json").read_text()), lab.get("bubble", []), t)
            im = Image.open(it["path"]).convert("RGB")
            d = ImageDraw.Draw(im)
            lw = max(2, im.width // 200)
            for b in lab.get("bubble", []):
                d.rectangle(b[:4], outline=(40, 90, 255), width=lw)
            for b in f["tail_ambiguous"]:
                d.rectangle(b[:4], outline=(255, 200, 0), width=lw * 2)
            for b in f["tail"]:
                d.rectangle(b[:4], outline=(255, 0, 0), width=lw * 2)
            im.thumbnail((cell_w - 8, cell_h - 24))
            x, y = (k % cols) * cell_w, (k // cols) * cell_h
            sheet.paste(im, (x + 4, y + 20))
            ImageDraw.Draw(sheet).text((x + 4, y + 4), stem[:40], fill="black")
        sheet.save(out / f"tails_{s // per_sheet:02d}.jpg", quality=80)
    return len(real)


if __name__ == "__main__":
    if len(sys.argv) == 5:  # inside the Magi venv: python -m src.tails <items.json> <out_dir> <batch> <detect_conf>
        teacher_main(sys.argv[1], sys.argv[2], int(sys.argv[3]), float(sys.argv[4]))
        sys.exit()
    # offline self-check of the keep rule
    t = {"ambiguous_band": [0.2, 0.34], "keep_conf": 0.34, "link_conf": 0.3}
    magi = {"texts": [[10, 10, 20, 20], [200, 200, 210, 210]],
            "tails": [[20, 20, 30, 40, 0.9], [210, 210, 220, 230, 0.9], [20, 20, 25, 30, 0.25], [0, 0, 5, 5, 0.9]],
            "tt": [[0.8, 0.0, 0.6, 0.1], [0.0, 0.9, 0.0, 0.0]]}
    f = finalize_tails(magi, [[0, 0, 50, 50, 0.9]], t)
    assert f["tail"] == [magi["tails"][0]], f            # text 1 lies in no bubble -> its tail is dropped; tail 4 unlinked
    assert f["tail_ambiguous"] == [magi["tails"][2]], f  # linked, score in the band
    assert finalize_tails(magi, [], t) == {"tail": [], "tail_ambiguous": []}
    print("tails self-check ok")
