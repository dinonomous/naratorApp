"""Phase drivers called by notebook.ipynb (logic lives here so it runs and tests locally).

State is persisted in <out>/state.json, so any phase can be re-run after a crash or in a follow-up session.
FB_DRY=1 (local notebook check) runs everything up to the trainers' command lines and stops before any checkpoint is needed.
"""
import json
import os
import random
import shutil
from glob import glob
from pathlib import Path

from . import build_coco, evaluate as ev, export, framing, latency, safebooru, tails, teachers, train_rfdetr, train_yolox
from .common import KAGGLE, Clock, load_config, log, ngpu, paths

DRY = bool(os.environ.get("FB_DRY"))


class SessionOut(Exception):
    """A phase does not fit in the remaining session time; next_session.json says where to resume."""


class Ctx:
    def __init__(self, run: dict | None = None):
        self.cfg = load_config(run=run)
        self.P = paths(self.cfg)
        for k in ("out", "scratch"):
            self.P[k].mkdir(parents=True, exist_ok=True)
        self.clock = Clock(self.cfg["budget_hours"]["session_hard_stop"])
        self.data, self.coco = self.P["out"] / "data", self.P["scratch"] / "ds"
        self.sf = self.P["out"] / "state.json"
        self.state = json.loads(self.sf.read_text()) if self.sf.exists() else {}
        self.run = {"A_data": True, "B_bakeoff": True, "C_train": True, "D_eval_export": True, **self.cfg.get("run", {}).get("RUN", {})}
        if self.cfg.get("run", {}).get("winner"):
            self.state["winner"] = self.cfg["run"]["winner"]

    def save(self) -> None:
        self.sf.write_text(json.dumps(self.state, indent=1))

    def guard(self, phase: str, hours: float) -> None:
        if not self.clock.fits(hours):
            (self.P["out"] / "next_session.json").write_text(json.dumps({"resume_phase": phase, "state": self.state}))
            raise SessionOut(f"{phase} needs {hours:.2f} h, {self.clock.elapsed_h():.2f} h of {self.clock.hard} h used")

    @property
    def cocodir(self) -> Path:
        return self.coco / "coco"


def restore_prev(c: Ctx) -> None:
    """A previous kernel's output mounted via kernel_sources: reuse its labelled data, state and checkpoints."""
    hit = glob(str(KAGGLE / "input" / "**" / "out" / "state.json"), recursive=True)
    if not hit or c.state:
        return
    prev = Path(hit[0]).parent
    log(f"restoring previous session from {prev}")
    for sub in ("data", "ckpt"):
        if (prev / sub).exists() and not (c.P["out"] / sub).exists():
            shutil.copytree(prev / sub, c.P["out"] / sub)
    c.state = json.loads((prev / "state.json").read_text())
    c.save()


def smoke_pick(man: list, counts: dict) -> list:
    rng = random.Random(3)
    out = []
    for sp, n in counts.items():
        pool = [m for m in man if m["split"] == sp]
        out += rng.sample(pool, min(n, len(pool)))
    return out


# ---------------- A: data ----------------

def phase_a(c: Ctx) -> None:
    cfg = c.cfg
    c.guard("A", cfg["budget_hours"]["labels"] + cfg["budget_hours"]["tails"] + 0.5)
    lp = c.P["panels"]
    man = json.loads((lp / "manifest.json").read_text())
    if cfg["smoke"]:
        man = smoke_pick(man, cfg.get("smoke_real", {"test": 5, "val": 5, "train": 20}))
    items = [{"path": str(lp / m["file"]), "source": "real", "split": m["split"]} for m in man]
    safebooru.fetch(cfg, c.data, smoke=cfg["smoke"])
    ledger = c.data / "safebooru" / "fetched.jsonl"
    led = [json.loads(l) for l in ledger.read_text().splitlines()] if ledger.exists() else []
    items += [{"path": str(c.data / "safebooru" / f"{d['md5']}.jpg"), "source": "safebooru"} for d in led]
    c.state["teacher_report"] = teachers.label_all(cfg, items, c.data / "labels")
    c.state["tail_report"] = tails.run(cfg, items, c.data, c.P["scratch"], cfg["budget_hours"]["tails"])
    log(f"tail report: {json.dumps(c.state['tail_report'])}")
    tails.qa_sheets(items, c.data, c.P["out"] / "qa_tails", cfg["teachers"]["tail"], cfg["teachers"]["tail"]["qa_panels"])
    c.save()
    c.state["stats"] = build_coco.build(cfg, items, c.data / "labels", c.coco)
    shutil.copytree(c.coco / "qa", c.P["out"] / "qa", dirs_exist_ok=True)
    shutil.copy(c.cocodir / "stats.json", c.P["out"] / "stats.json")
    c.state["done_A"] = True
    c.save()


