# Intent Desk

Local support intake for 77 intents from Banking77. No money operations or financial advice. Demo should use fictional messages only. API returns JSON. Errors have detail. Vanilla browser assets in web/ served on same origin.
- GET /api/status returns {labels: string[], threshold: number, metrics: {test_size, accuracy, macro_f1, baseline_accuracy, coverage, routed_accuracy, reviewed, model, p95_ms}, queue:{pending,resolved}}. Ratios 0..1, reviewed is a count. p95_ms is local single-query latency.
- POST /api/route {text:string} returns {decision:"routed"|"review",ticket_id:int|null, predictions:[{label,score} top three],threshold:number, examples:[{text,label,similarity} up to three],latency_ms:number}. If review, server has automatically saved ticket. Confidence, similarity are fractions. No user chat replies or financial advice.
- GET /api/tickets?status=pending or resolved returns array of {id:int,text,created_at,predictions:[{label,score}],resolution:string|null,resolved_at:string|null}. Most recent first.
- POST /api/tickets/{id}/resolve {label:string} returns updated ticket. Unknown label 422, already resolved 409.
- GET /api/feedback.csv download reviewed records.
- GET /api/evaluation returns {metrics: same as status, confusions:[{actual,predicted,count}], curve:[{threshold,coverage,accuracy}]} where accuracy is for routed cases. The stress tests are offline, on the official in-domain test set.
- desk/queue.py exports Queue(path) SQLite class methods enqueue(text, predictions) -> int, list(status) -> list[dict], resolve(ticket_id, label) -> dict, counts() -> {pending:int,resolved:int}, feedback_csv() -> str. resolve raises KeyError if missing and ValueError on conflict. Server validates allowed labels. No global singleton. Use UTC times. Human feedback is stored separately, never in training/test automatically.
