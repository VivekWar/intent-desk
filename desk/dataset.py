"""Use the full official test split. Never train on a normalized copy of a test question."""

import csv
import re
from pathlib import Path

import numpy as np
from sklearn.model_selection import train_test_split


def key(text):
    return " ".join(re.findall(r"\w+", text.casefold()))


def read_rows(path):
    with path.open(encoding="utf8", newline="") as stream:
        return [(r["text"].strip(), r["category"]) for r in csv.DictReader(stream)]


def unique_rows(rows, test_texts):
    blocked = {key(x) for x in test_texts}
    unique = {}
    conflicts = set()
    for text, y in rows:
        k = key(text)
        if not k or k in blocked:
            continue
        if k in unique and unique[k][1] != y:
            conflicts.add(k)
        unique.setdefault(k, (text, y))
    return [r for k, r in unique.items() if k not in conflicts]


def splits(folder=Path("data")):
    test = read_rows(folder / "test.csv")
    original = read_rows(folder / "train.csv")
    train = unique_rows(original, (x for x, _ in test))
    fit, dev = train_test_split(
        train, random_state=2027, stratify=[r[1] for r in train], test_size=0.20
    )
    cal, tune = train_test_split(dev, random_state=70, stratify=[r[1] for r in dev], test_size=0.50)
    parts = [fit, cal, tune, test]
    groups = [{key(x) for x, _ in rows} for rows in parts]
    if sum(map(len, groups)) != len(set.union(*groups)):
        raise ValueError("Normalized text leakage")
    return [(list(texts), np.array(labels)) for texts, labels in (zip(*rows) for rows in parts)]
