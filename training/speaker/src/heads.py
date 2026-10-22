"""The speaker heads: for one frame, every bubble against every detected face.

Inputs are the detector's own outputs, so the app can pass them straight through:
    bubble_feat [B,256], bubble_box [B,4], face_feat [F,256], face_box [F,4]  (boxes = `dets` rows: cx,cy,w,h in 0-1), aspect [1] = w/h
Outputs: link [B,F] = probability that face f speaks bubble b (independent sigmoids, so shared speech is possible);
         none [B]   = probability that the speaker has no face in this frame.
F = 0 is not a model call: with no face detected the answer is "nobody visible", and the caller says so.
"""
import json
import math
import random
import time
from pathlib import Path

import numpy as np
import torch
from torch import nn

from .common import log

GEOM = 11  # bubble box 4 + face box 4 + centre delta 2 + log aspect 1


class SpeakerHead(nn.Module):
    def __init__(self, feat: int = 256, hidden: int = 256, dropout: float = 0.1, use_feat: bool = True):
        super().__init__()
        self.use_feat = use_feat
        f = feat if use_feat else 0
        self.trunk = nn.Sequential(nn.Linear(2 * f + GEOM, hidden), nn.ReLU(), nn.Dropout(dropout), nn.Linear(hidden, hidden), nn.ReLU())
        self.edge = nn.Linear(hidden, 1)
        self.status = nn.Sequential(nn.Linear(hidden + f + 5, hidden), nn.ReLU(), nn.Dropout(dropout), nn.Linear(hidden, 1))

    def forward(self, fb, bb, ff, fx, aspect, face_mask=None):
        """Any leading batch dims. face_mask [...,F] marks real faces in a padded batch. Returns LOGITS (link, none)."""
        zb, zf = torch.zeros_like(bb[..., :1]).unsqueeze(-2), torch.zeros_like(fx[..., :1]).unsqueeze(-3)  # [.,B,1,1], [.,1,F,1]
        b, f = bb.unsqueeze(-2) + zf, fx.unsqueeze(-3) + zb                                                # both [.,B,F,4]
        la = torch.log(aspect).unsqueeze(-1)                                                                # [.,1,1]
        x = [b, f, f[..., :2] - b[..., :2], la.unsqueeze(-1) + zb + zf]
        if self.use_feat:
            x = [fb.unsqueeze(-2) + zf, ff.unsqueeze(-3) + zb] + x
        h = self.trunk(torch.cat(x, -1))                                                                    # [.,B,F,H]
        link = self.edge(h).squeeze(-1)
        if face_mask is not None:
            h = h.masked_fill(~face_mask[..., None, :, None], -1e4)
        s = [h.max(dim=-2).values, bb, la + zb.squeeze(-2)]
        if self.use_feat:
            s.insert(1, fb)
        return link, self.status(torch.cat(s, -1)).squeeze(-1)


class Exported(nn.Module):
    def __init__(self, head: SpeakerHead):
        super().__init__()
        self.head = head

    def forward(self, bubble_feat, bubble_box, face_feat, face_box, aspect):
        link, none = self.head(bubble_feat, bubble_box, face_feat, face_box, aspect)
        return torch.sigmoid(link), torch.sigmoid(none)


def collate(samples: list, dev) -> dict:
    """Pad a list of frames to [N, Bmax, Fmax]."""
    n, B, F = len(samples), max(len(s["bb"]) for s in samples), max(len(s["fx"]) for s in samples)
    out = {"fb": torch.zeros(n, B, 256), "bb": torch.zeros(n, B, 4), "ff": torch.zeros(n, F, 256), "fx": torch.zeros(n, F, 4),
           "aspect": torch.ones(n, 1), "link": torch.zeros(n, B, F), "none": torch.zeros(n, B),
           "mb": torch.zeros(n, B, dtype=torch.bool), "mf": torch.zeros(n, F, dtype=torch.bool)}
    for i, s in enumerate(samples):
        b, f = len(s["bb"]), len(s["fx"])
        out["fb"][i, :b], out["bb"][i, :b] = torch.from_numpy(s["fb"].astype(np.float32)), torch.from_numpy(s["bb"])
        out["ff"][i, :f], out["fx"][i, :f] = torch.from_numpy(s["ff"].astype(np.float32)), torch.from_numpy(s["fx"])
        out["aspect"][i, 0] = s["w"] / s["h"]
        out["link"][i, :b, :f], out["none"][i, :b] = torch.from_numpy(s["link"]), torch.from_numpy(s["link"].sum(1) == 0)
        out["mb"][i, :b], out["mf"][i, :f] = True, True
    return {k: v.to(dev) for k, v in out.items()}


