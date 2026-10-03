"""Tag-stratified, resumable safebooru fetcher -> <out>/safebooru/<md5>.jpg + fetched.jsonl ledger."""
import io
import json
import math
import random
import re
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests
from PIL import Image

from .common import log

API = "https://safebooru.org/index.php?page=dapi&s=post&q=index"
STILL = (".jpg", ".jpeg", ".png", ".webp")


def _get(s: requests.Session, url: str, tries: int = 3, **kw):
    for i in range(tries):
        try:
            r = s.get(url, timeout=60, **kw)
            r.raise_for_status()
            return r
        except requests.RequestException as e:
            if i == tries - 1:
                raise
            log(f"retry {i + 1} after {e}")
            time.sleep(2 ** (i + 1))


def _count(s, tag: str, sleep: float) -> int:
    time.sleep(sleep)
    m = re.search(r'count="(\d+)"', _get(s, f"{API}&limit=0&tags={requests.utils.quote(tag)}").text)
    return int(m.group(1)) if m else 0


def _download(s, post: dict, cfg: dict, out: Path):
    use_sample = post.get("sample") is True and post.get("sample_url")
    url = post["sample_url"] if use_sample else post["file_url"]
    try:
        im = Image.open(io.BytesIO(_get(s, url).content)).convert("RGB")
    except Exception as e:  # a dead image must not kill the fetch
        log(f"skip {post['hash']}: {e}")
        return None
    if min(im.size) < cfg["min_short_side"]:
        return None
    k = cfg["max_long_side"] / max(im.size)
    if k < 1:
        im = im.resize((round(im.width * k), round(im.height * k)), Image.LANCZOS)
    im.save(out / f"{post['hash']}.jpg", quality=92)
    return {"md5": post["hash"], "id": post["id"], "w": im.width, "h": im.height}


def fetch(cfg: dict, out_dir: Path, smoke: bool = False) -> int:
    c = cfg["safebooru"]
    out = out_dir / "safebooru"
    out.mkdir(parents=True, exist_ok=True)
    ledger = out / "fetched.jsonl"
    done = [json.loads(l) for l in ledger.read_text().splitlines()] if ledger.exists() else []
    seen = {d["md5"] for d in done}
    have = {}
    for d in done:
        have[(d["group"], d["tag"])] = have.get((d["group"], d["tag"]), 0) + 1
    s = requests.Session()
    s.headers["User-Agent"] = c["user_agent"]
    rng = random.Random(1234)
    excl = set(c["exclude_tags"])
    ok_ext = tuple(STILL)
    for gname, g in c["groups"].items():
        quota = cfg.get("smoke_safebooru_per_group", 5) if smoke else g["quota"]
        if quota <= 0:
            continue
        per_tag = math.ceil(quota / len(g["tags"]))
        for tag in g["tags"]:
            need = per_tag - have.get((gname, tag), 0)
            if need <= 0:
                continue
            n = _count(s, tag, c["per_request_sleep_s"])
            pages = list(range(max(1, min(n, 20000) // 100)))
            rng.shuffle(pages)
            for pid in pages:
                if need <= 0:
                    break
                time.sleep(c["per_request_sleep_s"])
                try:
                    posts = _get(s, f"{API}&json=1&limit=100&pid={pid}&tags={requests.utils.quote(tag)}").json()
                except Exception as e:
                    log(f"page {pid} of {tag}: {e}")
                    continue
                cand = []
                for p in rng.sample(posts, len(posts)) if isinstance(posts, list) else []:
                    if p["hash"] in seen or p.get("rating") not in c["allowed_ratings"]:
                        continue
                    if excl & set(p["tags"].split()) or not p["file_url"].lower().endswith(ok_ext):
                        continue
                    sw, sh = (p["sample_width"], p["sample_height"]) if p.get("sample") else (p["width"], p["height"])
                    if min(int(sw), int(sh)) < c["min_short_side"]:
                        continue
                    cand.append(p)
                cand = cand[:need]
                with ThreadPoolExecutor(c["download_threads"]) as ex:
                    res = list(ex.map(lambda p: _download(s, p, c, out), cand))
                with ledger.open("a") as f:
                    for r in res:
                        if r and r["md5"] not in seen:
                            seen.add(r["md5"])
                            f.write(json.dumps({**r, "group": gname, "tag": tag}) + "\n")
                            need -= 1
            log(f"{gname}/{tag}: {per_tag - max(need, 0)}/{per_tag}")
    return len(seen)
