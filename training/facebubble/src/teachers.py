"""Teachers -> pseudo-labels.

faces   <- Fuyucchi yolov8x6_animeface (AGPL; only ever used to label), multi-size + flip TTA, fused with WBF
bubbles <- ogkalu RT-DETR-v2 (Apache-2.0), flip TTA, vertical tiling for tall panels, fused with WBF

Per image we store the RAW fused boxes (score >= skip_box_thr) so keep_conf can be re-tuned afterwards
without re-running a teacher; `finalize` derives face/bubble/text_free/ambiguous/dropped from them.
"""
import json
import time
from pathlib import Path

import numpy as np
from PIL import Image

from .common import iou, log, nms

Image.MAX_IMAGE_PIXELS = None
CLASSES = ["face", "bubble", "text_free"]


# ---------- fusion helpers (pure) ----------

def wbf(per_pass: list[list[list]], w: int, h: int, wcfg: dict, n_classes: int = 1) -> list[list]:
    """per_pass: one list per pass of [x1,y1,x2,y2,score,cls] in px. Returns fused [x1,y1,x2,y2,score,cls]."""
    from ensemble_boxes import weighted_boxes_fusion

    norm = lambda b: [min(max(b[0] / w, 0), 1), min(max(b[1] / h, 0), 1), min(max(b[2] / w, 0), 1), min(max(b[3] / h, 0), 1)]
    bl, sl, ll = [], [], []
    for boxes in per_pass:
        bl.append([norm(b) for b in boxes] or np.zeros((0, 4)))
        sl.append([b[4] for b in boxes])
        ll.append([b[5] for b in boxes])
    b, s, l = weighted_boxes_fusion(bl, sl, ll, iou_thr=wcfg["iou_thr"], skip_box_thr=wcfg["skip_box_thr"], conf_type=wcfg["conf_type"])
    return [[x1 * w, y1 * h, x2 * w, y2 * h, float(sc), int(c)] for (x1, y1, x2, y2), sc, c in zip(b, s, l)]


def finalize(raw: dict, keep_conf: float, band_lo: float, classes=CLASSES) -> dict:
    """raw: {cls: [[x1,y1,x2,y2,s]]} -> kept boxes, ambiguous boxes (band_lo <= s < keep_conf), dropped flag."""
    out = {"ambiguous": []}
    for c in CLASSES:
        out[c] = [b for b in raw.get(c, []) if b[4] >= keep_conf]
        if c in classes:  # text_free is excluded: its mid-score hits are signatures/watermarks, not real doubt
            out["ambiguous"] += [[*b, c] for b in raw.get(c, []) if band_lo <= b[4] < keep_conf]
    out["dropped"] = "ambiguous" if out["ambiguous"] else None
    return out


def merge_tiles(boxes: list[list], th: int, tops: list[int], H: int, edge: int = 4) -> list[list]:
    """boxes: [x1,y1,x2,y2,s,cls,tile_idx] in image px. Drop boxes touching an inner tile edge when a
    non-touching box of the same class already covers >=50% of them; then per-class NMS 0.5."""
    def touches(b):
        top, bot = tops[b[6]], min(tops[b[6]] + th, H)
        return (top > 0 and b[1] - top < edge) or (bot < H and bot - b[3] < edge)

    full = [b for b in boxes if not touches(b)]
    keep = list(full)
    for b in boxes:
        if not touches(b):
            continue
        area = (b[2] - b[0]) * (b[3] - b[1])
        covered = any(
            f[5] == b[5] and area > 0 and
            max(0, min(f[2], b[2]) - max(f[0], b[0])) * max(0, min(f[3], b[3]) - max(f[1], b[1])) / area >= 0.5
            for f in full
        )
        if not covered:
            keep.append(b)
    out = []
    for c in {b[5] for b in keep}:
        out += nms([b for b in keep if b[5] == c], 0.5)
    return [b[:6] for b in out]


# ---------- the teachers ----------

