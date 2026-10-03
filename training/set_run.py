"""set_run.py <notebook.ipynb> '<python dict literal>' [kit_dir]

Fills the first cell's placeholders: RUN_OVERRIDES, and (with kit_dir) KIT_B64 = a zip of the code kit.
Shipping the code inside the notebook means a push always runs the code you just wrote: Kaggle once mounted a stale
dataset version a minute after reporting the new one "ready". The dataset then only carries the panels."""
import base64, io, json, sys, zipfile
from pathlib import Path

p, lit = sys.argv[1], sys.argv[2]
nb = json.load(open(p))
src = "".join(nb["cells"][0]["source"])
assert "RUN_OVERRIDES = {}  # @@RUN@@" in src, "placeholder not found"
src = src.replace("RUN_OVERRIDES = {}  # @@RUN@@", f"RUN_OVERRIDES = {lit}")
if len(sys.argv) > 3:
    kit, buf = Path(sys.argv[3]), io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(kit.rglob("*")):
            if f.is_file() and "__pycache__" not in f.parts:
                z.write(f, f.relative_to(kit))
    assert 'KIT_B64 = ""  # @@KIT@@' in src
    src = src.replace('KIT_B64 = ""  # @@KIT@@', f'KIT_B64 = "{base64.b64encode(buf.getvalue()).decode()}"')
compile(src, "cell1", "exec")  # fail here, not after a Kaggle push
nb["cells"][0]["source"] = src.splitlines(True)
json.dump(nb, open(p, "w"), indent=1)
print(f"set_run: overrides={lit}, kit={len(sys.argv) > 3} -> {p}")
