#!/usr/bin/env bash
# Builds development copies of the text models from Apache-2.0 upstreams. Generated models are gitignored.
#   ppocrv5_det.onnx     PP-OCRv5 mobile text detector (multilingual: finds any script)
#   ppocrv5_en_rec.onnx  PP-OCRv5 English mobile recognizer (its dictionary is main/ml/ppocrv5EnDict.json)
# Not built here: anime_lama_fp32.onnx, the inpainter the app runs. It is dreMaz's AnimeMangaInpainting weights
# (github.com/Sanster/models, MIT) refolded into Carve/LaMa-ONNX's fp32 graph (Apache-2.0); the refold script is
# not in the repo yet.
# PYTHON picks the interpreter (pyenv with no global version: PYTHON=~/.pyenv/versions/<v>/bin/python).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT="$ROOT/resources/models"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
PADDLE_MODELS=https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0

fetch() { curl --fail --location --retry 3 -o "$1" "$2"; }

# paddle2onnx is build-only; it is not an application dependency, so it lives in a throwaway venv.
# Both models ship in Paddle 3's inference.json format, which needs paddle2onnx 2.x together with paddle.
"${PYTHON:-python3}" -m venv "$WORK/venv"
"$WORK/venv/bin/pip" install --quiet --disable-pip-version-check paddlepaddle==3.3.0 paddle2onnx==2.1.0 packaging

convert() { # <upstream model name> <output file>
  fetch "$WORK/$1.tar" "$PADDLE_MODELS/$1_infer.tar"
  tar -xf "$WORK/$1.tar" -C "$WORK"
  "$WORK/venv/bin/paddle2onnx" --model_dir "$WORK/$1_infer" --model_filename inference.json --params_filename inference.pdiparams --save_file "$OUT/$2" --opset_version 17
}
convert PP-OCRv5_mobile_det ppocrv5_det.onnx
convert en_PP-OCRv5_mobile_rec ppocrv5_en_rec.onnx

sha256sum "$OUT/ppocrv5_det.onnx" "$OUT/ppocrv5_en_rec.onnx"