class Teachers:
    def __init__(self, cfg: dict, face_passes: list | None = None):
        import torch
        from huggingface_hub import hf_hub_download
        from transformers import AutoImageProcessor, RTDetrV2ForObjectDetection
        from ultralytics import YOLO

        self.cfg, t = cfg, cfg["teachers"]
        self.dev = "cuda" if torch.cuda.is_available() else "cpu"
        self.face_passes = face_passes or t["face"]["passes"]
        self.face = YOLO(hf_hub_download(t["face"]["repo"], t["face"]["file"]))
        self.proc = AutoImageProcessor.from_pretrained(t["bubble"]["repo"])
        self.bub = RTDetrV2ForObjectDetection.from_pretrained(t["bubble"]["repo"]).to(self.dev).eval()
        self.id2label = {int(k): v for k, v in self.bub.config.id2label.items()}
        self.torch = torch

    # faces: [[x1,y1,x2,y2,s,0]] fused + the app-view boxes (pass 0, conf>=0.5, i.e. castConfig)
    def faces(self, im: Image.Image) -> tuple[list, list]:
        t = self.cfg["teachers"]["face"]
        bgr = np.asarray(im)[:, :, ::-1].copy()
        w, h = im.size
        passes, app = [], []
        for k, (sz, flip) in enumerate(self.face_passes):
            src = bgr[:, ::-1].copy() if flip else bgr
            r = self.face.predict(src, imgsz=sz, conf=t["pass_conf"], iou=t["pass_iou"], verbose=False, device=self.dev)[0]
            bx = []
            for (x1, y1, x2, y2), s in zip(r.boxes.xyxy.tolist(), r.boxes.conf.tolist()):
                if flip:
                    x1, x2 = w - x2, w - x1
                bx.append([x1, y1, x2, y2, s, 0])
            passes.append(bx)
            if k == 0:
                app = [b[:5] for b in bx if b[4] >= 0.5]
        return [b[:5] for b in wbf(passes, w, h, self.cfg["teachers"]["wbf"])], app

    def _bubble_pass(self, im: Image.Image) -> list[list]:
        """One RT-DETR forward on a PIL image -> [x1,y1,x2,y2,s,cls] (cls 0 bubble, 1 text_free), text_bubble dropped."""
        t = self.cfg["teachers"]["bubble"]
        inp = self.proc(images=im, return_tensors="pt").to(self.dev)
        with self.torch.no_grad():
            out = self.bub(**inp)
        r = self.proc.post_process_object_detection(out, threshold=t["pass_conf"], target_sizes=[(im.height, im.width)])[0]
        res = []
        for box, s, lab in zip(r["boxes"].tolist(), r["scores"].tolist(), r["labels"].tolist()):
            name = t["keep_labels"].get(self.id2label[lab])
            if name:
                res.append([*box, s, 0 if name == "bubble" else 1])
        return res

    def bubbles(self, im: Image.Image) -> list[list]:
        t = self.cfg["teachers"]["bubble"]
        w, h = im.size
        if h > t["tall_ratio"] * w:
            th = int(t["tile_h_over_w"] * w)
            step = max(1, int(th * (1 - t["tile_overlap"])))
            tops = list(range(0, max(1, h - th) + step, step))
            tops = [min(tp, max(0, h - th)) for tp in tops]
            tops = sorted(set(tops))
        else:
            th, tops = h, [0]
        passes = []
        for flip in ([False, True] if t["flip_tta"] else [False]):
            allb = []
            for i, tp in enumerate(tops):
                tile = im.crop((0, tp, w, min(h, tp + th)))
                if flip:
                    tile = tile.transpose(Image.FLIP_LEFT_RIGHT)
                for x1, y1, x2, y2, s, c in self._bubble_pass(tile):
                    if flip:
                        x1, x2 = w - x2, w - x1
                    allb.append([x1, y1 + tp, x2, y2 + tp, s, c, i])
            passes.append(merge_tiles(allb, th, tops, h) if len(tops) > 1 else [b[:6] for b in allb])
        return wbf(passes, w, h, self.cfg["teachers"]["wbf"], 2)

    def label(self, path: Path) -> dict:
        im = Image.open(path).convert("RGB")
        w, h = im.size
        face, app = self.faces(im)
        raw = {"face": [b for b in face], "bubble": [], "text_free": []}
        for x1, y1, x2, y2, s, c in self.bubbles(im):
            raw["bubble" if c == 0 else "text_free"].append([x1, y1, x2, y2, s])
        return {"w": w, "h": h, "raw": raw, "app_face": app}


# ---------- batch driver ----------

def _retention(labels: list[dict], keep_conf: float) -> float:
    tot = hit = 0
    for l in labels:
        kept = [b for b in l["raw"]["face"] if b[4] >= keep_conf]
        for a in l["app_face"]:
            tot += 1
            hit += any(iou(a, k) >= 0.5 for k in kept)
    return hit / tot if tot else 1.0


