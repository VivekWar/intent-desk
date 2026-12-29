from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient

from desk.api import create_app
from desk.dataset import key, splits, unique_rows
from desk.encoder import pool
from desk.model import Router, calibrate, gates, tune_gate
from desk.train import reliability


def test_no_normalized_duplicates_or_label_conflicts():
    rows = [("Hello?", "x"), ("Hello!", "x"), ("Lost?", "y"), ("Lost", "z"), ("SHIP now!", "s")]
    assert unique_rows(rows, ["ship NOW"]) == [("Hello?", "x")]
    assert key("  Lost... CARD ") == "lost card"


def test_padding_is_ignored():
    rows = np.array([[[3, 4], [999, 999]], [[0, 0], [0, 0]]], dtype=float)
    mask = np.array([[1, 0], [1, 1]])
    np.testing.assert_allclose(pool(rows, mask), [[0.6, 0.8], [0, 0]])


def test_weak_similarity_blocks_even_confident_predictions():
    prob = np.array([[0.99, 0.01], [0.60, 0.40], [0.8, 0.2]])
    assert gates(prob, np.array([0.1, 0.95, 0.7]), 0.8, 0.7).tolist() == [False, False, True]


def test_no_tuning_solution_defers():
    probs = np.tile([0.95, 0.05], (100, 1))
    floor, similarity = tune_gate(probs, np.ones(100), np.zeros(100, dtype=bool))
    assert floor == 1 and not gates(probs, np.ones(100), floor, similarity).any()


def test_tempering_and_reliability():
    logits = np.tile([4.0, 0.0], (100, 1))
    labels = np.array([0] * 75 + [1] * 25)
    assert calibrate(logits, labels) > 1
    assert reliability(np.tile([0.75, 0.25], (100, 1)), labels) == pytest.approx(0)


@pytest.fixture()
def client(tmp_path):
    fake = SimpleNamespace(
        classes=["card", "refund"], threshold=0.7, floor=0.5, report={"metrics": {}}
    )
    fake.route = lambda x: dict(
        decision="routed" if x == "card" else "review",
        predictions=[{"label": "refund", "score": 0.51}, {"label": "card", "score": 0.49}],
    )
    with TestClient(create_app(fake, tmp_path / "db.sqlite")) as c:
        yield c


@pytest.mark.parametrize("text", ["   ", "x" * 601, "person@example.org", "This is 1234-5678-9012"])
def test_invalid_inputs_are_not_saved(client, text):
    assert client.post("/api/route", json={"text": text}).status_code == 422
    assert client.get("/api/tickets").json() == []


def test_review_lifecycle_and_feedback(client):
    assert client.post("/api/route", json={"text": "card"}).json()["ticket_id"] is None
    auto = client.post("/api/route", json={"text": "Can you help?"}).json()
    rows = client.get("/api/tickets").json()
    assert len(rows) == 1 and rows[0]["id"] == auto["ticket_id"]
    path = f"/api/tickets/{rows[0]['id']}/resolve"
    assert client.post(path, json={"label": "unknown"}).status_code == 422
    assert client.post(path, json={"label": "card"}).json()["resolution"] == "card"
    assert client.post(path, json={"label": "refund"}).status_code == 409
    assert client.get("/api/tickets").json() == []
    assert client.get("/api/status").json()["queue"] == dict(pending=0, resolved=1)
    assert "Can you help?" in client.get("/api/feedback.csv").text
    assert client.post("/api/tickets/1234/resolve", json={"label": "card"}).status_code == 404


@pytest.mark.skipif(not Path("build/evaluation.json").exists(), reason="Need make demo")
def test_saved_model_and_split_integrity():
    router = Router()
    groups = [{key(t) for t in texts} for texts, _ in splits()]
    assert sum(map(len, groups)) == len(set.union(*groups))
    assert len(router.classes) == 77
    route = router.route("Where is my card?")
    assert route["decision"] == "routed" and route["predictions"][0]["label"] == "card_arrival"
    assert router.route("Can I book a sightseeing tour in Spain?")["decision"] == "review"
    assert all(key(r["text"]) in groups[0] for r in route["examples"])
    m = router.report["metrics"]
    assert 1 - m["reviewed"] / m["test_size"] == pytest.approx(m["coverage"])
    assert m["accuracy"] > m["baseline_accuracy"]