# ---------------- B/C helpers ----------------

def _mk(c: Ctx, kind: str, tag: str):
    """Returns (work, ckpt_out, export_fn(ckpt, size, path)->path, default_size)."""
    cfg = c.cfg
    work = c.P["scratch"] / f"w_{tag}"
    work.mkdir(exist_ok=True)
    out = c.P["out"] / "ckpt" / tag
    if kind == "yolox":
        return work, out, (lambda ck, s, p: train_yolox.export_onnx(cfg, work, ck, p, s)), cfg["yolox"]["input"]
    return work, out, (lambda ck, s, p: train_rfdetr.export_onnx(cfg, ck, p, s)), cfg["rfdetr"]["resolution"]


def _train(c: Ctx, kind: str, tag: str, hours: float, subset: bool, resume: Path | None = None) -> Path | None:
    work, out, _, _ = _mk(c, kind, tag)
    fixed = c.cfg.get("preflight_epochs")  # preflight: a fixed tiny epoch count instead of filling a time budget
    if kind == "yolox":
        ck = train_yolox.train(c.cfg, work, c.cocodir, hours, out, subset=subset, resume=resume, fixed_epochs=fixed)
    else:
        ids = set(json.loads((c.cocodir / "train_subset40.json").read_text())) if subset else None
        train_rfdetr.train(c.cfg, work, c.coco / "rfd", hours, out, subset_ids=ids, resume=resume, fixed_epochs=fixed)
        ck = train_rfdetr.best_ckpt(out) if not DRY else out
    if DRY:
        return None
    return ck


def _score(c: Ctx, kind: str, tag: str, ck: Path, size: int, teacher_lat: dict) -> dict:
    cfg = c.cfg
    _, _, export_fn, _ = _mk(c, kind, tag)
    onnx = export_fn(ck, size, c.P["out"] / f"{tag}_{size}.onnx")
    st = ev.Student(onnx, kind, size, cfg["classes"], cfg["eval"]["ort_threads"])
    rep = ev.evaluate(st, c.cocodir, cfg, c.P["out"] / "eval" / tag)
    imgs = sorted((c.cocodir / "test2017").glob("*.jpg"))
    lat = latency.bench_student(st, imgs, cfg["eval"]["latency_images"])
    ratio = latency.ratio(lat, teacher_lat)
    return {"kind": kind, "size": size, "onnx": str(onnx), "report": rep, "latency": lat, "latency_ratio": ratio,
            "latency_ok": ratio <= cfg["gates"]["latency_ratio_max"]}


def teacher_latency(c: Ctx) -> dict:
    if "teacher_latency" not in c.state:
        imgs = sorted((c.cocodir / "test2017").glob("*.jpg"))
        o = latency.export_teacher_onnx(c.cfg, c.P["scratch"] / "teacher.onnx")
        c.state["teacher_latency"] = latency.bench_teacher(o, imgs, c.cfg["eval"]["latency_images"], c.cfg["eval"]["ort_threads"])
        c.save()
    return c.state["teacher_latency"]


# ---------------- B: bake-off ----------------

def phase_b(c: Ctx) -> None:
    h = c.cfg["budget_hours"]["bakeoff_each"]
    c.guard("B", 2 * h + 0.5)
    res = c.state.setdefault("bakeoff", {})
    tl = None if DRY else teacher_latency(c)
    for kind in ("yolox", "rfdetr"):
        if kind in res:
            continue
        ck = _train(c, kind, f"{kind}_bake", h, subset=True)
        if DRY:
            continue
        size = _mk(c, kind, f"{kind}_bake")[3]
        res[kind] = _score(c, kind, f"{kind}_bake", ck, size, tl)
        c.save()
    if DRY:
        return
    ok = [r for r in res.values() if r["latency_ok"]] or list(res.values())
    if not any(r["latency_ok"] for r in res.values()):
        log("WARNING: no candidate met the latency gate; picking on accuracy alone")
    key = lambda r: (r["report"]["classes"]["face"]["recall"], r["report"]["classes"]["bubble"]["recall"])
    c.state["winner"] = max(ok, key=key)["kind"]
    (c.P["out"] / "bakeoff.json").write_text(json.dumps(res, indent=1))
    for k, r in res.items():
        cl = r["report"]["classes"]
        log(f"{k}: face R/P {cl['face']['recall']:.3f}/{cl['face']['precision']:.3f}  bubble R {cl['bubble']['recall']:.3f}  "
            f"text_free R {cl['text_free']['recall']:.3f}  lat x{r['latency_ratio']:.2f}")
    log(f"WINNER: {c.state['winner']}")
    c.save()