def label_all(cfg: dict, items: list[dict], labels_dir: Path, budget_h: float | None = None) -> dict:
    """items: [{path, source, split}]. Writes labels/<stem>.json for each and labels/teacher_report.json."""
    t = cfg["teachers"]
    labels_dir.mkdir(parents=True, exist_ok=True)
    budget_h = budget_h or cfg["budget_hours"]["labels"]
    todo = [it for it in items if not (labels_dir / f"{Path(it['path']).stem}.json").exists()]
    teachers = Teachers(cfg)
    report = {"face_passes": teachers.face_passes, "device": teachers.dev}

    # 1. timing calibration on the first N pending images (results discarded)
    n = min(t["calibrate_on"], len(todo))
    if n:
        t0 = time.time()
        for it in todo[:n]:
            teachers.label(Path(it["path"]))
        est_h = (time.time() - t0) / n * len(todo) / 3600
        log(f"calibration: {est_h:.2f} h estimated for {len(todo)} images (budget {budget_h} h)")
        if est_h > budget_h and len(teachers.face_passes) > 2:
            teachers.face_passes = [[1280, False], [1280, True]]
            report["face_passes"] = teachers.face_passes
            log("over budget: face passes reduced to 2")
        report["est_hours"] = est_h

    # 2. label everything (resumable); raw boxes on disk
    t0 = time.time()
    for i, it in enumerate(todo):
        l = teachers.label(Path(it["path"]))
        l.update(file=Path(it["path"]).name, source=it["source"], split=it.get("split"))
        (labels_dir / f"{Path(it['path']).stem}.json").write_text(json.dumps(l))
        if i % 50 == 0:
            log(f"labelled {i}/{len(todo)}  {(time.time() - t0) / (i + 1):.2f}s/img")

    # 3. keep_conf calibration against the app view, then finalize every label
    stems = [labels_dir / f"{Path(it['path']).stem}.json" for it in items]
    labels = [json.loads(p.read_text()) for p in stems]
    keep = t["keep_conf"]
    ret = _retention(labels, keep)
    while ret < 0.98 and keep > 0.35:
        keep = round(keep - 0.05, 2)
        ret = _retention(labels, keep)
    report.update(keep_conf=keep, app_view_face_retention=ret, retention_ok=ret >= 0.98)
    lo = t["ambiguous_band"][0]
    drop = {}
    for p, l in zip(stems, labels):
        l.update(finalize(l["raw"], keep, lo, t["ambiguous_classes"]))
        p.write_text(json.dumps(l))
        d = drop.setdefault(l["source"], [0, 0])
        d[0] += l["dropped"] is not None
        d[1] += 1
    report["drop"] = {k: {"dropped": a, "total": b, "rate": a / b} for k, (a, b) in drop.items()}
    (labels_dir / "teacher_report.json").write_text(json.dumps(report, indent=1))
    log(f"teacher report: {json.dumps(report)}")
    bad = {k: v["rate"] for k, v in report["drop"].items() if v["rate"] > t["max_drop_rate"]}
    if bad:
        raise RuntimeError(f"ambiguous-drop rate over {t['max_drop_rate']}: {bad} (labels are on disk; see teacher_report.json)")
    return report


if __name__ == "__main__":  # offline self-check of the pure parts
    r = finalize({"face": [[0, 0, 1, 1, 0.9], [0, 0, 1, 1, 0.3]], "bubble": [[0, 0, 1, 1, 0.6]]}, 0.5, 0.25)
    assert len(r["face"]) == 1 and len(r["ambiguous"]) == 1 and r["dropped"] == "ambiguous"
    assert finalize({"face": [[0, 0, 1, 1, 0.1]]}, 0.5, 0.25)["dropped"] is None
    f = wbf([[[10, 10, 50, 50, 0.9, 0]], [[12, 11, 52, 49, 0.8, 0]]], 100, 100, {"iou_thr": 0.55, "skip_box_thr": 0.1, "conf_type": "avg"})
    assert len(f) == 1 and abs(f[0][4] - 0.85) < 1e-6, f
    # tile merge: a clipped box at a tile seam is dropped when the full box exists in the next tile
    b = merge_tiles([[0, 90, 50, 100, .9, 0, 0], [0, 80, 50, 120, .8, 0, 1]], 100, [0, 70], 300)
    assert len(b) == 1 and b[0][3] == 120, b
    print("teachers self-check ok")
