from __future__ import annotations

import csv
import io
import json
import multiprocessing
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

import pytest

from desk.queue import Queue

SAMPLE_PREDICTIONS = [
    {"label": "card_arrival", "score": 0.42},
    {"label": "card_not_working", "score": 0.31},
    {"label": "lost_or_stolen_card", "score": 0.12},
]


def _parse_utc(value: str) -> datetime:
    assert value.endswith("Z"), f"Expected UTC Z timestamp, got {value!r}"
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    assert parsed.tzinfo == timezone.utc
    return parsed


def _parse_csv(content: str) -> list[dict[str, str]]:
    return list(csv.DictReader(io.StringIO(content, newline="")))


def _mp_resolve_worker(
    db_path: str,
    ticket_id: int,
    label: str,
    barrier: multiprocessing.synchronize.Barrier,
    result_queue: multiprocessing.Queue[tuple[str, str]],
) -> None:
    barrier.wait()
    queue = Queue(db_path)
    try:
        resolved = queue.resolve(ticket_id, label)
    except ValueError:
        result_queue.put(("conflict", label))
    else:
        result_queue.put(("ok", f"{resolved['resolution']}|{resolved['resolved_at']}"))


def test_empty_queue_and_lifecycle(tmp_path: Path) -> None:
    queue = Queue(tmp_path / "nested" / "queue.db")

    assert queue.counts() == {"pending": 0, "resolved": 0}
    assert queue.list("pending") == []
    assert queue.list("resolved") == []
    empty_csv = queue.feedback_csv()
    assert empty_csv.startswith("id,text,created_at,predictions,resolution,resolved_at")
    assert _parse_csv(empty_csv) == []

    first_id = queue.enqueue("Where is my replacement card?", SAMPLE_PREDICTIONS)
    second_id = queue.enqueue(
        "My card was declined at a store.", [{"label": "declined_card_payment", "score": 0.5}]
    )

    assert isinstance(first_id, int)
    assert isinstance(second_id, int)
    assert second_id > first_id
    assert queue.counts() == {"pending": 2, "resolved": 0}

    pending = queue.list("pending")
    assert [row["id"] for row in pending] == [second_id, first_id]
    assert set(pending[0].keys()) == {
        "id",
        "text",
        "created_at",
        "predictions",
        "resolution",
        "resolved_at",
    }
    assert pending[1]["predictions"] == SAMPLE_PREDICTIONS
    assert pending[1]["resolution"] is None
    assert pending[1]["resolved_at"] is None
    _parse_utc(pending[1]["created_at"])

    # Returned objects must be independent copies.
    pending[1]["predictions"][0]["label"] = "mutated"
    assert queue.list("pending")[1]["predictions"][0]["label"] == "card_arrival"

    # Resolve out of creation order so most-recently-resolved ordering is checked.
    resolved_second = queue.resolve(second_id, "declined_card_payment")
    time.sleep(0.002)
    resolved_first = queue.resolve(first_id, "card_arrival")

    assert resolved_second["resolution"] == "declined_card_payment"
    assert resolved_first["resolution"] == "card_arrival"
    assert _parse_utc(resolved_second["resolved_at"]) >= _parse_utc(resolved_second["created_at"])
    assert _parse_utc(resolved_first["resolved_at"]) >= _parse_utc(resolved_second["resolved_at"])

    assert queue.counts() == {"pending": 0, "resolved": 2}
    assert queue.list("pending") == []
    assert [row["id"] for row in queue.list("resolved")] == [first_id, second_id]


def test_resolve_missing_and_retry_cannot_overwrite(tmp_path: Path) -> None:
    queue = Queue(tmp_path / "queue.db")

    with pytest.raises(KeyError):
        queue.resolve(999, "card_arrival")

    ticket_id = queue.enqueue("Need help with a transfer", SAMPLE_PREDICTIONS)
    original = queue.resolve(ticket_id, "pending_transfer")

    with pytest.raises(ValueError):
        queue.resolve(ticket_id, "cancel_transfer")

    with pytest.raises(ValueError):
        queue.resolve(ticket_id, "pending_transfer")

    stored = queue.list("resolved")
    assert len(stored) == 1
    assert stored[0]["resolution"] == original["resolution"]
    assert stored[0]["resolved_at"] == original["resolved_at"]


