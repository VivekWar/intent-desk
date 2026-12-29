"""Download the pinned public inputs. Never replace an existing file on mismatch."""

import hashlib
import subprocess
from pathlib import Path

BANK = "https://raw.githubusercontent.com/PolyAI-LDN/task-specific-datasets/master/banking_data/"
MINI = "https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/1110a243fdf4706b3f48f1d95db1a4f5529b4d41/"
FILES = {
    "train.csv": (
        BANK + "train.csv",
        "b06e26ac675513959a63135f11b94ea7786ed02da65db93a5650d8838cbc664b",
    ),
    "test.csv": (
        BANK + "test.csv",
        "d12d6e3bc4c3103966ae786dc435913c0c563dfa328f5a3646d0e62cfeeb474d",
    ),
    "tokenizer.json": (
        MINI + "tokenizer.json",
        "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037",
    ),
    "model_quint8_avx2.onnx": (
        MINI + "onnx/model_quint8_avx2.onnx",
        "b941bf19f1f1283680f449fa6a7336bb5600bdcd5f84d10ddc5cd72218a0fd21",
    ),
}


def fetch(path, url, digest):
    path.parent.mkdir(exist_ok=True, parents=True)
    src = path if path.is_file() else path.with_suffix(".partial")
    if src != path:
        subprocess.run(
            [
                "curl",
                "-q",
                "--proto",
                "=https",
                "--retry",
                "3",
                "-fsSL",
                "--max-time",
                "300",
                url,
                "-o",
                str(src),
            ],
            check=True,
        )
    with src.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != digest:
            raise ValueError(f"Checksum mismatch in {src}")
    if src != path:
        src.replace(path)


if __name__ == "__main__":
    for file, (url, digest) in FILES.items():
        fetch(Path("data") / file, url, digest)
