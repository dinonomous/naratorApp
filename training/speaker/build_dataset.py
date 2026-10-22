"""Manga109-s + Manga109Dialog -> one JPEG per frame + manifest.json. Runs locally, reads the dataset, writes --out only.

    python build_dataset.py --out staging/dataset/frames [--books N]

A frame is kept when at least one of its texts has a labelled speaker. Per text, `speakers` holds indices into the
frame's `faces`, or -1 when that speaker has no face in this frame (off-frame, or drawn from behind).
Manga109 labels the speaker's BODY; the face is the same character's face box lying inside that body.
"""
import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path

import yaml
from PIL import Image

KIT = Path(__file__).resolve().parent


def box(e) -> tuple:
    return tuple(int(e.attrib[k]) for k in ("xmin", "ymin", "xmax", "ymax"))


def area(a) -> int:
    return max(0, a[2] - a[0]) * max(0, a[3] - a[1])


def inter(a, b) -> int:
    return max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))


def centre_in(a, f) -> bool:
    return f[0] <= (a[0] + a[2]) / 2 <= f[2] and f[1] <= (a[1] + a[3]) / 2 <= f[3]


def load_pages(ann_xml: Path) -> dict:
    """page index -> {id: (kind, box, character id)}"""
    pages = {}
    for page in ET.parse(ann_xml).getroot().iter("page"):
        pages[int(page.attrib["index"])] = {e.attrib["id"]: (e.tag, box(e), e.attrib.get("character"))
                                            for e in page if e.tag in ("frame", "text", "face", "body")}
    return pages


def face_of(items: dict, speaker: tuple) -> str | None:
    """Id of the speaker's face on this page: the same character's face that lies (>= half) inside the labelled body."""
    kind, sbox, char = speaker
    best, best_ov = None, 0.5
    for fid, (k, b, c) in items.items():
        if k == "face" and c == char and inter(b, sbox) / max(1, area(b)) >= best_ov:
            best, best_ov = fid, inter(b, sbox) / max(1, area(b))
    return best


def frames_of(items: dict, links: dict, cfg: dict) -> list:
    """[(frame box, faces [box], texts [{box, speakers}])] for one page. links: text id -> [speaker body id]."""
    out = []
    for kind, f, _ in items.values():
        if kind != "frame" or f[2] - f[0] < cfg["min_side"] or f[3] - f[1] < cfg["min_side"]:
            continue
        face_ids = [i for i, (k, b, _) in items.items() if k == "face" and centre_in(b, f)]
        texts = []
        for tid, (k, b, _) in items.items():
            if k != "text" or tid not in links or inter(b, f) / max(1, area(b)) < cfg["inside"]:
                continue
            speakers = []
            for sid in links[tid]:
                fid = face_of(items, items[sid]) if sid in items else None
                speakers.append(face_ids.index(fid) if fid in face_ids else -1)
            texts.append({"box": shift(b, f), "speakers": speakers})
        if texts:
            out.append((f, [shift(items[i][1], f) for i in face_ids], texts))
    return out


def shift(b, f) -> list:
    return [max(b[0], f[0]) - f[0], max(b[1], f[1]) - f[1], min(b[2], f[2]) - f[0], min(b[3], f[3]) - f[1]]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--books", type=int, default=0, help="first N books only (local checks)")
    a = ap.parse_args()
    cfg = yaml.safe_load((KIT / "config.yaml").read_text())
    m, sp = cfg["manga109"], cfg["split"]
    root, dialog = Path(m["root"]).expanduser(), Path(m["dialog"]).expanduser()
    books = sorted(p.stem for p in dialog.glob("*.xml") if (root / m["annotations"] / f"{p.stem}.xml").exists())
    manifest, n = [], {"train": 0, "val": 0, "test": 0}
    for bi, book in enumerate(books[: a.books or None]):
        split = "test" if bi % sp["every"] == sp["test"] else "val" if bi % sp["every"] == sp["val"] else "train"
        pages = load_pages(root / m["annotations"] / f"{book}.xml")
        (a.out / "real" / book).mkdir(parents=True, exist_ok=True)
        for page in ET.parse(dialog / f"{book}.xml").getroot().iter("page"):
            idx = int(page.attrib["index"])
            links: dict = {}
            for s in page.iter("speaker_to_text"):
                links.setdefault(s.attrib["text_id"], []).append(s.attrib["speaker_id"])
            found = frames_of(pages.get(idx, {}), links, m) if links else []
            if not found:
                continue
            img = Image.open(root / "images" / book / f"{idx:03d}.jpg").convert("RGB")
            for k, (f, faces, texts) in enumerate(found):
                name = f"real/{book}/{idx:03d}_{k}.jpg"
                img.crop(f).save(a.out / name, quality=m["jpeg_quality"])
                manifest.append({"file": name, "book": book, "split": split, "w": f[2] - f[0], "h": f[3] - f[1], "faces": faces, "texts": texts})
                n[split] += 1
        print(f"{bi + 1}/{len(books)} {book} [{split}] frames so far {sum(n.values())}", flush=True)
    (a.out / "manifest.json").write_text(json.dumps(manifest))
    texts = [t for e in manifest for t in e["texts"]]
    print(f"frames {n}, labelled texts {len(texts)}, speaker face in frame {sum(any(s >= 0 for s in t['speakers']) for t in texts)}")


if __name__ == "__main__":
    main()