def nearest_face(s: dict) -> np.ndarray:
    """The zero-training baseline: per bubble, the face whose centre is closest in frame pixels."""
    d = (s["fx"][None, :, :2] - s["bb"][:, None, :2]) * np.array([s["w"], s["h"]], np.float32)
    return np.hypot(d[..., 0], d[..., 1]).argmin(1)


@torch.no_grad()
def evaluate(model: SpeakerHead, samples: list, dev, batch: int = 512) -> dict:
    """top1 = bubbles with a visible speaker whose best-scoring face is a labelled one. `multi` = frames with 2+ faces,
    where the choice is real. none_* = how well 'nobody visible' is told apart, at 0.5."""
    model.eval()
    c = dict(vis=0, hit=0, base=0, vis_m=0, hit_m=0, base_m=0, none_tp=0, none_fp=0, none_fn=0)
    for i in range(0, len(samples), batch):
        chunk = samples[i:i + batch]
        t = collate(chunk, dev)
        link, none = model(t["fb"], t["bb"], t["ff"], t["fx"], t["aspect"], t["mf"])
        pick = link.masked_fill(~t["mf"][:, None, :], -1e4).argmax(-1).cpu().numpy()
        pn = (torch.sigmoid(none) >= 0.5).cpu().numpy()
        for j, s in enumerate(chunk):
            near, multi = nearest_face(s), len(s["fx"]) >= 2
            for b in range(len(s["bb"])):
                gone = s["link"][b].sum() == 0
                c["none_tp"] += int(gone and pn[j, b]); c["none_fp"] += int(not gone and pn[j, b]); c["none_fn"] += int(gone and not pn[j, b])
                if gone:
                    continue
                hit, base = int(s["link"][b, pick[j, b]] > 0), int(s["link"][b, near[b]] > 0)
                c["vis"] += 1; c["hit"] += hit; c["base"] += base
                if multi:
                    c["vis_m"] += 1; c["hit_m"] += hit; c["base_m"] += base
    r = lambda a, b: round(a / b, 4) if b else None
    return {"bubbles_visible": c["vis"], "top1": r(c["hit"], c["vis"]), "top1_nearest_face": r(c["base"], c["vis"]),
            "bubbles_visible_multi": c["vis_m"], "top1_multi": r(c["hit_m"], c["vis_m"]), "top1_multi_nearest_face": r(c["base_m"], c["vis_m"]),
            "none_precision": r(c["none_tp"], c["none_tp"] + c["none_fp"]), "none_recall": r(c["none_tp"], c["none_tp"] + c["none_fn"])}


