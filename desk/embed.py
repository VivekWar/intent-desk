"""Cache the fixed dataset embeddings. Calibration and evaluation mirror single calls."""

import hashlib
from pathlib import Path

import numpy as np

from .dataset import splits
from .encoder import Encoder


def fingerprint(texts):
    return hashlib.sha256("\0".join(texts).encode()).hexdigest()


def main():
    Path("build").mkdir(exist_ok=True)
    encoder = Encoder()
    for i, (texts, _) in enumerate(splits()):
        output = Path(f"build/part-{i}.npz")
        digest = fingerprint(texts)
        if output.is_file():
            with np.load(output, allow_pickle=False) as saved:
                if saved["fingerprint"].item() == digest:
                    continue
        value = encoder.encode(texts, 48 if i == 0 else 1)
        np.savez(output, x=value, fingerprint=digest)
        print(i, value.shape, flush=True)


if __name__ == "__main__":
    main()
