"""Phase drivers called by notebook.ipynb (logic lives here so it runs and tests locally).

A  features: the frozen detector over every frame -> detections + query features -> labelled samples (pairs.match)
B  train:    the speaker heads, twice: with the detector features, and geometry only (does the feature earn its place?)
C  evaluate on held-out BOOKS against the nearest-face baseline, export + stamp the ONNX files

State is persisted in <out>/state.json, so a phase can be re-run after a crash.
"""
import json
import pickle
import shutil
import time
from pathlib import Path

import numpy as np

from . import features, pairs
from .common import Clock, load_config, log, ngpu, paths

SPLITS = ("train", "val", "test")


class SessionOut(Exception):
    """A phase does not fit in the remaining session time."""


class Ctx:
    def __init__(self, run: dict | None = None):
        self.cfg = load_config(run)
        self.P = paths(self.cfg)
        for k in ("out", "scratch"):
            self.P[k].mkdir(parents=True, exist_ok=True)
        self.clock = Clock(self.cfg["budget_hours"]["session_hard_stop"])
        self.data = self.P["out"] / "data"
        self.sf = self.P["out"] / "state.json"
        self.state = json.loads(self.sf.read_text()) if self.sf.exists() else {}
        self.run = {"A_features": True, "B_train": True, "C_eval_export": True, **self.cfg["run"].get("RUN", {})}

    def save(self) -> None:
        self.sf.write_text(json.dumps(self.state, indent=1))

    def guard(self, phase: str, hours: float) -> None:
        if not self.clock.fits(hours):
            raise SessionOut(f"{phase} needs {hours:.2f} h, {self.clock.elapsed_h():.2f} h of {self.clock.hard} h used")

    def samples(self, split: str) -> list:
        return pickle.loads((self.data / f"{split}.pkl").read_bytes())


# ---------------- A: features ----------------

