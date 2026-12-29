"""Training is independent of the test scores. Use separate splits to fit temperature and routing policy."""

import json
from collections import Counter
from pathlib import Path

import numpy as np
from scipy.special import softmax
from sklearn.metrics import accuracy_score, f1_score
from sklearn.svm import LinearSVC

from .dataset import splits
from .embed import fingerprint
from .model import Features, Router, calibrate, combine, gates, tune_gate

BUILD = Path("build")


def reliability(p, y, bins=10):
    confidence = p.max(axis=1)
    match = p.argmax(axis=1) == y
    groups = np.minimum((confidence * bins).astype(int), bins - 1)
    return float(
        sum(
            mask.mean() * abs(match[mask].mean() - confidence[mask].mean())
            for i in range(bins)
            if (mask := (groups == i)).any()
        )
    )


def main():
    parts = splits()
    vectors = []
    for i, (texts, _) in enumerate(parts):
        with np.load(BUILD / f"part-{i}.npz", allow_pickle=False) as a:
            if a["fingerprint"].item() != fingerprint(texts):
                raise ValueError("Input changed. Run python -m desk.embed")
            vectors.append(a["x"])
    features = Features().fit(parts[0][0])
    lexical = [features.transform(x) for x, _ in parts]
    hybrid = [combine(l, v) for l, v in zip(lexical, vectors, strict=True)]
    base = LinearSVC(C=1.5, random_state=23, dual=True, max_iter=4000).fit(lexical[0], parts[0][1])
    clf = LinearSVC(C=1.5, random_state=23, dual=True, max_iter=4000).fit(hybrid[0], parts[0][1])
    weights = np.ascontiguousarray(clf.coef_.astype(np.float32))
    bias = clf.intercept_.astype(np.float32)
    np.savez(
        BUILD / "router.npz",
        classes=clf.classes_,
        weights=weights,
        bias=bias,
        vectors=vectors[0],
        texts=np.array(parts[0][0]),
        targets=parts[0][1],
    )

    def scores(i):
        logits = hybrid[i] @ weights.T + bias
        y = np.searchsorted(clf.classes_, parts[i][1])
        return logits, y

    def nearest(i):
        return np.concatenate(
            [(x @ vectors[0].T).max(axis=1) for x in np.array_split(vectors[i], 10)]
        )

    temperature = calibrate(*scores(1))
    logits, y = scores(2)
    probs = softmax(logits / temperature, axis=1)
    threshold, floor = tune_gate(probs, nearest(2), probs.argmax(axis=1) == y)
    logits, y = scores(3)
    probs = softmax(logits / temperature, axis=1)
    aff = nearest(3)
    pred = probs.argmax(axis=1)
    match = pred == y

    def measure(t):
        selected = gates(probs, aff, t, floor)
        return dict(
            threshold=float(t),
            coverage=float(selected.mean()),
            accuracy=float(match[selected].mean()) if selected.any() else None,
        )

    point = measure(threshold)
    routed = gates(probs, aff, threshold, floor)
    metrics = dict(
        test_size=len(y),
        accuracy=float(match.mean()),
        macro_f1=float(f1_score(y, pred, average="macro")),
        baseline_accuracy=float(accuracy_score(parts[3][1], base.predict(lexical[3]))),
        coverage=point["coverage"],
        routed_accuracy=point["accuracy"],
        reviewed=int((~routed).sum()),
        model="MiniLM + TF-IDF + linear SVM",
        p95_ms=0.0,
        ece_before=reliability(softmax(logits, axis=1), y),
        ece_after=reliability(probs, y),
        routed_errors=int((routed & ~match).sum()),
    )
    pairs = Counter(
        (str(clf.classes_[truth]), str(clf.classes_[guess]))
        for truth, guess in zip(y, pred, strict=True)
        if truth != guess
    )
    report = dict(
        metrics=metrics,
        threshold=threshold,
        similarity_floor=floor,
        temperature=temperature,
        splits=dict(
            zip(("fit", "calibration", "tuning", "test"), [len(x) for x, _ in parts], strict=True)
        ),
        confusions=[dict(actual=a, predicted=b, count=n) for (a, b), n in pairs.most_common(12)],
        curve=[
            measure(t) for t in sorted(set([i / 100 for i in range(0, 100, 5)] + [threshold, 0.99]))
        ],
    )

    def save():
        (BUILD / "evaluation.json").write_text(json.dumps(report, indent=2, allow_nan=False) + "\n")

    save()
    app = Router()
    app.route("Where is my card?")
    idx = np.random.default_rng(143).choice(len(y), 100, replace=False)
    responses = [app.route(parts[3][0][i]) for i in idx]
    for i, result in zip(idx, responses, strict=True):
        assert result["predictions"][0]["label"] == clf.classes_[pred[i]]
        assert (result["decision"] == "routed") == routed[i]
    metrics["p95_ms"] = round(float(np.percentile([r["latency_ms"] for r in responses], 95)), 2)
    save()
    print(metrics, threshold, floor, flush=True)


if __name__ == "__main__":
    main()
