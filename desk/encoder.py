"""Generate local sentence embeddings with mask-aware pooling."""

from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer


def pool(hidden, mask):
    weights = mask[..., None].astype(np.float32)
    x = (hidden * weights).sum(axis=1) / np.maximum(weights.sum(axis=1), 1)
    return x / np.maximum(np.linalg.norm(x, axis=1, keepdims=True), 1e-12)


class Encoder:
    def __init__(self, folder=Path("data")):
        self.tokenizer = Tokenizer.from_file(str(folder / "tokenizer.json"))
        self.tokenizer.enable_padding(pad_id=0, pad_token="[PAD]")
        self.tokenizer.enable_truncation(max_length=128)
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 4
        opts.inter_op_num_threads = 1
        self.model = ort.InferenceSession(
            str(folder / "model_quint8_avx2.onnx"), opts, providers=["CPUExecutionProvider"]
        )

    def encode(self, texts, batch_size=48):
        if not len(texts):
            return np.empty((0, 384), dtype=np.float32)
        order = np.argsort([len(text) for text in texts], kind="stable")
        output = np.empty((len(order), 384), dtype=np.float32)
        for start in range(0, len(order), batch_size):
            part = order[start : start + batch_size]
            batch = self.tokenizer.encode_batch([texts[i] for i in part])
            ids = np.array([x.ids for x in batch], dtype=np.int64)
            mask = np.array([x.attention_mask for x in batch], dtype=np.int64)
            (hidden,) = self.model.run(
                None, dict(input_ids=ids, attention_mask=mask, token_type_ids=np.zeros_like(ids))
            )
            output[part] = pool(hidden, mask)
        return output
