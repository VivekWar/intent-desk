PY := .venv/bin/python
.PHONY: setup fetch test demo view
setup: .venv/.ready
.venv/.ready: requirements.lock
	test -x $(PY) || uv venv --python 3.12 .venv
	uv pip sync --python $(PY) requirements.lock
	touch $@
fetch: setup
	$(PY) fetch.py
test: setup
	$(PY) -m pytest -q
PORT ?= 8097
demo: fetch
	$(PY) -m desk.embed
	$(PY) -m desk.train
view: setup
	@test -f build/evaluation.json || { echo "Run make demo first"; exit 1; }
	$(PY) -m uvicorn desk.api:create_app --factory --host 127.0.0.1 --port $(PORT)
