"""Rows, held-out splits, the batch sampler and the augmentations."""
import hashlib
import json
import random
from collections import defaultdict
from pathlib import Path

import torch
from PIL import Image, ImageDraw
from torch.utils.data import Dataset, Sampler
from torchvision import transforms as T
from torchvision.transforms import InterpolationMode

MEAN, STD = (0.48145466, 0.4578275, 0.40821073), (0.26862954, 0.26130258, 0.27577711)  # clipPreprocess.ts


def load_rows(P: dict, cfg: dict) -> list[dict]:
    """Every usable face: {"path", "label" (series|character), "series", "mafia"}."""
    d = cfg["data"]
    reject = set((P["danbooru"] / "reject.txt").read_text().split("\n")) if (P["danbooru"] / "reject.txt").exists() else set()
    rows, seen = [], set()
    for line in (P["danbooru"] / "manifest.jsonl").read_text().splitlines():
        m = json.loads(line)
        if (m["chibi"] and not d["include_chibi"]) or str(m["post"]) in reject or m["character"] in reject or m["sha256"] in seen:
            continue
        seen.add(m["sha256"])  # the same picture posted twice is one face, not two
        rows.append({"path": P["danbooru"] / "faces" / m["file"], "label": f"{m['copyright']}|{m['character']}", "series": m["copyright"], "mafia": False})
    if d["include_mafia"]:
        if not (P["mafia"] / "manifest.jsonl").exists():  # never train without them silently
            raise FileNotFoundError(f"data.include_mafia is on but {P['mafia']}/manifest.jsonl is missing")
        for line in (P["mafia"] / "manifest.jsonl").read_text().splitlines():
            m = json.loads(line)
            rows.append({"path": P["mafia"] / "faces" / m["file"], "label": f"{m['copyright']}|{m['character']}", "series": m["copyright"], "mafia": True})
    by = defaultdict(list)
    for r in rows:
        by[r["label"]].append(r)
    keep = sorted(k for k, v in by.items() if len(v) >= (2 if v[0]["mafia"] else d["min_faces"]))
    if d.get("max_characters"):  # smoke
        keep = keep[:: max(1, len(keep) // d["max_characters"])][: d["max_characters"]]
    return [r for k in keep for r in by[k]]


def split(rows: list[dict], cfg: dict) -> dict[str, list[dict]]:
    """train / val / test. Whole small series are held out, in a seeded order: test first, then val."""
    s = cfg["splits"]
    chars = defaultdict(set)
    for r in rows:
        if not r["mafia"]:
            chars[r["series"]].add(r["label"])
    order = sorted((k for k, v in chars.items() if len(v) <= s["max_series_characters"]),
                   key=lambda k: hashlib.sha256(f"{cfg['seed']}:{k}".encode()).hexdigest())
    where, n = {}, {"test": 0, "val": 0}
    for series in order:
        part = "test" if n["test"] < s["test_characters"] else "val" if n["val"] < s["val_characters"] else None
        if not part:
            break
        where[series] = part
        n[part] += len(chars[series])
    out = {"train": [], "val": [], "test": []}
    for r in rows:
        out["train" if r["mafia"] else where.get(r["series"], "train")].append(r)
    return out


class Faces(Dataset):
    def __init__(self, rows: list[dict], transform):
        self.rows, self.transform = rows, transform
        idx = {n: i for i, n in enumerate(sorted({r["label"] for r in rows}))}
        self.ids = [idx[r["label"]] for r in rows]

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, i):
        return self.transform(Image.open(self.rows[i]["path"]).convert("RGB")), self.ids[i]


class CharacterBatches(Sampler):
    """Each batch: P characters x K faces. A share of the characters comes from ONE series, so lookalikes meet."""

    def __init__(self, ds: Faces, cfg: dict, steps: int):
        t = cfg["train"]
        self.P, self.K, self.same, self.steps = t["characters_per_batch"], t["images_per_character"], t["same_series_fraction"], steps
        self.rng = random.Random(cfg["seed"])
        self.faces, series = defaultdict(list), defaultdict(set)
        for i, (r, c) in enumerate(zip(ds.rows, ds.ids)):
            self.faces[c].append(i)
            series[r["series"]].add(c)
        self.chars = sorted(self.faces)
        self.series = [sorted(v) for v in series.values() if len(v) >= 2]

    def __len__(self):
        return self.steps

    def __iter__(self):
        for _ in range(self.steps):
            picked = set()
            if self.series:
                group = self.rng.choice(self.series)
                picked.update(self.rng.sample(group, min(len(group), int(self.P * self.same))))
            rest = [c for c in self.chars if c not in picked]
            picked.update(self.rng.sample(rest, min(len(rest), self.P - len(picked))))
            batch = []
            for c in picked:
                f = self.faces[c]
                batch += self.rng.sample(f, self.K) if len(f) >= self.K else self.rng.choices(f, k=self.K)
            yield batch


class Tint:
    """A whole-crop colour cast: night scenes, purple and blue panels."""

    def __init__(self, p):
        self.p = p

    def __call__(self, im):
        if random.random() >= self.p:
            return im
        cast = Image.new("RGB", im.size, tuple(random.randint(40, 255) for _ in range(3)))
        return Image.blend(im, cast, random.uniform(0.15, 0.45))


class LowRes:
    def __init__(self, p, side):
        self.p, self.side = p, side

    def __call__(self, im):
        if random.random() >= self.p:
            return im
        s = random.randint(*self.side)
        return im.resize((s, s), Image.BILINEAR).resize(im.size, Image.BICUBIC)


class Bubble:
    """A white speech bubble with a few dark strokes, over one edge of the crop."""

    def __init__(self, p):
        self.p = p

    def __call__(self, im):
        if random.random() >= self.p:
            return im
        im = im.copy()
        w, h = im.size
        bw, bh = random.uniform(0.3, 0.6) * w, random.uniform(0.2, 0.4) * h
        cx, cy = random.choice([(random.uniform(0, w), random.choice([0, h])), (random.choice([0, w]), random.uniform(0, h))])
        d = ImageDraw.Draw(im)
        d.ellipse([cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2], fill="white", outline="black", width=2)
        for _ in range(random.randint(2, 5)):
            y = cy + random.uniform(-bh / 3, bh / 3)
            d.line([cx - bw / 3, y, cx + random.uniform(0, bw / 3), y], fill="black", width=random.randint(2, 4))
        return im


def app_view():
    """What the app's encoder sees: shortest edge to 224 (bicubic), centre crop, CLIP normalization."""
    return [T.Resize(224, InterpolationMode.BICUBIC), T.CenterCrop(224), T.ToTensor(), T.Normalize(MEAN, STD)]


def eval_transform():
    return T.Compose(app_view())


def train_transform(cfg: dict):
    a = cfg["augment"]
    # Straight to the encoder's 224: the same pixels as cropping at 448 and shrinking, at a quarter of the CPU
    # cost for every step after it (Kaggle has 4 cores, and the loader is what limits a step).
    crop = T.RandomResizedCrop(224, scale=tuple(a["crop_scale"]), ratio=tuple(a["crop_ratio"]), interpolation=InterpolationMode.BICUBIC)
    pre = [crop, T.RandomHorizontalFlip(a["flip"]), T.ColorJitter(**a["jitter"]), T.RandomGrayscale(a["greyscale"]), Tint(a["tint"]),
           LowRes(a["lowres"]["p"], a["lowres"]["side"]), Bubble(a["bubble"])]
    return T.Compose(pre + app_view() + [T.RandomErasing(a["erase"], scale=(0.02, 0.15), value=0)])


def loader(ds, cfg, batch_sampler=None):
    w = cfg["train"]["workers"]
    if batch_sampler is not None:
        return torch.utils.data.DataLoader(ds, batch_sampler=batch_sampler, num_workers=w, pin_memory=True, persistent_workers=w > 0)
    return torch.utils.data.DataLoader(ds, batch_size=256, num_workers=w)


def describe(parts: dict[str, list[dict]]) -> str:
    return ", ".join(f"{k}: {len(v)} faces / {len({r['label'] for r in v})} characters" for k, v in parts.items())
