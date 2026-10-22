"""The phases the notebook calls."""
import shutil
from glob import glob
from pathlib import Path

from .common import KAGGLE, load_config, log, paths
from .data import describe, load_rows, split


class Ctx:
    def __init__(self, run: dict | None = None):
        self.cfg = load_config(run)
        self.P = paths(self.cfg)
        self.P["out"].mkdir(parents=True, exist_ok=True)
        self.parts = split(load_rows(self.P, self.cfg), self.cfg)
        log(describe(self.parts))


def restore_prev(c: Ctx) -> None:
    """A previous session mounted as a kernel source: carry its checkpoints over, so training resumes."""
    for f in glob(str(KAGGLE / "input" / "**" / "out" / "*.pt"), recursive=True) + glob(str(KAGGLE / "input" / "**" / "out" / "history.json"), recursive=True):
        if not (c.P["out"] / Path(f).name).exists():
            shutil.copy(f, c.P["out"])
            log(f"restored {Path(f).name}")


def phase_train(c: Ctx) -> None:
    from .train import train

    train(c.cfg, c.parts, c.P["out"])


def phase_export(c: Ctx) -> None:
    from .export import export_blends

    export_blends(c.cfg, c.parts, c.P["out"])