def train(cfg: dict, train_s: list, val_s: list, use_feat: bool, tag: str, init: dict | None = None, over: dict | None = None, quiet: bool = False) -> tuple[SpeakerHead, dict]:
    """Returns the best-on-validation model (by top1_multi) and its history. `init` = weights to continue from
    (fine-tuning); `over` = lr / epochs / batch_frames for this run. Epoch 0 of the history is `init` untouched, so a
    fine-tune that only hurts keeps the weights it started with."""
    hc = {**cfg["head"], **(over or {})}
    torch.manual_seed(hc["seed"]); rng = random.Random(hc["seed"])
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    model = SpeakerHead(hidden=hc["hidden"], dropout=hc["dropout"], use_feat=use_feat).to(dev)
    if init:
        model.load_state_dict(init)
    steps = hc["epochs"] * math.ceil(len(train_s) / hc["batch_frames"])
    opt = torch.optim.AdamW(model.parameters(), lr=hc["lr"], weight_decay=hc["weight_decay"])
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=hc["lr"], total_steps=max(steps, 1))
    bce = nn.functional.binary_cross_entropy_with_logits
    best, best_state, hist, t0 = -1.0, None, [], time.time()
    score = lambda v: v["top1_multi"] if v["top1_multi"] is not None else (v["top1"] or 0.0)
    if init:
        v0 = evaluate(model, val_s, dev)
        best, best_state = score(v0), {k: x.detach().cpu().clone() for k, x in model.state_dict().items()}
        hist.append({"epoch": 0, "loss": None, **v0})
    for ep in range(hc["epochs"]):
        model.train()
        order = train_s[:]; rng.shuffle(order)
        tot = 0.0
        for i in range(0, len(order), hc["batch_frames"]):
            t = collate(order[i:i + hc["batch_frames"]], dev)
            link, none = model(t["fb"], t["bb"], t["ff"], t["fx"], t["aspect"], t["mf"])
            em = t["mb"][:, :, None] & t["mf"][:, None, :]
            loss = bce(link[em], t["link"][em]) + bce(none[t["mb"]], t["none"][t["mb"]])
            opt.zero_grad(); loss.backward(); opt.step(); sched.step()
            tot += loss.item()
        v = evaluate(model, val_s, dev)
        hist.append({"epoch": ep + 1, "loss": round(tot / max(1, math.ceil(len(order) / hc["batch_frames"])), 4), **v})
        key = score(v)
        if key > best:
            best, best_state = key, {k: x.detach().cpu().clone() for k, x in model.state_dict().items()}
        if not quiet and (hc["epochs"] <= 30 or (ep + 1) % 10 == 0):
            log(f"{tag} epoch {ep + 1}/{hc['epochs']} loss {hist[-1]['loss']} val top1 {v['top1']} multi {v['top1_multi']} (nearest face {v['top1_multi_nearest_face']})")
    model.load_state_dict(best_state)
    best_epoch = max(hist, key=score)["epoch"]
    log(f"{tag}: best val top1_multi {best:.4f} at epoch {best_epoch}, {time.time() - t0:.0f} s on {dev}")
    return model, {"history": hist, "best_val": best, "best_epoch": best_epoch}


def export(model: SpeakerHead, sample: dict, out: Path, meta: dict) -> float:
    """ONNX with dynamic B and F, stamped, and checked against torch on a real frame. Returns the max abs difference."""
    import onnx
    import onnxruntime as ort
    wrapped = Exported(model.cpu()).eval()  # eval on the WRAPPER: torch.onnx.export restores its mode afterwards, and a wrapper left in train() switched dropout back on for the check below
    t = collate([sample], "cpu")
    args = (t["fb"][0], t["bb"][0], t["ff"][0], t["fx"][0], t["aspect"][0])
    names = ["bubble_feat", "bubble_box", "face_feat", "face_box", "aspect"]
    out.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(wrapped, args, str(out), input_names=names, output_names=["link", "none"], opset_version=17, dynamo=False,
                      dynamic_axes={"bubble_feat": {0: "B"}, "bubble_box": {0: "B"}, "face_feat": {0: "F"}, "face_box": {0: "F"},
                                    "link": {0: "B", 1: "F"}, "none": {0: "B"}})
    m = onnx.load(str(out))
    for k, v in meta.items():
        m.metadata_props.add(key=k, value=v if isinstance(v, str) else json.dumps(v))
    onnx.save(m, str(out))
    sess = ort.InferenceSession(str(out), providers=["CPUExecutionProvider"])
    with torch.no_grad():
        want = wrapped(*args)
        # a different B and F than the export trace: proves the axes really are dynamic
        g = torch.Generator().manual_seed(0)
        other = (torch.randn(3, 256, generator=g), torch.rand(3, 4, generator=g), torch.randn(5, 256, generator=g), torch.rand(5, 4, generator=g), torch.tensor([0.7]))
        want2 = wrapped(*other)
    got = sess.run(None, dict(zip(names, [a.numpy() for a in args])))
    got2 = sess.run(None, dict(zip(names, [a.numpy() for a in other])))
    return float(max(np.abs(g_ - w.numpy()).max() for g_, w in list(zip(got, want)) + list(zip(got2, want2))))
