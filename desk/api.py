"""Loopback demo. Store only messages that need a human decision."""

import re
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .model import Router
from .queue import Queue


class Message(BaseModel):
    text: str = Field(min_length=1, max_length=600)


class Review(BaseModel):
    label: str = Field(min_length=1, max_length=100)


def create_app(router=None, db_path=Path("data/reviews.sqlite")):
    app = FastAPI(title="Intent Desk")
    model = router if router is not None else Router()
    queue = Queue(db_path)
    labels = [str(x) for x in model.classes]

    @app.get("/api/status")
    def status():
        return dict(
            labels=labels,
            threshold=model.threshold,
            similarity_floor=model.floor,
            metrics=model.report["metrics"],
            queue=queue.counts(),
        )

    @app.post("/api/route")
    def route(msg: Message):
        text = msg.text.strip()
        if not text or not any(x.isalpha() for x in text):
            raise HTTPException(422, "Enter a fictional support question.")
        if re.search(r"(?:\d[ -]*){7,}|[^\s@]+@[^\s@]+\.[^\s@]+", text):
            raise HTTPException(
                422, "Use fictional examples without account numbers or email addresses."
            )
        result = model.route(text)
        result["ticket_id"] = (
            queue.enqueue(text, result["predictions"]) if result["decision"] == "review" else None
        )
        return result

    @app.get("/api/tickets")
    def tickets(status: str = "pending"):
        if status not in ("pending", "resolved"):
            raise HTTPException(422, "Unknown queue")
        return queue.list(status)

    @app.post("/api/tickets/{ticket_id}/resolve")
    def resolve(ticket_id: int, review: Review):
        if review.label not in labels or not 0 < ticket_id < 2**63:
            raise HTTPException(422, "Check the ticket and selected intent.")
        try:
            return queue.resolve(ticket_id, review.label)
        except KeyError:
            raise HTTPException(404, "Ticket not found")
        except ValueError:
            raise HTTPException(409, "Already reviewed. Refresh the queue.")

    @app.get("/api/feedback.csv")
    def csv():
        return Response(
            queue.feedback_csv(),
            media_type="text/csv",
            headers={
                "Content-Disposition": 'attachment; filename="feedback.csv"',
                "Cache-Control": "no-store",
            },
        )

    @app.get("/api/evaluation")
    def evaluation():
        return model.report

    app.mount("/", StaticFiles(directory=Path(__file__).resolve().parents[1] / "web", html=True))
    return app