def test_input_validation(tmp_path: Path) -> None:
    queue = Queue(tmp_path / "queue.db")
    ticket_id = queue.enqueue("Valid text", [])

    with pytest.raises(ValueError):
        queue.list("all")

    with pytest.raises(TypeError):
        queue.enqueue(123, SAMPLE_PREDICTIONS)  # type: ignore[arg-type]

    with pytest.raises(TypeError):
        queue.enqueue("Bad preds", "card_arrival")  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        queue.enqueue("Missing score", [{"label": "card_arrival"}])

    with pytest.raises(TypeError):
        queue.enqueue("Bool score", [{"label": "card_arrival", "score": True}])

    with pytest.raises(ValueError):
        queue.enqueue("NaN score", [{"label": "card_arrival", "score": float("nan")}])

    with pytest.raises(ValueError):
        queue.resolve(True, "card_arrival")  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        queue.resolve(ticket_id, "   ")


def test_persistence_across_instances_and_no_singleton(tmp_path: Path) -> None:
    db_a = tmp_path / "a.db"
    db_b = tmp_path / "b.db"

    queue_a1 = Queue(db_a)
    t1 = queue_a1.enqueue("First ticket", SAMPLE_PREDICTIONS)
    t2 = queue_a1.enqueue("Second ticket", [{"label": "pin_blocked", "score": 0.6}])
    resolved_t1 = queue_a1.resolve(t1, "card_arrival")
    del queue_a1

    queue_a2 = Queue(db_a)
    assert queue_a2.counts() == {"pending": 1, "resolved": 1}
    assert [row["id"] for row in queue_a2.list("pending")] == [t2]
    resolved_rows = queue_a2.list("resolved")
    assert resolved_rows == [resolved_t1]
    t3 = queue_a2.enqueue("Third ticket", [{"label": "top_up_failed", "score": 0.4}])
    assert t3 > t2

    queue_b = Queue(db_b)
    assert queue_b.counts() == {"pending": 0, "resolved": 0}
    assert queue_b.list("pending") == []
    assert queue_b.list("resolved") == []

    csv_rows = _parse_csv(queue_a2.feedback_csv())
    assert len(csv_rows) == 1
    assert int(csv_rows[0]["id"]) == t1
    assert csv_rows[0]["resolution"] == "card_arrival"

    mem_a = Queue(":memory:")
    mem_b = Queue(":memory:")
    mem_id = mem_a.enqueue("In-memory ticket", SAMPLE_PREDICTIONS)
    assert mem_id == 1
    assert mem_a.counts() == {"pending": 1, "resolved": 0}
    assert mem_b.counts() == {"pending": 0, "resolved": 0}


def test_concurrent_resolve_shared_instance(tmp_path: Path) -> None:
    queue = Queue(tmp_path / "queue.db")
    ticket_id = queue.enqueue("Concurrent resolve target", SAMPLE_PREDICTIONS)
    workers = 16
    barrier = threading.Barrier(workers)

    def attempt(index: int) -> tuple[str, dict[str, object] | str]:
        label = f"intent_{index}"
        barrier.wait()
        try:
            return ("ok", queue.resolve(ticket_id, label))
        except ValueError:
            return ("conflict", label)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(attempt, range(workers)))

    winners = [payload for status, payload in results if status == "ok"]
    conflicts = [payload for status, payload in results if status == "conflict"]
    assert len(winners) == 1
    assert len(conflicts) == workers - 1

    winner = winners[0]
    assert isinstance(winner, dict)

    reopened = Queue(tmp_path / "queue.db")
    assert reopened.counts() == {"pending": 0, "resolved": 1}
    assert reopened.list("resolved") == [winner]


def test_concurrent_resolve_separate_instances(tmp_path: Path) -> None:
    db_path = tmp_path / "queue.db"
    setup_queue = Queue(db_path)
    ticket_id = setup_queue.enqueue("Multi-instance race", SAMPLE_PREDICTIONS)
    workers = 12
    barrier = threading.Barrier(workers)

    def attempt(index: int) -> tuple[str, dict[str, object] | str]:
        barrier.wait()
        queue = Queue(db_path)
        label = f"reviewer_label_{index}"
        try:
            return ("ok", queue.resolve(ticket_id, label))
        except ValueError:
            return ("conflict", label)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(attempt, range(workers)))

    winners = [payload for status, payload in results if status == "ok"]
    assert len(winners) == 1
    assert len(results) - len(winners) == workers - 1

    reopened = Queue(db_path)
    assert reopened.counts() == {"pending": 0, "resolved": 1}
    assert reopened.list("resolved") == [winners[0]]


