"""
Export the English subtitle aligner (plan 25 stage 0) to ONNX: NVIDIA parakeet-tdt_ctc-110m (CC-BY-4.0), CTC head only.

NVIDIA ships only a .nemo (needs NeMo); the HF transformers port ctaguchi/parakeet-hf-ctc-110m-en carries the same
weights (encoder + ctc_decoder tensors verified identical to the .nemo checkpoint, same tokenizer files by hash).

    uv venv --python 3.12 && uv pip install torch --index-url https://download.pytorch.org/whl/cpu
    uv pip install transformers onnx onnxruntime numpy soundfile huggingface_hub onnxscript sentencepiece librosa
    python tools/models/export-aligner.py OUT_DIR [--ref-wav 16k.wav]

OUT_DIR (apps/desktop/resources/models/aligner-en/, gitignored) gets:
    model.onnx        fp32.  input  features [1, T, 80]  (normalized log-mel, see mel_filters.f32)
                             output logprobs [1, ceil(T/8), 1025]  (log_softmax; blank = 1024)
    model.int8.onnx   dynamic int8 of the same
    vocab.txt         the 1024 sentencepiece BPE pieces, "piece<TAB>score", line number = token id
    mel_filters.f32   80 x 257 float32, librosa slaney mel (fmin 0, fmax 8000), row-major
The app uses it as resources/models/aligner_en_int8.onnx (rename; the vocab is embedded as
main/features/subtitles/align/vocab.json, and mel_filters.f32 is only a reference now: features.ts computes the filters).
With --ref-wav it also writes ref_features.f32 / ref_logprobs.f32 for the TS parity check.
"""

import argparse
import glob
import os
import shutil

import numpy as np
import soundfile as sf
import torch
from huggingface_hub import snapshot_download
from onnxruntime.quantization import QuantType, quantize_dynamic
from transformers import AutoFeatureExtractor, ParakeetForCTC

REPO = "ctaguchi/parakeet-hf-ctc-110m-en"

ap = argparse.ArgumentParser()
ap.add_argument("out")
ap.add_argument("--ref-wav")
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)

src = snapshot_download(REPO)
model = ParakeetForCTC.from_pretrained(src).eval()
fe = AutoFeatureExtractor.from_pretrained(src)


class LogProbs(torch.nn.Module):
    def __init__(self, m):
        super().__init__()
        self.m = m

    def forward(self, features):
        return torch.log_softmax(self.m(input_features=features).logits, dim=-1)


wrapped = LogProbs(model).eval()
dummy = torch.randn(1, 800, 80)
fp32 = os.path.join(args.out, "model.onnx")
with torch.no_grad():
    torch.onnx.export(
        wrapped,
        (dummy,),
        fp32,
        input_names=["features"],
        output_names=["logprobs"],
        dynamic_axes={"features": {1: "T"}, "logprobs": {1: "Tout"}},
        opset_version=17,
        dynamo=False,
    )
quantize_dynamic(fp32, os.path.join(args.out, "model.int8.onnx"), weight_type=QuantType.QInt8)

shutil.copy(glob.glob(os.path.join(src, "*tokenizer.vocab"))[0], os.path.join(args.out, "vocab.txt"))
fe.mel_filters.numpy().astype("<f4").tofile(os.path.join(args.out, "mel_filters.f32"))

if args.ref_wav:
    wav, sr = sf.read(args.ref_wav, dtype="float32")
    assert sr == 16000, "reference wav must be 16 kHz mono"
    # the extractor's last frame is masked padding and we run without a mask, so keep floor(N / 160) frames
    feats = fe(wav, sampling_rate=16000, return_tensors="pt")["input_features"][:, : len(wav) // 160]
    with torch.no_grad():
        lp = wrapped(feats)
    import onnxruntime as ort

    for name in ("model.onnx", "model.int8.onnx"):
        o = ort.InferenceSession(os.path.join(args.out, name), providers=["CPUExecutionProvider"]).run(
            None, {"features": feats.numpy()}
        )[0]
        print(name, "max |logprob diff| vs torch:", float(np.abs(o - lp.numpy()).max()),
              "argmax equal:", float((o.argmax(-1) == lp.numpy().argmax(-1)).mean()))
    feats.numpy().astype("<f4").tofile(os.path.join(args.out, "ref_features.f32"))
    lp.numpy().astype("<f4").tofile(os.path.join(args.out, "ref_logprobs.f32"))
    ids = lp.argmax(-1)[0].tolist()
    print("features", tuple(feats.shape), "logprobs", tuple(lp.shape))
    print("greedy ids:", ids[:40])
