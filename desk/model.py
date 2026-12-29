"""Combine sparse lexical and transformer features, then decide when to defer."""

import json
import time
from pathlib import Path

import numpy as np
from scipy import sparse
from scipy.optimize import minimize_scalar
from scipy.special import log_softmax, softmax
from sklearn.feature_extraction.text import TfidfVectorizer

from .encoder import Encoder


class Features:
    def __init__(self):
        self.word = TfidfVectorizer(ngram_range=(1, 2), sublinear_tf=True, dtype=np.float32)
        self.char = TfidfVectorizer(
            analyzer="char_wb", ngram_range=(3, 5), min_df=3, sublinear_tf=True, dtype=np.float32
        )

    def fit(self, texts):
        self.word.fit(texts)
        self.char.fit(texts)
        return self

    def transform(self, texts):
        return sparse.hstack([self.word.transform(texts), self.char.transform(texts)], format="csr")


def combine(lexical, dense):
    return sparse.hstack([lexical, sparse.csr_matrix(dense * 1.8)], format="csr")


def calibrate(logits, targets):
    def nll(log_temperature):
        return -log_softmax(logits / np.exp(log_temperature), axis=1)[
            np.arange(len(targets)), targets
        ].mean()

    fit = minimize_scalar(nll, method="bounded", bounds=(-5, 2))
    return float(np.exp(fit.x))


def gates(probs, affinity, threshold, floor):
    return (probs.max(axis=1) >= threshold) & (affinity >= floor)


def tune_gate(probs, affinity, correct, goal=0.95):
    """Maximize automation on the tuning split subject to empirical precision."""
    floor = float(np.quantile(affinity, 0.02))
    for cutoff in np.arange(20, 100) / 100:
        chosen = gates(probs, affinity, cutoff, floor)
        if chosen.sum() >= 50 and correct[chosen].mean() >= goal:
            return float(cutoff), floor
    return 1.0, floor


class Router:
    def __init__(self, root=Path(".")):
        self.report = json.loads((root / "build/evaluation.json").read_text())
        self.encoder = Encoder(root / "data")
        with np.load(root / "build/router.npz", allow_pickle=False) as a:
            self.classes = a["classes"]
            self.weights = a["weights"]
            self.bias = a["bias"]
            self.vectors = a["vectors"]
            self.texts, self.targets = a["texts"].tolist(), a["targets"]
        self.features = Features().fit(self.texts)
        self.threshold = self.report["threshold"]
        self.floor = self.report["similarity_floor"]
        self.temperature = self.report["temperature"]

    def route(self, text):
        start = time.perf_counter()
        dense = self.encoder.encode([text])
        feat = combine(self.features.transform([text]), dense)
        logits = feat @ self.weights.T + self.bias
        probs = softmax(logits / self.temperature, axis=1)
        similarities = self.vectors @ dense[0]
        nearest = np.argsort(-similarities, kind="stable")[:3]
        confident = bool(
            gates(probs, np.array([similarities[nearest[0]]]), self.threshold, self.floor)[0]
        )
        predictions = [
            {"label": str(self.classes[i]), "score": float(probs[0, i])}
            for i in np.argsort(-probs[0])[:3]
        ]
        examples = [
            {
                "text": self.texts[i],
                "label": str(self.targets[i]),
                "similarity": float(similarities[i]),
            }
            for i in nearest
        ]
        return dict(
            decision="routed" if confident else "review",
            predictions=predictions,
            examples=examples,
            threshold=self.threshold,
            similarity_floor=self.floor,
            latency_ms=round((time.perf_counter() - start) * 1000, 2),
        )
