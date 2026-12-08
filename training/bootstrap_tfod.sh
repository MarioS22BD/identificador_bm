#!/usr/bin/env bash
set -euo pipefail

PYTHON_BIN="${PYTHON_BIN:-python3}"
TF_MODELS_DIR="${TF_MODELS_DIR:-$HOME/tensorflow/models}"
TF_MODELS_TAG="v2.15.0"
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

"$PYTHON_BIN" - <<'PY'
import sys
if sys.version_info[:2] not in {(3, 10), (3, 11)}:
    raise SystemExit("Usa Python 3.10 u 3.11 en WSL2/Linux/Colab para este entorno TensorFlow.")
PY

if ! command -v protoc >/dev/null 2>&1; then
    printf '%s\n' "Falta protoc. En Ubuntu/WSL ejecuta: sudo apt-get update && sudo apt-get install -y protobuf-compiler"
    exit 2
fi

if [ ! -d "$TF_MODELS_DIR/research/object_detection" ]; then
    mkdir -p "$(dirname "$TF_MODELS_DIR")"
    git clone --depth 1 --branch "$TF_MODELS_TAG" https://github.com/tensorflow/models.git "$TF_MODELS_DIR"
fi

cd "$TF_MODELS_DIR/research"
protoc object_detection/protos/*.proto --python_out=.
cp object_detection/packages/tf2/setup.py .
"$PYTHON_BIN" -m pip install --upgrade pip
"$PYTHON_BIN" -m pip install -r "$PROJECT_DIR/training/requirements.txt"
"$PYTHON_BIN" -m pip install --use-feature=2020-resolver .
"$PYTHON_BIN" object_detection/builders/model_builder_tf2_test.py
printf '\n%s\n' "TensorFlow Object Detection API quedó instalado en este entorno."
