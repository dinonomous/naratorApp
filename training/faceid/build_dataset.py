#!/usr/bin/env python3
"""Danbooru tags -> face crops grouped by character, for the cast face encoder (plan 16).

    training/.venv/bin/python training/faceid/build_dataset.py --pilot    # a few characters + contact sheets
    training/.venv/bin/python training/faceid/build_dataset.py            # the full set (config.yaml `characters`)
    training/.venv/bin/python training/faceid/build_dataset.py --mafia <COPY of app.db>   # the app's own named faces

Posts are chosen from the tag table alone (config.yaml `filter`), fetched by id from the Hugging Face mirror,
and cut with the app's own face detector and crop margin, so a training crop looks like an app crop.

Download, crop, delete: a background downloader fetches chunks of posts (config.yaml `pull`) without waiting
for the face detector, pausing only while `buffer_gb` of originals sit on disk uncut. A chunk's originals are
removed as soon as its faces are cut. Posts are taken round-robin over the characters, so a pull stopped half
way is still balanced. Stop it any time; a re-run continues.

Output under datasets/<pilot|full>/: faces/<character>/<post id>.jpg, manifest.jsonl (kept faces),
dropped.jsonl (post id + why), sheets/<character>.jpg.
"""
import argparse
import hashlib
import json
import queue
import random
import select
import os
import shutil
import subprocess
import sys
import threading
import time
from collections import Counter, defaultdict, deque
from multiprocessing import Pool
from pathlib import Path

import duckdb
import numpy as np
import yaml
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "facebubble"))
from src.evaluate import Student  # noqa: E402  the reference forward pass the app's TS path is proven against

CFG = yaml.safe_load((HERE / "config.yaml").read_text())
META = HERE / "datasets" / "meta"
MODEL = HERE.parents[1] / "apps/desktop/resources/models/facebubble.onnx"
CLASSES = ["face", "bubble", "text_free"]
Image.MAX_IMAGE_PIXELS = None


def slug(name: str) -> str:
    return "".join(c if c.isalnum() else "_" for c in name).strip("_")


def usable_posts() -> duckdb.DuckDBPyRelation:
    """One row per post that may be used: id, character, copyright, artist, chibi, and a seeded sort key."""
    if not list(META.glob("data/*.parquet")):
        from huggingface_hub import snapshot_download

        snapshot_download(CFG["meta_repo"], repo_type="dataset", allow_patterns=["data/*.parquet"], local_dir=META)
    f = CFG["filter"]
    lst = lambda xs: "[" + ",".join("'" + x.replace("'", "''") + "'" for x in xs) + "]"  # noqa: E731
    return duckdb.sql(f"""
        with p as (select *, string_split(general, ', ') as g from read_parquet('{META}/data/*.parquet'))
        select id, character, split_part(copyright, ', ', 1) as copyright, coalesce(artist, '') as artist,
               list_contains(g, '{f["chibi"]}') as chibi, hash(id, {CFG["seed"]}) as rnd
          from p
         where tag_count_character = 1 and rating in {lst(f["rating"])}
           and not is_deleted and not is_banned and file_ext in ('jpg', 'png', 'webp')
           and list_has_all(g, {lst(f["require"])}) and not list_has_any(g, {lst(f["drop"])})
    """)


def pick(posts, characters: list[str], per_character: int, chibi_extra: int = 0) -> list[tuple]:
    """Up to `per_character` posts each, at most max_per_artist from one artist, in seeded order.

    Returned round-robin: every character's first post, then every character's second, and so on."""
    names = "[" + ",".join("'" + c.replace("'", "''") + "'" for c in characters) + "]"
    rows = duckdb.sql(f"select id, character, copyright, artist, chibi from posts where character in {names} order by rnd").fetchall()
    out, taken, extra, by_artist = [], defaultdict(int), defaultdict(int), defaultdict(int)
    for pid, ch, cp, artist, chibi in rows:
        if artist and by_artist[ch, artist] >= CFG["per_character"]["max_per_artist"]:
            continue
        if taken[ch] < per_character:
            taken[ch] += 1
        elif chibi and extra[ch] < chibi_extra:
            extra[ch] += 1
        else:
            continue
        by_artist[ch, artist] += 1
        out.append((taken[ch] + extra[ch], pid, ch, cp, artist, chibi))
    return [row[1:] for row in sorted(out, key=lambda r: r[0])]