# ---------------- C: full training ----------------

def phase_c(c: Ctx) -> None:
    kind = c.state.get("winner") or ("yolox" if DRY else None)
    if kind not in ("yolox", "rfdetr"):
        raise RuntimeError("phase C needs a winner: run phase B, or set RUN_OVERRIDES['winner'] to 'yolox' or 'rfdetr'")
    cfg = c.cfg
    hours = min(cfg["budget_hours"]["full_train"], c.clock.hard - c.clock.elapsed_h() - cfg["budget_hours"]["eval_export"] - 0.25)
    c.guard("C", min(hours, 0.5))
    _, out, _, _ = _mk(c, kind, "final")
    resume = None
    if kind == "yolox" and (out / "run" / "latest_ckpt.pth").exists():
        resume = out / "run" / "latest_ckpt.pth"
    if kind == "rfdetr" and (out / "last.ckpt").exists():
        resume = out / "last.ckpt"
    ck = _train(c, kind, "final", hours, subset=False, resume=resume)
    if cfg.get("preflight_epochs") and not DRY:  # prove resume: continue the run just made for more epochs
        again = out / "run" / "latest_ckpt.pth" if kind == "yolox" else out / "last.ckpt"
        before = (train_yolox if kind == "yolox" else train_rfdetr).done_epochs(again)
        ck = _train(c, kind, "final", hours, subset=False, resume=again)
        after = (train_yolox if kind == "yolox" else train_rfdetr).done_epochs(again)
        log(f"preflight resume: {before} -> {after} epochs")
        if after <= before:
            raise RuntimeError(f"resume did not advance ({before} -> {after})")
    if DRY:
        return
    c.state["final_ckpt"] = str(Path(ck).relative_to(c.P["out"]))  # relative: a resumed session mounts out/ elsewhere
    c.save()


# ---------------- D: evaluate, export ----------------

