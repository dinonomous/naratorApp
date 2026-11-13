"""Gate 1 of docs/training/speaker-assignment.md: how often does each vision model name the hand-labelled speaker of a bubble?
Lines are matched to bubbles by reading order (bubbles sorted top-down), only on panels where the model returned
exactly as many dialogue lines as there are labelled bubbles. Run on a COPY: python3 score_vision.py /path/to/COPY-of-app.db
Offscreen/narration scores are a floor: the model names WHO speaks off panel, the label only says "offscreen".
Both sides use castId's face: its name, or the #N tag vision saw while its group was undecided."""
import sqlite3, re, sys
from collections import defaultdict
c = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
def iou(a, b):
  w = max(0, min(a[2], b[2]) - max(a[0], b[0])); h = max(0, min(a[3], b[3]) - max(a[1], b[1])); i = w * h
  return i / ((a[2]-a[0])*(a[3]-a[1]) + (b[2]-b[0])*(b[3]-b[1]) - i or 1)
NARR = re.compile(r'^(narrat|caption|system|sfx|sound)', re.I)
OFF = re.compile(r'off.?(panel|screen)|unknown|unseen|voice', re.I)
def kind(s):  # a vision speaker string -> narration / offscreen / name text
  return 'narration' if NARR.search(s) else 'offscreen' if OFF.search(s) else s.lower()
def same(nt, said):  # the face's name, or the chapter tag (#N) vision was shown for an undecided group
  name, tag = nt
  if tag and re.match(re.escape(tag) + r'\b', said): return True
  toks = [t for t in re.split(r'[\s().,]+', name.lower()) if len(t) >= 3]
  return any(t in said for t in toks)

labels = defaultdict(list)
for pid, b1, b2, b3, b4, spk, f1, f2, f3, f4 in c.execute("select panel_id,bx1,by1,bx2,by2,speaker,fx1,fy1,fx2,fy2 from speaker_labels"):
  name, nfaces = None, 0
  faces = c.execute("select x1,y1,x2,y2,name,group_id from panel_faces where panel_id=?", (pid,)).fetchall()
  ch = c.execute("select chapter_id from panels where id=?", (pid,)).fetchone()[0]
  rank = {g: f"#{i+1}" for i, (g,) in enumerate(c.execute("select id from face_groups where chapter_id=? order by id", (ch,)))}
  if spk == 'face':
    m = max(faces, key=lambda f: iou(f[:4], (f1, f2, f3, f4)), default=None)
    name = (m[4], rank.get(m[5])) if m and m[4] and iou(m[:4], (f1, f2, f3, f4)) > 0.5 else None
  labels[pid].append(((b2, b1), spk, name, len({f[4] for f in faces if f[4]})))

res = defaultdict(lambda: defaultdict(int))
for pid, bl in labels.items():
  bl.sort()
  for model, dlg in c.execute("""select model, character_dialogue from vision_results v where panel_id=? and extraction_failed=0
       and id=(select max(id) from vision_results v2 where v2.panel_id=v.panel_id and v2.model=v.model)""", (pid,)):
    lines = [l.split(':', 1)[0].strip() for l in (dlg or '').splitlines() if ':' in l and '"' in l]
    r = res[model]; r['panels'] += 1
    if len(lines) != len(bl): r['count_mismatch'] += 1; continue
    for (_, spk, name, named_faces), said in zip(bl, lines):
      k = kind(said); hard = named_faces >= 2
      if spk == 'face' and name:
        key = 'hard' if hard else 'easy'; r[key] += 1; r[key + '_ok'] += same(name, k)
      elif spk in ('offscreen', 'narration'):
        r['nonface'] += 1; r['nonface_ok'] += (k == spk)
for m, r in sorted(res.items(), key=lambda x: -x[1]['panels']):
  f = lambda a, b: f"{r[a]}/{r[b]}" + (f" ({100*r[a]//r[b]}%)" if r[b] else "")
  print(f"{m:28} panels {r['panels']:3} (line count matched {r['panels']-r['count_mismatch']:3}) | named speaker, 2+ named faces: {f('hard_ok','hard'):16} 1 face: {f('easy_ok','easy'):16} offscreen/narration: {f('nonface_ok','nonface')}")