def test_concurrent_enqueue_and_resolve(tmp_path: Path) -> None:
    db_path = tmp_path / "queue.db"
    queue = Queue(db_path)
    preloaded = [queue.enqueue(f"seed {i}", SAMPLE_PREDICTIONS) for i in range(20)]
    new_per_producer = 10
    producers = 4

    def produce(producer_id: int) -> list[int]:
        local = Queue(db_path)
        return [
            local.enqueue(f"p{producer_id}-msg{i}", SAMPLE_PREDICTIONS)
            for i in range(new_per_producer)
        ]

    def consume(ticket_id: int) -> str:
        local = Queue(db_path)
        return local.resolve(ticket_id, f"resolved_{ticket_id}")["resolution"]

    with ThreadPoolExecutor(max_workers=12) as pool:
        producer_futures = [pool.submit(produce, pid) for pid in range(producers)]
        consumer_futures = [pool.submit(consume, tid) for tid in preloaded]
        produced_ids = [tid for f in producer_futures for tid in f.result()]
        resolved_labels = [f.result() for f in consumer_futures]

    assert len(set(produced_ids)) == producers * new_per_producer
    assert len(resolved_labels) == len(preloaded)
    assert queue.counts() == {
        "pending": producers * new_per_producer,
        "resolved": len(preloaded),
    }


def test_multiprocess_concurrent_resolve(tmp_path: Path) -> None:
    db_path = tmp_path / "mp_queue.db"
    ticket_id = Queue(db_path).enqueue("Process race", SAMPLE_PREDICTIONS)
    ctx = multiprocessing.get_context("spawn")
    workers = 6
    barrier = ctx.Barrier(workers)
    result_queue = ctx.Queue()

    processes = [
        ctx.Process(
            target=_mp_resolve_worker,
            args=(str(db_path), ticket_id, f"proc_{i}", barrier, result_queue),
        )
        for i in range(workers)
    ]
    for proc in processes:
        proc.start()
    for proc in processes:
        proc.join(timeout=30)
        assert proc.exitcode == 0

    outcomes = [result_queue.get(timeout=5) for _ in range(workers)]
    winners = [payload for status, payload in outcomes if status == "ok"]
    conflicts = [payload for status, payload in outcomes if status == "conflict"]
    assert len(winners) == 1
    assert len(conflicts) == workers - 1

    winner_resolution, winner_resolved_at = winners[0].split("|", 1)
    stored = Queue(db_path).list("resolved")
    assert len(stored) == 1
    assert stored[0]["resolution"] == winner_resolution
    assert stored[0]["resolved_at"] == winner_resolved_at


def test_feedback_csv_multiline_and_formula_injection_protection(tmp_path: Path) -> None:
    queue = Queue(tmp_path / "queue.db")

    # Pending ticket must not appear in feedback CSV.
    queue.enqueue("Still pending", SAMPLE_PREDICTIONS)

    multiline_text = 'First line\n=SUM(A1:A2),"quoted"\r\nthird\rfourth line'
    cases = [
        ("=SUM(A1:A2)", "label_eq"),
        ("+cmd|' /C calc'!A0", "label_plus"),
        ("-2+3", "label_minus"),
        ("@SUM(1+1)", "label_at"),
        ("\t=1+1", "label_tab"),
        ("\r=1+1", "label_cr"),
        ("\n=1+1", "label_lf"),
        ("   =1+1", "label_spaces"),
        ("\u00a0+1+1", "label_nbsp"),
        ('=HYPERLINK("https://example.test","click")\nsecond line', "=evil_label"),
        (multiline_text, "+evil_label"),
    ]

    expected_by_id: dict[int, tuple[str, str]] = {}
    for text, resolution in cases:
        tid = queue.enqueue(text, [{"label": "=pred_evil", "score": 0.75}])
        queue.resolve(tid, resolution)
        expected_by_id[tid] = (text, resolution)

    csv_content = queue.feedback_csv()
    rows = _parse_csv(csv_content)
    assert len(rows) == len(cases)

    dangerous_prefixes = ("=", "+", "-", "@", "\t", "\r", "\n")
    for row in rows:
        tid = int(row["id"])
        original_text, original_resolution = expected_by_id[tid]

        assert not row["text"].startswith(dangerous_prefixes)
        assert not row["text"].lstrip().startswith(("=", "+", "-", "@"))
        assert not row["resolution"].startswith(dangerous_prefixes)
        assert not row["resolution"].lstrip().startswith(("=", "+", "-", "@"))

        if original_text == multiline_text:
            assert row["text"] == multiline_text
        else:
            assert row["text"] == f"'{original_text}"

        if original_resolution.startswith(dangerous_prefixes):
            assert row["resolution"] == f"'{original_resolution}"
        else:
            assert row["resolution"] == original_resolution

        parsed_predictions = json.loads(row["predictions"])
        assert parsed_predictions == [{"label": "=pred_evil", "score": 0.75}]
        assert not row["predictions"].startswith(dangerous_prefixes)
        _parse_utc(row["created_at"])
        _parse_utc(row["resolved_at"])
