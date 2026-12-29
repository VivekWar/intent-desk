from __future__ import annotations

import csv
import io
import json
import math
import sqlite3
import threading
import time
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

__all__ = ["Queue"]

_BUSY_TIMEOUT_MS = 30_000
_INIT_MAX_ATTEMPTS = 50
_VALID_STATUSES = frozenset({"pending", "resolved"})
_FORMULA_PREFIXES = ("=", "+", "-", "@", "\t", "\r", "\n")
_CSV_FORMULA_STRIP_PREFIXES = ("=", "+", "-", "@")
_CSV_HEADERS = (
    "id",
    "text",
    "created_at",
    "predictions",
    "resolution",
    "resolved_at",
)

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    predictions_json TEXT NOT NULL,
    resolution TEXT,
    resolved_at TEXT,
    CHECK (
        (resolution IS NULL AND resolved_at IS NULL)
        OR (resolution IS NOT NULL AND resolved_at IS NOT NULL)
    )
)
"""

_INDEX_PENDING_SQL = """
CREATE INDEX IF NOT EXISTS idx_tickets_resolution_created
ON tickets (resolution IS NOT NULL, created_at DESC, id DESC)
"""

_INDEX_RESOLVED_SQL = """
CREATE INDEX IF NOT EXISTS idx_tickets_resolved_at
ON tickets (resolved_at DESC, id DESC)
"""


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _normalize_predictions(
    predictions: Sequence[Mapping[str, Any]],
) -> list[dict[str, Any]]:
    if isinstance(predictions, (str, bytes, Mapping)):
        raise TypeError("predictions must be a sequence of {label, score} mappings")
    normalized: list[dict[str, Any]] = []
    for item in predictions:
        if not isinstance(item, Mapping):
            raise TypeError("each prediction must be a mapping with label and score")
        if "label" not in item or "score" not in item:
            raise ValueError("each prediction must contain 'label' and 'score'")
        label = item["label"]
        score = item["score"]
        if not isinstance(label, str):
            raise TypeError("prediction label must be a string")
        if not isinstance(score, (int, float)) or isinstance(score, bool):
            raise TypeError("prediction score must be a number")
        score_float = float(score)
        if not math.isfinite(score_float):
            raise ValueError("prediction score must be finite")
        normalized.append({"label": label, "score": score_float})
    return normalized


def _sanitize_csv_cell(value: str) -> str:
    if not value:
        return value
    if value.startswith(_FORMULA_PREFIXES):
        return f"'{value}"
    if value.lstrip().startswith(_CSV_FORMULA_STRIP_PREFIXES):
        return f"'{value}"
    return value


def _is_lock_error(exc: sqlite3.OperationalError) -> bool:
    message = str(exc).lower()
    return "locked" in message or "busy" in message


def _row_to_ticket(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": int(row["id"]),
        "text": row["text"],
        "created_at": row["created_at"],
        "predictions": json.loads(row["predictions_json"]),
        "resolution": row["resolution"],
        "resolved_at": row["resolved_at"],
    }


class Queue:
    def __init__(self, path: str | Path) -> None:
        raw_path = str(path)
        self._is_memory = raw_path == ":memory:"
        self.path: str | Path = raw_path if self._is_memory else Path(path)
        self._memory_lock = threading.Lock()
        self._memory_conn: sqlite3.Connection | None = None

        if not self._is_memory:
            assert isinstance(self.path, Path)
            self.path.parent.mkdir(parents=True, exist_ok=True)
        else:
            conn = self._open_connection()
            self._memory_conn = conn

        self._init_db()

    def _open_connection(self) -> sqlite3.Connection:
        target = ":memory:" if self._is_memory else str(self.path)
        conn = sqlite3.connect(
            target,
            timeout=_BUSY_TIMEOUT_MS / 1000.0,
            isolation_level=None,
            check_same_thread=not self._is_memory,
        )
        conn.row_factory = sqlite3.Row
        conn.execute(f"PRAGMA busy_timeout = {_BUSY_TIMEOUT_MS}")
        return conn

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
        if self._is_memory:
            assert self._memory_conn is not None
            with self._memory_lock:
                yield self._memory_conn
            return

        conn = self._open_connection()
        try:
            yield conn
        finally:
            conn.close()

    @contextmanager
    def _write_transaction(self) -> Iterator[sqlite3.Connection]:
        with self._connection() as conn:
            conn.execute("BEGIN IMMEDIATE")
            try:
                yield conn
            except BaseException:
                if conn.in_transaction:
                    conn.execute("ROLLBACK")
                raise
            else:
                if conn.in_transaction:
                    conn.execute("COMMIT")

    def _init_db(self) -> None:
        for attempt in range(_INIT_MAX_ATTEMPTS):
            try:
                with self._connection() as conn:
                    if not self._is_memory:
                        mode = conn.execute("PRAGMA journal_mode").fetchone()
                        if mode is None or str(mode[0]).lower() != "wal":
                            conn.execute("PRAGMA journal_mode = WAL")
                    conn.execute("BEGIN IMMEDIATE")
                    try:
                        conn.execute(_SCHEMA_SQL)
                        conn.execute(_INDEX_PENDING_SQL)
                        conn.execute(_INDEX_RESOLVED_SQL)
                        conn.execute("COMMIT")
                    except BaseException:
                        if conn.in_transaction:
                            conn.execute("ROLLBACK")
                        raise
                return
            except sqlite3.OperationalError as exc:
                if not _is_lock_error(exc) or attempt == _INIT_MAX_ATTEMPTS - 1:
                    raise
                time.sleep(min(0.01 * (attempt + 1), 0.1))

    def enqueue(
        self,
        text: str,
        predictions: Sequence[Mapping[str, Any]],
    ) -> int:
        if not isinstance(text, str):
            raise TypeError("text must be a string")
        normalized = _normalize_predictions(predictions)
        predictions_json = json.dumps(
            normalized,
            ensure_ascii=False,
            allow_nan=False,
        )
        created_at = _utc_now()
        with self._write_transaction() as conn:
            cursor = conn.execute(
                """
                INSERT INTO tickets (text, created_at, predictions_json)
                VALUES (?, ?, ?)
                """,
                (text, created_at, predictions_json),
            )
            ticket_id = cursor.lastrowid
        if ticket_id is None:
            raise RuntimeError("Failed to obtain inserted ticket ID")
        return int(ticket_id)

    def list(self, status: str = "pending") -> list[dict[str, Any]]:
        if status not in _VALID_STATUSES:
            raise ValueError(f"Invalid status {status!r}; expected 'pending' or 'resolved'")
        if status == "pending":
            query = """
                SELECT id, text, created_at, predictions_json, resolution, resolved_at
                FROM tickets
                WHERE resolution IS NULL
                ORDER BY created_at DESC, id DESC
            """
        else:
            query = """
                SELECT id, text, created_at, predictions_json, resolution, resolved_at
                FROM tickets
                WHERE resolution IS NOT NULL
                ORDER BY resolved_at DESC, id DESC
            """
        with self._connection() as conn:
            rows = conn.execute(query).fetchall()
        return [_row_to_ticket(row) for row in rows]

    def resolve(self, ticket_id: int, label: str) -> dict[str, Any]:
        if not isinstance(ticket_id, int) or isinstance(ticket_id, bool):
            raise ValueError("ticket_id must be an integer")
        if not isinstance(label, str) or not label.strip():
            raise ValueError("label must be a non-empty string")
        resolved_at = _utc_now()
        with self._write_transaction() as conn:
            cursor = conn.execute(
                """
                UPDATE tickets
                SET resolution = ?, resolved_at = ?
                WHERE id = ? AND resolution IS NULL
                """,
                (label, resolved_at, ticket_id),
            )
            if cursor.rowcount == 0:
                existing = conn.execute(
                    "SELECT id FROM tickets WHERE id = ?",
                    (ticket_id,),
                ).fetchone()
                if existing is None:
                    raise KeyError(f"Ticket {ticket_id} not found")
                raise ValueError(f"Ticket {ticket_id} is already resolved")
            row = conn.execute(
                """
                SELECT id, text, created_at, predictions_json, resolution, resolved_at
                FROM tickets
                WHERE id = ?
                """,
                (ticket_id,),
            ).fetchone()
        if row is None:
            raise KeyError(f"Ticket {ticket_id} not found")
        return _row_to_ticket(row)

    def counts(self) -> dict[str, int]:
        with self._connection() as conn:
            row = conn.execute(
                """
                SELECT
                    COALESCE(SUM(CASE WHEN resolution IS NULL THEN 1 ELSE 0 END), 0) AS pending,
                    COALESCE(SUM(CASE WHEN resolution IS NOT NULL THEN 1 ELSE 0 END), 0) AS resolved
                FROM tickets
                """
            ).fetchone()
        assert row is not None
        return {
            "pending": int(row["pending"]),
            "resolved": int(row["resolved"]),
        }

    def feedback_csv(self) -> str:
        with self._connection() as conn:
            rows = conn.execute(
                """
                SELECT id, text, created_at, predictions_json, resolution, resolved_at
                FROM tickets
                WHERE resolution IS NOT NULL
                ORDER BY resolved_at DESC, id DESC
                """
            ).fetchall()

        buffer = io.StringIO(newline="")
        writer = csv.writer(
            buffer,
            lineterminator="\r\n",
            quoting=csv.QUOTE_MINIMAL,
        )
        writer.writerow(_CSV_HEADERS)
        for row in rows:
            writer.writerow(
                (
                    int(row["id"]),
                    _sanitize_csv_cell(row["text"]),
                    _sanitize_csv_cell(row["created_at"]),
                    _sanitize_csv_cell(row["predictions_json"]),
                    _sanitize_csv_cell(row["resolution"]),
                    _sanitize_csv_cell(row["resolved_at"]),
                )
            )
        return buffer.getvalue()
