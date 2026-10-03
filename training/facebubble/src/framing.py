"""Framing rule: crop away blank margins and bubbles/text hugging the panel edge. Pure (numpy), no ML; a TS port comes later."""
import json
from pathlib import Path

import numpy as np

from .common import iou


def _content(gray: np.ndarray, std: float):
    rs, cs = gray.std(axis=1), gray.std(axis=0)
    ys, xs = np.where(rs >= std)[0], np.where(cs >= std)[0]
    if len(ys) == 0 or len(xs) == 0:
        return None
    return int(xs[0]), int(ys[0]), int(xs[-1]) + 1, int(ys[-1]) + 1


def frame(w: int, h: int, gray: np.ndarray, text_boxes: list, face_boxes: list, cfg: dict):
    """text_boxes: bubble+text_free [x1,y1,x2,y2,score]; returns [x1,y1,x2,y2] or None (= keep the full panel)."""
    c = _content(gray, cfg["margin_std"])
    if c is None:
        return None
    cx1, cy1, cx2, cy2 = c
    ch, band = cy2 - cy1, cfg["edge_band"]
    top, bot, left, right = cy1, cy2, cx1, cx2
    side = 0.02 * (cx2 - cx1)
    for b in text_boxes:
        if b[4] < cfg["text_conf"]:
            continue
        cy = (b[1] + b[3]) / 2
        if cy < cy1 + band * ch:
            top = max(top, b[3])
        elif cy > cy2 - band * ch:
            bot = min(bot, b[1])
        elif b[0] <= cx1 + side:
            left = max(left, b[2])
        elif b[2] >= cx2 - side:
            right = min(right, b[0])
    for f in face_boxes:  # never slice through a face: move the cut outward, keeping that text
        if f[1] < top < f[3]: top = f[1]
        if f[1] < bot < f[3]: bot = f[3]
        if f[0] < left < f[2]: left = f[0]
        if f[0] < right < f[2]: right = f[2]
    top, bot, left, right = max(top, cy1), min(bot, cy2), max(left, cx1), min(right, cx2)
    if bot <= top or right <= left or (bot - top) * (right - left) < cfg["min_keep"] * w * h:
        return None
    return [int(left), int(top), int(right), int(bot)]


def compare_with_trims(manifest: list, predict, cfg: dict, panels_dir: Path, out_dir: Path, limit: int | None = None) -> dict:
    """predict(PIL)->{face,bubble,text_free}. Rule vs hand framing on panels that have trim_bbox. Informational."""
    from PIL import Image, ImageDraw
    rows = [m for m in manifest if m["trim_bbox"]][:limit]
    ious, tiles = [], []
    for m in rows:
        im = Image.open(panels_dir / m["file"]).convert("RGB")
        p = predict(im)
        r = frame(im.width, im.height, np.asarray(im.convert("L")), p["bubble"] + p["text_free"], p["face"], cfg) or [0, 0, im.width, im.height]
        ious.append(iou(r, m["trim_bbox"]))
        if len(tiles) < 40:
            d = ImageDraw.Draw(im); lw = max(3, im.width // 120)
            d.rectangle(m["trim_bbox"], outline="yellow", width=lw); d.rectangle(r, outline="magenta", width=lw)
            im.thumbnail((360, 360)); t = Image.new("RGB", (370, 385), "white"); t.paste(im, (5, 20))
            ImageDraw.Draw(t).text((5, 4), m["file"][-40:], fill="black"); tiles.append(t)
    out_dir.mkdir(parents=True, exist_ok=True)
    for k in range(0, len(tiles), 20):
        sheet = Image.new("RGB", (370 * 5, 385 * 4), "white")
        for j, t in enumerate(tiles[k:k + 20]):
            sheet.paste(t, ((j % 5) * 370, (j // 5) * 385))
        sheet.save(out_dir / f"framing_{k // 20}.jpg", quality=80)
    res = {"n": len(ious), "iou_p25_p50_p75": [float(np.percentile(ious, q)) for q in (25, 50, 75)] if ious else None,
           "share_iou_ge_0.7": float(np.mean([i >= 0.7 for i in ious])) if ious else None}
    (out_dir / "framing.json").write_text(json.dumps(res, indent=1))
    return res


if __name__ == "__main__":
    cfg = {"margin_std": 6.0, "edge_band": 0.35, "min_keep": 0.35, "text_conf": 0.5}
    W, H = 100, 200
    g = (np.random.RandomState(0).rand(H, W) * 255).astype(np.uint8)
    g[:, :10] = 255; g[:, 90:] = 255; g[:10] = 255; g[190:] = 255  # blank 10px margins
    assert frame(W, H, g, [], [], cfg) == [10, 10, 90, 190], "margins only"
    assert frame(W, H, g, [[20, 12, 80, 40, .9]], [], cfg) == [10, 40, 90, 190], "top bubble"
    assert frame(W, H, g, [[20, 12, 80, 40, .9], [20, 160, 80, 185, .9]], [], cfg) == [10, 40, 90, 160], "top + bottom"
    assert frame(W, H, g, [[20, 12, 80, 60, .9]], [[30, 50, 70, 90, .9]], cfg) == [10, 50, 90, 190], "cut would cross a face"
    assert frame(W, H, g, [[20, 12, 80, 130, .9]], [], cfg) is None, "kept area too small -> None"
    print("framing self-check ok")