def cut_face(student: Student, im: Image.Image):
    """The one face of a solo post as the app would crop it, or (None, reason)."""
    c = CFG["face"]
    boxes = [b for b in student.predict(im, conf=c["threshold"])["face"] if b[4] >= c["threshold"]]
    if len(boxes) != 1:
        return None, f"{len(boxes)} faces"
    x1, y1, x2, y2, conf = boxes[0]
    dx, dy = (x2 - x1) * c["margin"], (y2 - y1) * c["margin"]  # panelGeometry.expandBox
    box = [round(max(0, x1 - dx)), round(max(0, y1 - dy)), round(min(im.width, x2 + dx)), round(min(im.height, y2 + dy))]
    if min(box[2] - box[0], box[3] - box[1]) < c["min_side"]:
        return None, "small"
    return (im.crop(box), box, conf), None


STUDENT: Student | None = None


def _open_student():
    global STUDENT
    STUDENT = Student(MODEL, "rfdetr", 768, CLASSES, threads=CFG["pull"]["detect_threads"])


class GpuSession:
    """gpu_detect.cjs behind the two onnxruntime calls Student makes. Any failure raises: the caller falls back to the CPU."""

    def __init__(self, size: int):
        desktop = HERE.parents[1] / "apps/desktop"
        self.node = subprocess.Popen(["node", str(HERE / "gpu_detect.cjs"), str(MODEL), str(size)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, env={**os.environ, "NODE_PATH": str(desktop / "node_modules")})
        self.names = json.loads(self.node.stdout.readline() or "null")
        if not self.names:
            raise RuntimeError("the GPU session did not open")

    def get_inputs(self):
        return [type("In", (), {"name": "input"})]

    def get_outputs(self):
        return [type("Out", (), {"name": n}) for n in self.names]

    def run(self, _, feeds):
        self.node.stdin.write(np.ascontiguousarray(next(iter(feeds.values())), np.float32).tobytes())
        self.node.stdin.flush()
        if not select.select([self.node.stdout], [], [], 60)[0]:  # a WebGPU run that never returns
            self.node.kill()
            raise RuntimeError("the GPU process hung")
        dims = json.loads(self.node.stdout.readline() or "null")
        if not dims:
            raise RuntimeError("the GPU process stopped")
        return [np.frombuffer(self.node.stdout.read(int(np.prod(d)) * 4), np.float32).reshape(d) for d in dims]


def gpu_student() -> Student:
    student = Student.__new__(Student)  # Student.__init__ opens a CPU session; everything else is reused
    student.sess, student.kind, student.size, student.classes, student.inp = GpuSession(768), "rfdetr", 768, CLASSES, "input"
    return student


def process(job) -> dict:
    """One downloaded post -> its manifest row, or {"post", "drop"}. Runs in a pool worker."""
    (pid, ch, cp, artist, chibi), src, faces = job
    if not src:
        return {"post": pid, "drop": "not in the mirror"}
    try:
        im = Image.open(src).convert("RGB")
    except Exception as e:  # one broken file must not stop a pull of 100,000
        return {"post": pid, "drop": f"unreadable: {type(e).__name__}"}
    got, why = cut_face(STUDENT, im)
    if not got:
        return {"post": pid, "drop": why}
    crop, box, conf = got
    k = CFG["crop"]["long_side"] / max(crop.size)
    if k < 1:
        crop = crop.resize((round(crop.width * k), round(crop.height * k)), Image.LANCZOS)
    rel = f"{slug(ch)}/{pid}.jpg"
    (faces / rel).parent.mkdir(exist_ok=True)
    crop.save(faces / rel, quality=CFG["crop"]["jpeg_quality"])
    return {"post": pid, "character": ch, "copyright": cp, "artist": artist, "chibi": chibi, "file": rel, "box": box,
            "conf": round(conf, 3), "source_size": list(im.size), "sha256": hashlib.sha256((faces / rel).read_bytes()).hexdigest()}


def sheet(rows: list[dict], faces: Path, out: Path, cols: int = 8, tile: int = 128):
    """One image per character for a person to check: every crop, its post id, and a mark on chibi posts."""
    canvas = Image.new("RGB", (cols * tile, -(-len(rows) // cols) * (tile + 14)), "#444")
    draw = ImageDraw.Draw(canvas)
    for i, r in enumerate(rows):
        x, y = (i % cols) * tile, (i // cols) * (tile + 14)
        face = Image.open(faces / r["file"]).convert("RGB")
        side = min(face.size)  # the centre crop the encoder sees (clipPreprocess.ts)
        left, top = (face.width - side) // 2, (face.height - side) // 2
        canvas.paste(face.crop((left, top, left + side, top + side)).resize((tile, tile)), (x, y))
        draw.text((x + 2, y + tile + 1), f"{r['post']}{' CHIBI' if r['chibi'] else ''}", fill="#ff0" if r["chibi"] else "#fff")
    canvas.save(out, quality=90)


def export_mafia(db_path: Path):
    """The app's named faces from config `mafia` -> datasets/mafia/. Identity is the stored name with aliases
    folded into the member's own name; a face the bench verified takes the bench's label instead."""
    import sqlite3

    sys.path.insert(0, str(HERE.parent))
    from chapter_images import ChapterImage

    if (Path.home() / ".config") in db_path.resolve().parents:
        sys.exit("refusing to open a DB under ~/.config: copy app.db elsewhere first")
    m = CFG["mafia"]
    db = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    storage = Path.home() / ".config/my-nextron-app (development)/storage"
    canonical = {}
    for name, aliases in db.execute("select name, aliases from cast_members where series_slug=?", (m["series"],)):
        for n in [name, *json.loads(aliases or "[]")]:
            canonical[n.strip().lower()] = name
    bench = json.loads((HERE.parents[1] / "apps/desktop/tools/evals/face-bench/bench.json").read_text())["bench"]
    verified = {b["key"]: b["label"] for b in bench}

    out = HERE / "datasets" / "mafia"
    shutil.rmtree(out, ignore_errors=True)
    rows, skipped = [], Counter()
    for chapter in m["chapters"]:
        cid, = db.execute("select id from chapters where series_slug=? and chapter_number=?", (m["series"], chapter)).fetchone()
        strip = ChapterImage(db, storage, cid)
        faces = db.execute(
            """select f.name, f.x1, f.y1, f.x2, f.y2, p.panel_index, p.bbox_x1, p.bbox_y1, g.status
                 from panel_faces f join panels p on p.id = f.panel_id left join face_groups g on g.id = f.group_id
                where p.chapter_id = ? order by p.panel_index""", (cid,)).fetchall()
        for name, x1, y1, x2, y2, panel, bx, by, status in faces:
            label = verified.get(f"{m['series']}/{chapter}/{panel}/{x1},{y1},{x2},{y2}") or (canonical.get((name or "").strip().lower()) if status != "ignored" else None)
            if not label or label.startswith("__"):
                skipped["unnamed, ignored or not a cast face"] += 1
                continue
            left, top = round(bx) + x1, round(by) + y1
            crop = strip.read_region((left, top, min(strip.width, left + x2 - x1), min(strip.height, top + y2 - y1))).convert("RGB")
            if min(crop.size) < CFG["face"]["min_side"]:
                skipped["small"] += 1
                continue
            k = CFG["crop"]["long_side"] / max(crop.size)
            if k < 1:
                crop = crop.resize((round(crop.width * k), round(crop.height * k)), Image.LANCZOS)
            rel = f"{slug(label)}/{chapter}_{panel}_{x1}_{y1}.jpg"
            (out / "faces" / rel).parent.mkdir(parents=True, exist_ok=True)
            crop.save(out / "faces" / rel, quality=CFG["crop"]["jpeg_quality"])
            rows.append({"post": f"{chapter}/{panel}/{x1},{y1},{x2},{y2}", "character": label, "copyright": m["series"], "artist": "",
                         "chibi": False, "file": rel, "verified": f"{m['series']}/{chapter}/{panel}/{x1},{y1},{x2},{y2}" in verified})
        strip.close()
    (out / "manifest.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    by = defaultdict(list)
    for r in rows:
        by[r["character"]].append(r)
    (out / "sheets").mkdir(exist_ok=True)
    for ch, rs in by.items():
        sheet(rs, out / "faces", out / "sheets" / f"{slug(ch)}.jpg")
    print(f"{len(rows)} faces of {len(by)} characters from chapters {m['chapters']}; {sum(r['verified'] for r in rows)} bench-verified; skipped: {dict(skipped)}")
    for ch, rs in sorted(by.items(), key=lambda kv: -len(kv[1])):
        print(f"  {ch:28} {len(rs)}")


def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pilot", action="store_true")
    ap.add_argument("--retry-missing", action="store_true", help="fetch again the posts recorded as 'not in the mirror'")
    ap.add_argument("--mafia", metavar="DB", help="export the app's named faces from a COPY of app.db instead")
    args = ap.parse_args()
    if args.mafia:
        return export_mafia(Path(args.mafia))
    out = HERE / "datasets" / ("pilot" if args.pilot else "full")
    raw, faces, sheets = out / "raw", out / "faces", out / "sheets"
    for d in (faces, sheets):
        d.mkdir(parents=True, exist_ok=True)
    manifest_file, dropped_file = out / "manifest.jsonl", out / "dropped.jsonl"

    posts = usable_posts()  # noqa: F841  duckdb reads the local name `posts`
    pc = CFG["per_character"]
    counts = duckdb.sql(f"select character, any_value(copyright) cp, count(*) n from posts group by 1 having n >= {pc['min']}").fetchall()
    print(f"{sum(n for *_, n in counts)} usable posts over {len(counts)} characters with at least {pc['min']}", flush=True)
    if args.pilot:
        p = CFG["pilot"]
        by_cp = defaultdict(list)
        for ch, cp, n in counts:
            by_cp[cp].append((n, ch))
        ranked = sorted(by_cp, key=lambda cp: -sum(n for n, _ in by_cp[cp]))
        characters = [ch for r in p["copyright_ranks"] for _, ch in sorted(by_cp[ranked[r - 1]], reverse=True)[: p["characters_per_copyright"]]]
        chosen = pick(posts, characters, p["per_character"], p["chibi_extra"])
    else:
        characters = [ch for _, ch in sorted(((n, ch) for ch, _, n in counts), reverse=True)[: CFG["characters"]]]
        chosen = pick(posts, characters, pc["max"])

    # A post the mirror lacks and a download that failed look the same here, so both are recorded as
    # "not in the mirror". One --retry-missing run after the pull picks up the failures.
    retry = "not in the mirror" if args.retry_missing else None
    done = {r["post"] for r in read_jsonl(manifest_file)} | {r["post"] for r in read_jsonl(dropped_file) if r["drop"] != retry}
    todo = [c for c in chosen if c[0] not in done]
    print(f"{len(chosen)} posts chosen for {len(characters)} characters; {len(todo)} still to pull", flush=True)

    if todo:
        import cheesechaser.datapool as pools

        pull = CFG["pull"]
        mirror = getattr(pools, CFG["image_pool"])()
        shutil.rmtree(raw, ignore_errors=True)  # what an interrupted run left behind
        chunks = [todo[i : i + pull["chunk_posts"]] for i in range(0, len(todo), pull["chunk_posts"])]

        # The downloader never waits for the face detector: it keeps fetching chunks ahead of it and stops
        # only while `buffer_gb` of originals sit on disk uncut. The detector is the slower of the two.
        ready: queue.Queue = queue.Queue()
        room, held = threading.Condition(), [0]

        def download():
            for n, chunk in enumerate(chunks):
                with room:
                    room.wait_for(lambda: held[0] < pull["buffer_gb"] * 1e9)
                dst = raw / str(n)
                while True:
                    try:
                        shutil.rmtree(dst, ignore_errors=True)
                        dst.mkdir(parents=True)
                        mirror.batch_download_to_directory(resource_ids=[c[0] for c in chunk], dst_dir=str(dst), max_workers=pull["download_workers"],
                                                           save_metainfo=False, silent=True)
                        break
                    except Exception as e:  # the network went away: wait, do not write 400 posts off as missing
                        print(f"download of chunk {n} failed ({type(e).__name__}: {e}); again in a minute", flush=True)
                        time.sleep(60)
                files = {int(f.stem): f for f in dst.iterdir() if f.stem.isdigit()}
                size = sum(f.stat().st_size for f in files.values())
                with room:
                    held[0] += size
                ready.put((chunk, files, dst, size))
            ready.put(None)

        start, bytes_in, n = time.time(), 0, 0
        # The pool forks BEFORE any thread starts: a worker forked while the downloader holds a lock never wakes.
        with Pool(pull["detect_procs"], initializer=_open_student) as workers, manifest_file.open("a") as kept_out, dropped_file.open("a") as drop_out:
            global STUDENT
            if pull["gpu"]:  # opened after the pool forked, so only this process holds it
                try:
                    STUDENT = gpu_student()
                    print("face detector: GPU (WebGPU) beside the CPU processes", flush=True)
                except Exception as e:
                    print(f"no GPU detector ({type(e).__name__}: {e}); CPU only", flush=True)
            threading.Thread(target=download, daemon=True).start()
            while (item := ready.get()) is not None:
                chunk, files, dst, size = item
                kept = 0
                # The CPU processes take posts from one end of the chunk and the GPU from the other, so each
                # works at its own speed. A GPU that fails hands its post back and the CPU finishes alone.
                left, out, slots = deque((c, files.get(c[0]), faces) for c in chunk), queue.Queue(), threading.Semaphore(pull["detect_procs"] * 2)

                def on_gpu():
                    global STUDENT
                    while STUDENT and left:
                        try:
                            job = left.pop()
                        except IndexError:
                            return
                        try:
                            out.put(process(job))
                        except Exception as e:
                            print(f"GPU detector failed ({type(e).__name__}: {e}); the CPU carries on alone", flush=True)
                            STUDENT = None
                            left.append(job)

                gpu = threading.Thread(target=on_gpu, daemon=True)
                gpu.start()
                got = 0
                while got < len(chunk):
                    while left and slots.acquire(blocking=False):
                        try:
                            job = left.popleft()
                        except IndexError:
                            slots.release()
                            break
                        workers.apply_async(process, (job,), callback=lambda r: (slots.release(), out.put(r)), error_callback=out.put)
                    try:
                        row = out.get(timeout=1)
                    except queue.Empty:
                        continue
                    if isinstance(row, BaseException):
                        raise row
                    got += 1
                    kept += "drop" not in row
                    if row.get("drop") != retry or not retry:  # a retry does not record a still-missing post twice
                        (drop_out if "drop" in row else kept_out).write(json.dumps(row) + "\n")
                gpu.join()  # never two threads on the one GPU pipe
                kept_out.flush()
                drop_out.flush()
                shutil.rmtree(dst)
                with room:
                    held[0] -= size
                    room.notify()
                n += len(chunk)
                bytes_in += size
                rate = n / (time.time() - start)
                print(f"{n}/{len(todo)} posts, chunk kept {kept}/{len(chunk)}, {bytes_in / 1e9:.1f} GB cut, {held[0] / 1e9:.1f} GB waiting, "
                      f"{rate:.1f} posts/s, about {(len(todo) - n) / rate / 3600:.1f} h left", flush=True)
        shutil.rmtree(raw, ignore_errors=True)

    manifest = read_jsonl(manifest_file)
    by_ch = defaultdict(list)
    for m in manifest:
        by_ch[m["character"]].append(m)
    kept_ids = {m["post"] for m in manifest}
    why = Counter({r["post"]: r["drop"] for r in read_jsonl(dropped_file) if r["post"] not in kept_ids}.values())
    print(f"\n{len(manifest)} faces of {len(by_ch)} characters; dropped: {dict(why)}")
    shown = characters if args.pilot else random.Random(CFG["seed"]).sample(sorted(by_ch), min(CFG["sheet_sample"], len(by_ch)))
    for ch in shown:
        if by_ch[ch]:
            sheet(by_ch[ch], faces, sheets / f"{slug(ch)}.jpg")
    sizes = sorted(len(v) for v in by_ch.values())
    if sizes:
        print(f"faces per character: min {sizes[0]}, median {sizes[len(sizes) // 2]}, max {sizes[-1]}; "
              f"{sum(s >= pc['min'] for s in sizes)} characters have at least {pc['min']}")
    print(f"{len(shown)} sheets: {sheets}")


if __name__ == "__main__":
    main()