def phase_d(c: Ctx) -> None:
    if DRY:
        log("DRY: phase D needs trained checkpoints, skipped")
        return
    cfg, g = c.cfg, c.cfg["gates"]
    c.guard("D", cfg["budget_hours"]["eval_export"])
    kind = c.state["winner"]
    ck = c.P["out"] / c.state["final_ckpt"]
    if not ck.exists():
        raise FileNotFoundError(f"final checkpoint {ck} missing (state.json final_ckpt={c.state['final_ckpt']!r})")
    tl = teacher_latency(c)
    _, _, export_fn, size0 = _mk(c, kind, "final")
    sizes = sorted({size0, *cfg["eval"]["size_sweep"]}) if kind == "yolox" else sorted({size0 - 128, size0, size0 + 128})
    sweep = {}
    for s in sizes:
        sweep[s] = _score(c, kind, "final", ck, s, tl)
    ok = [s for s in sizes if sweep[s]["report"]["pass_accuracy"] and sweep[s]["latency_ok"]]
    pick = ok[0] if ok else max(sizes, key=lambda s: sweep[s]["report"]["classes"]["face"]["recall"])
    chosen = sweep[pick]
    log(f"chosen size {pick} ({'passes all gates' if ok else 'NO size passes all gates; best face recall'})")
    # INT8 trial
    st_dir = c.P["out"]
    use = (Path(chosen["onnx"]), chosen["report"], chosen["latency"])
    q_path = st_dir / "final_int8.onnx"
    try:  # an optional speed-up: any failure keeps FP32
        ev.int8(Path(chosen["onnx"]), kind, pick, c.cocodir, cfg, q_path)
        qst = ev.Student(q_path, kind, pick, cfg["classes"], cfg["eval"]["ort_threads"])
        qrep = ev.evaluate(qst, c.cocodir, cfg, st_dir / "eval" / "final_int8")
        qlat = latency.bench_student(qst, sorted((c.cocodir / "test2017").glob("*.jpg")), cfg["eval"]["latency_images"])
        int8_ok = qrep["pass_accuracy"]
        if int8_ok and qlat["p50"] < chosen["latency"]["p50"]:
            use = (q_path, qrep, qlat)
        log(f"INT8: accuracy gates {'hold' if int8_ok else 'FAIL'}, p50 {qlat['p50']:.3f}s vs {chosen['latency']['p50']:.3f}s -> using {'INT8' if use[0] == q_path else 'FP32'}")
    except Exception as e:
        log(f"INT8 trial failed, keeping FP32: {e!r}")
    # framing vs the hand-drawn trims
    man = json.loads((c.P["panels"] / "manifest.json").read_text())
    final_st = ev.Student(use[0], kind, pick, cfg["classes"], cfg["eval"]["ort_threads"])
    th = use[1]["thresholds"]
    pred = lambda im: {k: [b for b in v if b[4] >= th[k]] for k, v in final_st.predict(im).items()}
    fr = framing.compare_with_trims(man, pred, cfg["framing"], c.P["panels"], c.P["out"] / "framing", limit=10 if cfg["smoke"] else None)
    log(f"framing vs hand trims: {fr}")
    # export + card
    ex = c.P["out"] / "exports"; ex.mkdir(exist_ok=True)
    contract = {"kind": kind, "size": pick, "thresholds": th, "classes": cfg["classes"], "face_expand": cfg["teachers"]["face_expand"],
                **({"color": "BGR", "range": "0-255", "letterbox": "top-left, pad 114", "output": "[1,N,5+nc] cx,cy,w,h,obj,cls... (decoded)", "nms_iou": 0.5}
                   if kind == "yolox" else {"color": "RGB", "mean_std": "imagenet", "resize": "square bilinear squash", "outputs": "dets [1,Q,4] cxcywh norm; labels [1,Q,nc+1] logits"})}
    n_real = sum(1 for m in man)
    sha = export.stamp(use[0], ex / "facebubble.onnx", cfg, contract, f"{kind} ({cfg['yolox']['repo_commit'][:8] if kind == 'yolox' else 'rfdetr==' + cfg['rfdetr']['version']})",
                       f"app panels ({n_real} crops, {len({m['series'] for m in man})} series), safebooru ({c.state.get('stats', {}).get('splits', {}).get('train', {}).get('images', '?')} train images total)")
    export.model_card(ex / "model_card.md", sha, cfg, contract, c.state.get("teacher_report", {}), use[1], {"student": use[2], "teacher": tl, "ratio": use[2]["p50"] / tl["p50"]},
                      extra=f"## Size sweep\n\n" + "\n".join(f"- {s}: accuracy {'PASS' if r['report']['pass_accuracy'] else 'FAIL'}, latency x{r['latency_ratio']:.2f}" for s, r in sweep.items()) + f"\n\n## Framing vs hand trims\n\n`{json.dumps(fr)}`\n")
    c.state["final"] = {"sha256": sha, "size": pick, "int8": use[0] == q_path, "gates_pass": use[1]["pass_accuracy"]}
    print("\nGATES (held-out test chapters):")
    for k, v in use[1]["classes"].items():
        print(f"  {k:10} P {v['precision']:.3f} (>= {v['gate']['precision']})  R {v['recall']:.3f} (>= {v['gate']['recall']})  {'PASS' if v['pass'] else 'FAIL'}")
    print(f"  latency x{use[2]['p50'] / tl['p50']:.2f} of teacher (<= {g['latency_ratio_max']})")
    c.save()


# ---------------- 7: collect ----------------

def collect(c: Ctx) -> None:
    out = c.P["out"]
    (out / "logs").mkdir(exist_ok=True)
    for lg in c.P["scratch"].glob("w_*/*.log"):
        shutil.copy(lg, out / "logs" / f"{lg.parent.name}_{lg.name}")
    if (c.data / "labels" / "teacher_report.json").exists():
        shutil.copy(c.data / "labels" / "teacher_report.json", out / "teacher_report.json")
    for ck in (out / "ckpt").glob("*"):  # keep what resume and export need: YOLOX latest/best, RF-DETR last/best
        for f in list(ck.rglob("*.pth")) + list(ck.rglob("*.ckpt")):
            if not any(k in f.name for k in ("best", "last", "latest")):
                f.unlink()
    total = sum(f.stat().st_size for f in out.rglob("*") if f.is_file()) / 1e9
    log(f"out/ = {total:.1f} GB (limit 15 GB), elapsed {c.clock.elapsed_h():.2f} h, gpus {ngpu()}")
