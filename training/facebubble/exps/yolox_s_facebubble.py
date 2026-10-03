"""YOLOX-S exp for face/bubble/text_free. Every number comes from the JSON that train_yolox.py writes
(path in $FB_EXP_JSON), so config.yaml stays the only place tunables live."""
import json
import os

from yolox.exp import Exp as MyExp


class Exp(MyExp):
    def __init__(self):
        super().__init__()
        for k, v in json.load(open(os.environ["FB_EXP_JSON"])).items():
            if k == "eval_interval":
                continue
            setattr(self, k, tuple(v) if isinstance(v, list) else v)
        for k in ("degrees", "shear", "translate"):  # YOLOX get_aug_params accepts a float or a pair, never an int
            setattr(self, k, float(getattr(self, k)))
        self.enable_mixup = self.mixup_prob > 0
        self.exp_name = "run"

    # We evaluate ourselves (src/evaluate.py). YOLOX's trainer forces eval_interval = 1 once mosaic stops, which runs
    # its COCO evaluator every late epoch (and hung a 2-GPU smoke run); this property makes that assignment a no-op.
    @property
    def eval_interval(self):
        return 10 ** 9

    @eval_interval.setter
    def eval_interval(self, _):
        pass
