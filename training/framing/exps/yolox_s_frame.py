"""YOLOX reads all frame-model parameters from the JSON written by train_yolox.py."""
import json
import os
from yolox.exp import Exp as MyExp


class Exp(MyExp):
    def __init__(self):
        super().__init__()
        for key, value in json.load(open(os.environ["PANEL_EXP_JSON"])).items():
            setattr(self, key, tuple(value) if isinstance(value, list) else value)
        self.enable_mixup = self.mixup_prob > 0
        self.exp_name = "run"

    @property
    def eval_interval(self):
        return 10 ** 9

    @eval_interval.setter
    def eval_interval(self, _):
        pass