def phase_a(c: Ctx) -> None:
    from PIL import Image
    cfg, d = c.cfg, c.cfg["detector"]
    c.guard("A", 0.1)
    feat_onnx = features.add_feature_output(c.P["model"], c.P["scratch"] / "facebubble_feat.onnx", d["feature_output"])
    ex = features.Extractor(feat_onnx, cfg)
    log(f"detector providers: {ex.providers}")
    if cfg["platform"] == "kaggle" and ex.providers[0] != "CUDAExecutionProvider" and not cfg["run"].get("allow_cpu"):
        # preflight v1 ran 17 minutes on CPU before anyone could see it: stop at once instead
        raise RuntimeError(f"the detector is not on the GPU (providers {ex.providers}): onnxruntime-gpu does not match Kaggle's CUDA. "
                           "See requirements-kaggle.txt; the onnxruntime lines above this one say which CUDA it wants")
    man = json.loads((c.P["frames"] / "manifest.json").read_text())
    # Two checks on a spread of real frames, both on detections as SETS (features.agreement says why not row by row):
    #  1. the added output changes nothing: shipped file vs feature file, both on CPU;
    #  2. the GPU computes the same thing as the CPU: feature file on both. Skipped when the run itself is on CPU.
    probes = [Image.open(c.P["frames"] / man[i]["file"]).convert("RGB") for i in range(0, len(man), max(1, len(man) // 20))][:20]
    cpu = features.Extractor(feat_onnx, cfg, cpu=True)
    edit = features.agree_over(features.Extractor(c.P["model"], cfg, cpu=True), cpu, probes)
    log(f"shipped detector vs feature model (CPU, {len(probes)} frames): {json.dumps(edit)}")
    if edit["share"] < 1.0 or edit["score_diff"] > 1e-4:
        raise RuntimeError(f"adding the feature output changed the detections: {edit}")
    prov = features.agree_over(cpu, ex, probes) if ex.providers[0] != "CPUExecutionProvider" else None
    if prov:
        log(f"CPU vs {ex.providers[0]} ({len(probes)} frames): {json.dumps(prov)}")
        # A box right at its threshold may appear on one side only, and scores move a little: the same model on one CPU
        # with optimisations off vs on already gives score_diff 0.012, feat_cos 0.9997. Beyond these limits it is a
        # different computation, not noise.
        if prov["share"] < 0.97 or prov["score_diff"] > 0.05 or prov["feat_cos"] < 0.99:
            raise RuntimeError(f"the GPU's detections or features differ from the CPU's: {prov}")
    del cpu
    c.data.mkdir(parents=True, exist_ok=True)
    report, budget_s, t_phase = {}, cfg["budget_hours"]["features"] * 3600, time.time()
    todo = {sp: [m for m in man if m["split"] == sp][: cfg["limit"][sp] or None] for sp in SPLITS}
    total = sum(len(v) for v in todo.values())
    done = 0
    for sp in SPLITS:
        out, n = [], {"frames": 0, "no_face_detected": 0, "texts": 0, "text_no_bubble": 0, "bubble_face_missed": 0, "bubbles": 0, "bubbles_none": 0}
        for entry in todo[sp]:
            im = Image.open(c.P["frames"] / entry["file"])
            det = ex.detect(im)
            labelled, cnt = pairs.match(entry, det["face"]["px"].tolist(), det["bubble"]["px"].tolist(), cfg["manga109"]["inside"])
            n["frames"] += 1
            for k in ("texts", "text_no_bubble", "bubble_face_missed"):
                n[k] += cnt[k]
            done += 1
            if done == d["calibrate_on"]:  # measured, not guessed: stop before spending hours on a run that cannot finish
                per = (time.time() - t_phase) / done
                need = per * total
                log(f"calibration: {per:.3f} s/frame on {ex.providers[0]} -> {need / 3600:.2f} h for {total} frames (budget {budget_s / 3600:.2f} h)")
                if need > budget_s or not c.clock.fits(need / 3600 + cfg["budget_hours"]["train"] + cfg["budget_hours"]["eval_export"]):
                    raise SessionOut(f"features need {need / 3600:.2f} h: over budget. Lower `limit` or raise budget_hours.features")
            if not labelled:
                continue
            if not len(det["face"]["px"]):  # nothing to choose between: the caller answers "nobody visible" without the model
                n["no_face_detected"] += 1
                continue
            link = np.zeros((len(labelled), len(det["face"]["px"])), np.float32)
            for row, (_, pos) in enumerate(labelled):
                link[row, pos] = 1.0
            bi = [b for b, _ in labelled]
            n["bubbles"] += len(bi)
            n["bubbles_none"] += int((link.sum(1) == 0).sum())
            out.append({"file": entry["file"], "book": entry["book"], "w": entry["w"], "h": entry["h"], "fb": det["bubble"]["feat"][bi], "bb": det["bubble"]["norm"][bi],
                        "ff": det["face"]["feat"], "fx": det["face"]["norm"], "link": link})
        (c.data / f"{sp}.pkl").write_bytes(pickle.dumps(out, protocol=4))
        report[sp] = {**n, "samples": len(out)}
        log(f"{sp}: {json.dumps(report[sp])}")
    c.state["features"] = {"report": report, "providers": ex.providers, "seconds": round(time.time() - t_phase), "edit_check": edit, "provider_check": prov}
    c.state["done_A"] = True
    c.save()


# ---------------- B: train ----------------

def phase_b(c: Ctx) -> None:
    import torch
    from . import heads
    c.guard("B", c.cfg["budget_hours"]["train"])
    if c.cfg["run"].get("finetune"):
        return finetune(c)
    tr, va = c.samples("train"), c.samples("val")
    if not tr or not va:
        raise RuntimeError(f"no samples to train on (train {len(tr)}, val {len(va)}): see the phase A report")
    (c.P["out"] / "ckpt").mkdir(exist_ok=True)
    c.state["train"] = {}
    for tag, use_feat in (("full", True), ("geometry", False)):
        model, info = heads.train(c.cfg, tr, va, use_feat, tag)
        torch.save(model.state_dict(), c.P["out"] / "ckpt" / f"head_{tag}.pth")
        c.state["train"][tag] = info
    c.state["done_B"] = True
    c.save()


# ---------------- C: evaluate, export ----------------

def finetune(c: Ctx) -> None:
    """The app's own labels. Every variant is scored on the SAME held-out test chapters, so the table answers three
    questions: does training on manhwa beat the nearest-face rule, does starting from the Manga109 heads help, and do
    the detector's features earn their place here. Then the hard version: each series held out whole."""
    import torch
    from . import heads
    cfg, ft = c.cfg, c.cfg["finetune"]
    over = {k: ft[k] for k in ("lr", "epochs", "batch_frames")}
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    tr, va, te = c.samples("train"), c.samples("val"), c.samples("test")
    if not tr or not va or not te:
        raise RuntimeError(f"not enough labelled samples (train {len(tr)}, val {len(va)}, test {len(te)}): see the phase A report")
    (c.P["out"] / "ckpt").mkdir(exist_ok=True)
    pre = {tag: torch.load(c.P["pretrained"] / f"head_{tag}.pth", map_location="cpu") for tag in ("full", "geometry")}
    books = sorted({s["book"] for s in tr + va + te})
    per_book = lambda m: {b: heads.evaluate(m, [s for s in te if s["book"] == b], dev) for b in books}
    res = {}
    for tag, use_feat in (("full", True), ("geometry", False)):
        zero = heads.SpeakerHead(hidden=cfg["head"]["hidden"], dropout=cfg["head"]["dropout"], use_feat=use_feat).to(dev)
        zero.load_state_dict(pre[tag])
        res[f"manga_only_{tag}"] = {"test": heads.evaluate(zero, te, dev), "by_series": per_book(zero)}
        for name, init in ((f"manhwa_only_{tag}", None), (f"finetuned_{tag}", pre[tag])):
            m, info = heads.train(cfg, tr, va, use_feat, name, init=init, over=over)
            torch.save(m.state_dict(), c.P["out"] / "ckpt" / f"head_{name}.pth")
            res[name] = {"test": heads.evaluate(m, te, dev), "by_series": per_book(m), "best_val": info["best_val"], "best_epoch": info["best_epoch"]}
    # A series the model has never seen: train on the other series (their train chapters; best epoch on their val + test
    # chapters), score on every labelled chapter of the one left out.
    unseen = {}
    everything = tr + va + te
    for b in books:
        held = [s for s in everything if s["book"] == b]
        tr_o, va_o = [s for s in tr if s["book"] != b], [s for s in va + te if s["book"] != b]
        row = {"panels": len(held)}
        for tag, use_feat in (("full", True), ("geometry", False)):
            m, _ = heads.train(cfg, tr_o, va_o, use_feat, f"unseen[{b}] {tag}", init=pre[tag], over=over, quiet=True)
            row[tag] = heads.evaluate(m, held, dev)
        unseen[b] = row
    c.state["finetune"] = {"variants": res, "unseen_series": unseen, "samples": {"train": len(tr), "val": len(va), "test": len(te)}}
    c.state["done_B"] = True
    c.save()


def phase_c(c: Ctx) -> None:
    import torch
    from . import heads
    cfg, hc, d = c.cfg, c.cfg["head"], c.cfg["detector"]
    c.guard("C", cfg["budget_hours"]["eval_export"])
    te = c.samples("test")
    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    rep = {}
    ft = bool(cfg["run"].get("finetune"))
    for tag, use_feat in (("full", True), ("geometry", False)):
        m = heads.SpeakerHead(hidden=hc["hidden"], dropout=hc["dropout"], use_feat=use_feat).to(dev)
        m.load_state_dict(torch.load(c.P["out"] / "ckpt" / (f"head_finetuned_{tag}.pth" if ft else f"head_{tag}.pth"), map_location=dev))
        rep[tag] = heads.evaluate(m, te, dev)
        if tag == "full":
            full = m
    ex = c.P["out"] / "exports"
    ex.mkdir(exist_ok=True)
    contract = {"inputs": "bubble_feat [B,256], bubble_box [B,4], face_feat [F,256], face_box [F,4], aspect [1] = width/height",
                "boxes": "the detector's `dets` rows: cx,cy,w,h in 0-1", "features": f"detector output {d['feature_output']}",
                "outputs": "link [B,F] and none [B], probabilities", "F=0": "not a model call: nobody visible",
                "detector": {"size": d["size"], "thresholds": d["thresholds"]}}
    meta = {"author": cfg["owner"], "license": "Proprietary - see MODEL-LICENSE.txt", "version": f"speaker-head-{time.strftime('%Y-%m-%d')}",
            "input_contract": contract,
            # Manga109-s condition 7: a published result must say the dataset was used
            "data": "Trained with the Manga109-s dataset (annotations v2021.12.30) and Manga109Dialog (CC BY 4.0) speaker-to-text pairs"
                    + ("; fine-tuned on the owner's hand-labelled manhwa panels" if ft else "")}
    diff = heads.export(full, te[0], ex / "speaker_head.onnx", meta)
    log(f"speaker_head.onnx vs torch, max abs difference: {diff:.2e}")
    if diff > 1e-4:
        raise RuntimeError(f"exported head differs from torch by {diff}")
    shutil.copy(c.P["scratch"] / "facebubble_feat.onnx", ex / "facebubble_feat.onnx")
    (ex / "report.json").write_text(json.dumps({"test": rep, "features": c.state.get("features"), "train": c.state.get("train"), "finetune": c.state.get("finetune"), "contract": contract}, indent=1))
    c.state["test"] = rep
    c.state["done_C"] = True
    c.save()
    if ft:
        return print_finetune(c.state["finetune"])
    print("\nHELD-OUT BOOKS (top1 = the chosen face is a labelled speaker; multi = frames with 2+ faces):")
    for tag, r in rep.items():
        print(f"  {tag:9} top1 {r['top1']}  multi {r['top1_multi']}  | nearest-face baseline {r['top1_nearest_face']} / {r['top1_multi_nearest_face']}"
              f"  | nobody-visible P {r['none_precision']} R {r['none_recall']}  ({r['bubbles_visible']} bubbles, {r['bubbles_visible_multi']} multi)")


def print_finetune(f: dict) -> None:
    line = lambda name, r: print(f"  {name:28} top1 {r['top1']}  multi {r['top1_multi']}  | nobody-visible P {r['none_precision']} R {r['none_recall']}")
    any_r = next(iter(f["variants"].values()))["test"]
    print(f"\nHELD-OUT MANHWA CHAPTERS ({any_r['bubbles_visible']} bubbles with a visible speaker, {any_r['bubbles_visible_multi']} in panels with 2+ faces; samples {f['samples']}):")
    print(f"  {'nearest face (no training)':28} top1 {any_r['top1_nearest_face']}  multi {any_r['top1_multi_nearest_face']}")
    for name, v in f["variants"].items():
        line(name, v["test"])
    print("\nBY SERIES, panels with 2+ faces (nearest face -> finetuned_full):")
    for b, r in f["variants"]["finetuned_full"]["by_series"].items():
        print(f"  {b:34} {r['top1_multi_nearest_face']} -> {r['top1_multi']}  ({r['bubbles_visible_multi']} bubbles)")
    print("\nA SERIES NEVER SEEN IN TRAINING, panels with 2+ faces (nearest face -> full / geometry):")
    for b, r in f["unseen_series"].items():
        print(f"  {b:34} {r['full']['top1_multi_nearest_face']} -> {r['full']['top1_multi']} / {r['geometry']['top1_multi']}  ({r['full']['bubbles_visible_multi']} bubbles)")


# ---------------- collect ----------------

def collect(c: Ctx) -> None:
    out = c.P["out"]
    shutil.rmtree(out / "data", ignore_errors=True)  # derived from Manga109 frames: reproducible, and not ours to pass on
    total = sum(f.stat().st_size for f in out.rglob("*") if f.is_file()) / 1e9
    log(f"out/ = {total:.2f} GB, elapsed {c.clock.elapsed_h():.2f} h, gpus {ngpu()}")
