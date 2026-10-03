"""Student ONNX wrapper + evaluation against the held-out test split (teacher labels)."""
import json
import math
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

from .common import iou, log

Image.MAX_IMAGE_PIXELS = None
COL = {"face": "red", "bubble": "lime", "text_free": "blue"}
MEAN, STD = np.array([0.485, 0.456, 0.406], np.float32), np.array([0.229, 0.224, 0.225], np.float32)


class Student:
    """kind: 'yolox' (BGR 0-255, top-left letterbox, decoded [1,N,5+nc]) or 'rfdetr' (RGB ImageNet, squash, dets+labels)."""

    def __init__(self, onnx_path, kind: str, size: int, classes: list[str], threads: int = 4):
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.sess = ort.InferenceSession(str(onnx_path), so, providers=["CPUExecutionProvider"])
        self.kind, self.size, self.classes = kind, size, classes
        self.inp = self.sess.get_inputs()[0].name

    def prep(self, im: Image.Image):
        a = np.asarray(im.convert("RGB"))
        h, w = a.shape[:2]
        S = self.size
        if self.kind == "yolox":
            r = min(S / h, S / w)
            canvas = np.full((S, S, 3), 114, np.uint8)
            canvas[: int(h * r), : int(w * r)] = cv2.resize(a[:, :, ::-1], (int(w * r), int(h * r)), interpolation=cv2.INTER_LINEAR)
            return np.ascontiguousarray(canvas.transpose(2, 0, 1), np.float32)[None], (r, w, h)
        x = cv2.resize(a, (S, S), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
        return np.ascontiguousarray(((x - MEAN) / STD).transpose(2, 0, 1))[None], (1.0, w, h)

    def predict(self, im: Image.Image, conf: float = 0.05) -> dict:
        x, (r, w, h) = self.prep(im)
        out = self.sess.run(None, {self.inp: x})
        res = {c: [] for c in self.classes}
        nc = len(self.classes)
        if self.kind == "yolox":
            o = out[0][0]
            sc = o[:, 4:5] * o[:, 5:5 + nc]
            for ci, c in enumerate(self.classes):
                idx = np.where(sc[:, ci] >= conf)[0]
                idx = idx[np.argsort(-sc[idx, ci])][:1000]  # cap before NMS (an untrained head scores everything)
                xywh = [[float((o[i, 0] - o[i, 2] / 2) / r), float((o[i, 1] - o[i, 3] / 2) / r), float(o[i, 2] / r), float(o[i, 3] / r)] for i in idx]
                keep = cv2.dnn.NMSBoxes(xywh, [float(sc[i, ci]) for i in idx], conf, 0.5) if len(idx) else []
                res[c] = [[max(0.0, xywh[k][0]), max(0.0, xywh[k][1]), min(w, xywh[k][0] + xywh[k][2]), min(h, xywh[k][1] + xywh[k][3]),
                           float(sc[idx[k], ci])] for k in np.array(keep).reshape(-1)][:300]
        else:
            names = [o.name for o in self.sess.get_outputs()]
            boxes = out[names.index("dets")][0] if "dets" in names else out[0][0]
            logits = out[names.index("labels")][0] if "labels" in names else out[1][0]
            sc = 1 / (1 + np.exp(-logits[:, :nc]))
            for ci, c in enumerate(self.classes):
                for i in np.where(sc[:, ci] >= conf)[0]:
                    cx, cy, bw, bh = boxes[i]
                    res[c].append([(cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h, float(sc[i, ci])])
        return res


def _match(preds, gts, ignore, thr=0.5):
    """Greedy one-to-one. Returns (tp pairs [(pi,gi,iou)], fp idx, fn idx); preds overlapping an ignore box are dropped."""
    used, tp = set(), []
    for pi, p in sorted(enumerate(preds), key=lambda x: -x[1][4]):
        best, bj = thr, None
        for gj, g in enumerate(gts):
            if gj not in used and iou(p, g) >= best:
                best, bj = iou(p, g), gj
        if bj is not None:
            used.add(bj); tp.append((pi, bj, best))
    matched = {t[0] for t in tp}
    fp = [pi for pi in range(len(preds)) if pi not in matched and not any(iou(preds[pi], ig) >= 0.3 for ig in ignore)]
    fn = [gj for gj in range(len(gts)) if gj not in used]
    return tp, fp, fn


def load_test(coco_dir: Path, classes: list[str]):
    ann = json.loads((coco_dir / "annotations" / "instances_test2017.json").read_text())
    per = {i["id"]: {"file": i["file_name"], "gt": {c: [] for c in classes}, "ign": {c: [] for c in classes}} for i in ann["images"]}
    for i in ann["images"]:
        for x1, y1, x2, y2, c in i.get("ambiguous", []):
            per[i["id"]]["ign"][c].append([x1, y1, x2, y2])
    for a in ann["annotations"]:
        x, y, w, h = a["bbox"]
        per[a["image_id"]]["gt"][classes[a["category_id"] - 1]].append([x, y, x + w, y + h])
    return [{**v, "path": coco_dir / "test2017" / v["file"]} for v in per.values()]


def evaluate(student: Student, coco_dir: Path, cfg: dict, out_dir: Path | None = None) -> dict:
    classes, g = cfg["classes"], cfg["gates"]
    test = load_test(coco_dir, classes)
    preds = []
    for t in test:
        preds.append(student.predict(Image.open(t["path"]).convert("RGB")))
    thresholds = [round(0.3 + 0.05 * k, 2) for k in range(7)]
    report = {"n_images": len(test), "classes": {}}
    sheets = []
    for c in classes:
        best = None
        for th in thresholds:
            tp = fp = fn = 0
            for t, p in zip(test, preds):
                P = [b for b in p[c] if b[4] >= th]
                a, b_, d = _match(P, t["gt"][c], t["ign"][c])
                tp += len(a); fp += len(b_); fn += len(d)
            pr, rc = tp / max(1, tp + fp), tp / max(1, tp + fn)
            if tp + fn == 0:  # no ground truth of this class in the test set: recall is undefined, judge on false positives
                pr, rc = (1.0, 1.0) if fp == 0 else (0.0, 1.0)
            f1 = 2 * pr * rc / max(1e-9, pr + rc)
            if best is None or f1 > best[0]:
                best = (f1, th, pr, rc, tp, fp, fn)
        f1, th, pr, rc, tp, fp, fn = best
        ious, bucket, series = [], {"<32": [0, 0], "32-96": [0, 0], ">96": [0, 0]}, {}
        for t, p in zip(test, preds):
            P = [b for b in p[c] if b[4] >= th]
            a, _, miss = _match(P, t["gt"][c], t["ign"][c])
            hit = {x[1] for x in a}
            ious += [x[2] for x in a]
            sname = t["file"].split("__ch")[0] if "__ch" in t["file"] else "safebooru"
            for gj, gb in enumerate(t["gt"][c]):
                m = max(gb[2] - gb[0], gb[3] - gb[1])
                k = "<32" if m < 32 else "32-96" if m <= 96 else ">96"
                bucket[k][0] += gj in hit; bucket[k][1] += 1
                s = series.setdefault(sname, [0, 0]); s[0] += gj in hit; s[1] += 1
            if out_dir and (len(a) < len(t["gt"][c]) or len(P) > len(a)):
                sheets.append((t, p))
        gate = g[c]
        report["classes"][c] = {"threshold": th, "precision": pr, "recall": rc, "f1": f1, "mean_iou": float(np.mean(ious)) if ious else 0,
                                "tp": tp, "fp": fp, "fn": fn, "recall_by_size": {k: (v[0] / v[1] if v[1] else None) for k, v in bucket.items()},
                                "recall_by_series": {k: v[0] / v[1] for k, v in series.items() if v[1]},
                                "gate": gate, "pass": pr >= gate["precision"] and rc >= gate["recall"], "n_gt": tp + fn}
    report["thresholds"] = {c: report["classes"][c]["threshold"] for c in classes}
    report["pass_accuracy"] = all(v["pass"] for v in report["classes"].values())
    if out_dir:
        out_dir.mkdir(parents=True, exist_ok=True)
        _sheets(sheets[: cfg["eval"]["sheets_max"]], report["thresholds"], classes, out_dir)
        (out_dir / "report.json").write_text(json.dumps(report, indent=1))
    return report


def _sheets(items, ths, classes, out_dir: Path):
    for k in range(0, len(items), 20):
        sheet = Image.new("RGB", (370 * 5, 385 * 4), "white")
        for j, (t, p) in enumerate(items[k:k + 20]):
            im = Image.open(t["path"]).convert("RGB"); dr = ImageDraw.Draw(im); lw = max(3, im.width // 150)
            for c in classes:
                for b in t["gt"][c]:
                    dr.rectangle(b, outline="red", width=lw)
                for b in p[c]:
                    if b[4] >= ths[c]:
                        dr.rectangle(b[:4], outline="lime", width=max(1, lw // 2))
            im.thumbnail((360, 360)); tile = Image.new("RGB", (370, 385), "white"); tile.paste(im, (5, 20))
            ImageDraw.Draw(tile).text((5, 4), t["file"][:48], fill="black")
            sheet.paste(tile, ((j % 5) * 370, (j // 5) * 385))
        sheet.save(out_dir / f"disagree_{k // 20:02}.jpg", quality=80)


def size_sweep(make_onnx, kind, sizes, coco_dir, cfg, work: Path) -> dict:
    """make_onnx(size)->path. Returns {size: report}; caller picks the smallest passing."""
    res = {}
    for s in sorted(sizes):
        p = make_onnx(s)
        res[s] = evaluate(Student(p, kind, s, cfg["classes"], cfg["eval"]["ort_threads"]), coco_dir, cfg)
        log(f"size {s}: pass_accuracy={res[s]['pass_accuracy']}")
    return res


def int8(onnx_path: Path, kind: str, size: int, coco_dir: Path, cfg: dict, out_path: Path) -> Path:
    """Static QDQ, per-channel, calibrated on train panels. Caller re-runs the gates and adopts only if they hold."""
    from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
    st = Student(onnx_path, kind, size, cfg["classes"], 1)
    files = sorted((coco_dir / "train2017").glob("*.jpg"))[: cfg["eval"]["int8_calib_images"]]

    class R(CalibrationDataReader):
        def __init__(self): self.it = iter(files)
        def get_next(self):
            f = next(self.it, None)
            return None if f is None else {st.inp: st.prep(Image.open(f))[0]}
    quantize_static(str(onnx_path), str(out_path), R(), quant_format=QuantFormat.QDQ, per_channel=True,
                    activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8)
    return out_path


if __name__ == "__main__":
    # matching on hand-made boxes
    tp, fp, fn = _match([[0, 0, 10, 10, .9], [50, 50, 60, 60, .8], [100, 100, 110, 110, .7]], [[1, 1, 10, 10], [200, 200, 210, 210]], [[99, 99, 111, 111]])
    assert len(tp) == 1 and fp == [1] and fn == [1], (tp, fp, fn)  # 3rd pred ignored, 2nd is an FP, 2nd GT missed
    print("evaluate self-check ok")
