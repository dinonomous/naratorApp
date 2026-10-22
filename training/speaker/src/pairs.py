"""Manga109 labels -> labels on OUR detections. Pure Python. Self-check: python -m src.pairs

Two conventions differ and both are handled here, not in the labels:
- Manga109 boxes the lettering, we detect the bubble: a text belongs to the smallest detected bubble holding it.
- Manga109 boxes the face, we box the whole head (about 2.5x the area): a face matches the detection whose CENTRE
  lies inside it. IoU >= 0.5 finds only 16% of the same faces (docs/training/speaker-assignment.md).
"""


def area(a) -> float:
    return max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])


def inter(a, b) -> float:
    return max(0.0, min(a[2], b[2]) - max(a[0], b[0])) * max(0.0, min(a[3], b[3]) - max(a[1], b[1]))


def centre_in(a, f) -> bool:
    return f[0] <= (a[0] + a[2]) / 2 <= f[2] and f[1] <= (a[1] + a[3]) / 2 <= f[3]


def match(entry: dict, faces: list, bubbles: list, inside: float = 0.8) -> tuple[list, dict]:
    """entry: one manifest frame. faces/bubbles: detected [x1,y1,x2,y2,score] in frame px.
    Returns ([(bubble index, [face index...])], counts). An empty face list = the speaker has no face in this frame.
    A bubble is left out when a speaker's face IS in the frame but the detector missed it: it has no correct label."""
    gt2det = []
    for g in entry["faces"]:
        hits = [i for i, p in enumerate(faces) if centre_in(p, g)]
        gt2det.append(max(hits, key=lambda i: faces[i][4]) if hits else None)
    per: dict = {}
    n = {"texts": 0, "text_no_bubble": 0, "bubble_face_missed": 0}
    for t in entry["texts"]:
        n["texts"] += 1
        holds = [i for i, b in enumerate(bubbles) if inter(t["box"], b) / max(1.0, area(t["box"])) >= inside]
        if not holds:
            n["text_no_bubble"] += 1
            continue
        rec = per.setdefault(min(holds, key=lambda i: area(bubbles[i])), {"pos": set(), "missed": False})
        for s in t["speakers"]:
            if s >= 0 and gt2det[s] is None:
                rec["missed"] = True
            elif s >= 0:
                rec["pos"].add(gt2det[s])
    n["bubble_face_missed"] = sum(r["missed"] for r in per.values())
    return [(b, sorted(r["pos"])) for b, r in sorted(per.items()) if not r["missed"]], n


if __name__ == "__main__":
    faces = [[0, 0, 100, 100, 0.9], [200, 0, 300, 100, 0.8]]            # detections (whole heads)
    bubbles = [[0, 120, 150, 200, 0.9], [180, 120, 320, 220, 0.9], [0, 110, 400, 260, 0.5]]
    entry = {"faces": [[30, 30, 70, 70], [230, 30, 270, 70], [500, 30, 540, 70]],   # the third face is not detected
             "texts": [{"box": [10, 130, 60, 190], "speakers": [1]},     # bubble 0 -> face 1 (not the nearest one)
                       {"box": [200, 130, 300, 210], "speakers": [-1]},  # bubble 1 -> nobody visible
                       {"box": [900, 900, 950, 950], "speakers": [0]}]}  # outside every bubble
    ex, n = match(entry, faces, bubbles)
    assert ex == [(0, [1]), (1, [])], ex                                 # the smallest holding bubble wins over bubble 2
    assert n == {"texts": 3, "text_no_bubble": 1, "bubble_face_missed": 0}, n
    entry["texts"] = [{"box": [10, 130, 60, 190], "speakers": [0, 2]}]   # one of two speakers was missed -> no label
    ex, n = match(entry, faces, bubbles)
    assert ex == [] and n["bubble_face_missed"] == 1, (ex, n)
    print("pairs self-check ok")
