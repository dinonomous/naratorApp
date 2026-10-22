"""The frozen facebubble detector with one extra output: the 256-d feature of each of its 300 object queries.

Nothing is retrained. `dets` and `labels` stay byte-identical to the shipped model (checked in pipeline.phase_a), so
the heads learn on exactly the features the app's detector produces. Preprocessing = facebubble's evaluate.Student
(RGB, /255, ImageNet mean/std, plain bilinear squash).
"""
from pathlib import Path

import numpy as np

MEAN, STD = np.array([0.485, 0.456, 0.406], np.float32), np.array([0.229, 0.224, 0.225], np.float32)


def add_feature_output(src: Path, dst: Path, name: str) -> Path:
    import onnx
    from onnx import TensorProto, helper
    m = onnx.load(str(src))
    if name not in {o for n in m.graph.node for o in n.output}:
        raise RuntimeError(f"{src.name} has no tensor {name!r}: a different detector export? (config.yaml detector.feature_output)")
    m.graph.output.append(helper.make_tensor_value_info(name, TensorProto.FLOAT, [1, 300, 256]))
    dst.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(m, str(dst))
    return dst


def session(path: Path, cpu: bool = False):
    """CUDA when onnxruntime-gpu can load it, else CPU. The caller logs which one it got."""
    import onnxruntime as ort
    if cpu:
        return ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    if hasattr(ort, "preload_dlls"):  # onnxruntime-gpu >= 1.21: pick up the CUDA/cuDNN libraries torch already ships
        try:
            import torch  # noqa: F401
            ort.preload_dlls()
        except Exception as e:  # CPU fallback below; the provider line in the log says so
            print("preload_dlls failed:", repr(e))
    want = [p for p in ("CUDAExecutionProvider", "CPUExecutionProvider") if p in ort.get_available_providers()]
    return ort.InferenceSession(str(path), providers=want)


class Extractor:
    def __init__(self, path: Path, cfg: dict, cpu: bool = False):
        d = cfg["detector"]
        self.sess, self.size = session(path, cpu), d["size"]
        self.inp = self.sess.get_inputs()[0].name
        self.kinds = [(d["classes"].index(k), k, t) for k, t in d["thresholds"].items()]
        self.nc = len(d["classes"])  # the logits' last column is background
        self.providers = self.sess.get_providers()

    def prep(self, im) -> np.ndarray:
        import cv2
        a = np.asarray(im.convert("RGB"))
        x = cv2.resize(a, (self.size, self.size), interpolation=cv2.INTER_LINEAR).astype(np.float32) / 255.0
        return np.ascontiguousarray(((x - MEAN) / STD).transpose(2, 0, 1))[None]

    def raw(self, im) -> list:
        return self.sess.run(None, {self.inp: self.prep(im)})

    def detect(self, im) -> dict:
        """{'face' | 'bubble': {'px': [n,5] x1,y1,x2,y2,score, 'norm': [n,4] cx,cy,w,h in 0-1, 'feat': [n,256]}}"""
        o = self.raw(im)
        dets, logits = o[0][0], o[1][0]
        feat = o[2][0] if len(o) > 2 else np.zeros((len(dets), 0), np.float32)  # the shipped file has no feature output
        score = 1 / (1 + np.exp(-logits))
        w, h = im.size
        out = {}
        for ci, kind, thr in self.kinds:
            # a query belongs to its best class, so one object is never both a face and a bubble
            keep = np.where((score[:, ci] >= thr) & (score[:, : self.nc].argmax(1) == ci))[0]
            cx, cy, bw, bh = dets[keep].T
            px = np.stack([(cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h, score[keep, ci]], 1)
            out[kind] = {"px": px, "norm": dets[keep].astype(np.float32), "feat": feat[keep].astype(np.float16)}
        return out


def agreement(a: dict, b: dict, iou_thr: float = 0.9) -> dict:
    """Two detect() results for the same image, compared as SETS of objects.

    Never compare the raw outputs row by row: the detector picks its 300 queries with a TopK, and float noise (another
    provider, another optimisation level) reorders them. The same model on the same CPU differs "by 3.05" that way
    while finding the same objects (preflight v2 stopped on exactly that)."""
    n = {"a": 0, "b": 0, "matched": 0, "score_diff": 0.0, "feat_cos": 1.0}
    for kind in a:
        pa, pb, used = a[kind]["px"], b[kind]["px"], set()
        n["a"] += len(pa); n["b"] += len(pb)
        for i, p in enumerate(pa):
            best, bj = iou_thr, None
            for j, q in enumerate(pb):
                ix = max(0.0, min(p[2], q[2]) - max(p[0], q[0])) * max(0.0, min(p[3], q[3]) - max(p[1], q[1]))
                u = (p[2] - p[0]) * (p[3] - p[1]) + (q[2] - q[0]) * (q[3] - q[1]) - ix
                if j not in used and u > 0 and ix / u >= best:
                    best, bj = ix / u, j
            if bj is None:
                continue
            used.add(bj)
            n["matched"] += 1
            n["score_diff"] = max(n["score_diff"], abs(float(p[4] - pb[bj][4])))
            fa, fb = a[kind]["feat"][i].astype(np.float32), b[kind]["feat"][bj].astype(np.float32)
            if fa.size and fb.size:
                n["feat_cos"] = min(n["feat_cos"], float(fa @ fb / (np.linalg.norm(fa) * np.linalg.norm(fb) + 1e-9)))
    return n


def agree_over(x: "Extractor", y: "Extractor", images: list) -> dict:
    """agreement() summed over images: objects found by both / by either, worst score gap, worst feature cosine."""
    t = {"a": 0, "b": 0, "matched": 0, "score_diff": 0.0, "feat_cos": 1.0}
    for im in images:
        r = agreement(x.detect(im), y.detect(im))
        for k in ("a", "b", "matched"):
            t[k] += r[k]
        t["score_diff"], t["feat_cos"] = max(t["score_diff"], r["score_diff"]), min(t["feat_cos"], r["feat_cos"])
    t["share"] = t["matched"] / max(1, max(t["a"], t["b"]))
    return t
