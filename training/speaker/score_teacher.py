"""Score MagiV2's evidence (teacher.py) against the hand speaker labels in a COPY of app.db.

    python score_teacher.py --teacher out/<run>/teacher.json --db staging/app.db.copy

For every hand-labelled bubble with a visible speaker, three rules pick a face among the panel's DETECTED faces (+ the
faces the person drew) and are checked against the label:
  nearest   the face whose centre is closest to the bubble's centre (today's rule, speakers.ts nearestFace)
  magi      Magi's top character for the text inside the bubble; its body box -> the face whose centre it holds
  tail      Magi's tail for that text; the tail tip (the tail-box corner farthest from the bubble) -> nearest face
`hard` = panels with 2+ faces, where the choice is real. nearest is ONLY the yardstick: a Magi rule with no answer (no
text in the bubble, no tail) counts as a miss, never as nearest's answer, so nothing nearest decides leaks into
anything built on these numbers. `answered` = how often the rule had an answer at all.
"""
import argparse
import json
import sqlite3
from collections import Counter

import numpy as np


def centre(b):
    return ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)


def inside(p, b):
    return b[0] <= p[0] <= b[2] and b[1] <= p[1] <= b[3]


def nearest(p, faces):
    return int(np.argmin([np.hypot(*(np.subtract(centre(f), p))) for f in faces]))


def tail_tip(tail, bubble):
    c = centre(bubble)
    corners = [(tail[0], tail[1]), (tail[2], tail[1]), (tail[0], tail[3]), (tail[2], tail[3])]
    return max(corners, key=lambda q: np.hypot(q[0] - c[0], q[1] - c[1]))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--teacher", required=True)
    ap.add_argument("--db", required=True)
    ap.add_argument("--tc", type=float, default=0.35, help="Magi's own text-character threshold")
    ap.add_argument("--tt", type=float, default=0.3, help="Magi's own text-tail threshold")
    a = ap.parse_args()
    teacher = {t["panel_id"]: t for t in json.load(open(a.teacher))}
    db = sqlite3.connect(f"file:{a.db}?mode=ro", uri=True)
    series = dict(db.execute("select p.id, ch.series_slug from panels p join chapters ch on ch.id = p.chapter_id"))
    det = {}
    for pid, *b in db.execute("select panel_id,x1,y1,x2,y2 from panel_faces"):
        det.setdefault(pid, []).append(b)
    n, hit = Counter(), Counter()
    for pid, *row in db.execute("select panel_id, bx1,by1,bx2,by2, speaker, fx1,fy1,fx2,fy2 from speaker_labels"):
        t = teacher.get(pid)
        if t is None:
            continue
        bubble, kind, face = row[:4], row[4], row[5:]
        texts = [i for i, x in enumerate(t["texts"]) if inside(centre(x), bubble)]
        ti = max(texts, key=lambda i: (lambda x: (x[2] - x[0]) * (x[3] - x[1]))(t["texts"][i])) if texts else None
        n["bubbles"] += 1
        n["magi found its text"] += ti is not None
        tail = None
        if ti is not None and t["tails"] and max(t["tt"][ti]) > a.tt:
            tail = t["tails"][int(np.argmax(t["tt"][ti]))]
        n["magi found its tail"] += tail is not None
        if kind != "face":
            n[f"label {kind}"] += 1
            # 'nobody visible' read as: Magi links the text to no character above its threshold
            n["offscreen/narration: magi says nobody"] += ti is None or not t["characters"] or max(t["tc"][ti]) <= a.tc
            continue
        faces = list(det.get(pid, []))
        if face not in faces:
            faces.append(face)  # a drawn face is still a candidate
        truth = faces.index(face)
        bc = centre(bubble)
        pick = {"nearest": nearest(bc, faces)}
        pick["magi"] = None
        if ti is not None and t["characters"] and max(t["tc"][ti]) > a.tc:
            body = t["characters"][int(np.argmax(t["tc"][ti]))]
            held = [k for k, f in enumerate(faces) if inside(centre(f), body)]
            if held:
                pick["magi"] = min(held, key=lambda k: np.hypot(*np.subtract(centre(faces[k]), bc)))
        pick["tail"] = nearest(tail_tip(tail, bubble), faces) if tail else None
        groups = ["all", "hard" if len(faces) >= 2 else "easy", f"series {series.get(pid)}"]
        if tail and len(faces) >= 2:
            groups.append("hard, tail found")
        for g in groups:
            n[g] += 1
            for r, k in pick.items():
                hit[g, r] += k == truth
                hit[g, r + " answered"] += k is not None
    print({k: v for k, v in n.items() if not k.startswith(("all", "hard", "easy", "series"))})
    cols = ("nearest", "magi", "tail", "magi answered", "tail answered")
    print(f"{'':36} {'n':>5} " + " ".join(f"{c:>13}" for c in cols))
    for g in sorted(k for k in n if k.startswith(("all", "hard", "easy", "series"))):
        print(f"{g:36} {n[g]:5} " + " ".join(f"{hit[g, r] / n[g]:13.3f}" for r in cols))


if __name__ == "__main__":
    main()
