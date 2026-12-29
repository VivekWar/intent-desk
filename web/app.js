(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const DEFAULT_ROUTE_MAX_LEN = 600;

  const FICTIONAL_EXAMPLES = [
    {
      tag: "Card Delivery",
      text: "My replacement card was supposed to arrive last week, but nothing has shown up in the mail yet."
    },
    {
      tag: "Declined Payment",
      text: "My debit card was declined twice at a cafe this morning even though I have plenty of money available."
    },
    {
      tag: "Pending Transfer",
      text: "I sent a transfer to a friend yesterday and it is still stuck as pending in my activity list."
    },
    {
      tag: "ATM Fee",
      text: "There is an unexpected extra fee listed right after a cash withdrawal I made from an ATM."
    },
    {
      tag: "Exchange Rate",
      text: "How do I see the exchange rate that was used on a payment I made in a different currency?"
    },
    {
      tag: "Borderline / App",
      text: "I switched phones and noticed a notification about a card check I did not recognize—can you help sort this out?"
    }
  ];

  const state = {
    activeView: "intake",
    labels: [],
    sortedLabels: [],
    labelSet: new Set(),
    threshold: null,
    queueCounts: { pending: 0, resolved: 0 },
    queueFilter: "pending",
    queueSearch: "",
    tickets: [],
    ticketDrafts: new Map(),
    highlightTicketId: null,
    selectedExampleIdx: null,
    isRouting: false,
    lastRouteResult: null,
    statusLoaded: false,
    evalData: null,
    curvePoints: [],
    activeCurveIdx: -1,
    selectedCurveIdx: -1,
    queueReqSeq: 0,
    evalReqSeq: 0,
    statusReqSeq: 0,
    queueAbort: null,
    evalAbort: null,
    toastTimer: null
  };

  const dom = {};

  function cacheDom() {
    const ids = [
      "brand-intent-count",
      "tab-intake",
      "tab-queue",
      "tab-evaluation",
      "nav-pending-badge",
      "api-status-pill",
      "api-status-text",
      "nav-threshold-value",
      "global-refresh-btn",
      "global-alert",
      "global-alert-text",
      "global-alert-dismiss",
      "panel-intake",
      "panel-queue",
      "panel-evaluation",
      "route-form",
      "ticket-input",
      "ticket-char-count",
      "route-input-error",
      "route-submit-btn",
      "route-submit-label",
      "route-clear-btn",
      "example-chips",
      "intake-threshold-value",
      "intake-label-count",
      "intake-pending-count",
      "intake-open-queue-btn",
      "route-decision-badge",
      "route-result-empty",
      "route-result-loading",
      "route-result-body",
      "decision-banner",
      "decision-banner-title",
      "decision-banner-copy",
      "decision-banner-actions",
      "top-intent-name",
      "top-intent-slug",
      "top-intent-score",
      "result-threshold-chip",
      "result-latency-chip",
      "confidence-threshold-legend",
      "confidence-bars",
      "similar-examples",
      "queue-refresh-btn",
      "export-csv-btn",
      "queue-filter-pending",
      "queue-filter-resolved",
      "queue-count-pending",
      "queue-count-resolved",
      "queue-search",
      "queue-status-msg",
      "queue-loading",
      "queue-empty",
      "queue-empty-title",
      "queue-empty-copy",
      "queue-list",
      "eval-model-pill",
      "eval-refresh-btn",
      "eval-loading",
      "eval-content",
      "eval-kpi-grid",
      "curve-empty",
      "curve-svg-host",
      "curve-readout",
      "readout-threshold",
      "readout-coverage",
      "readout-accuracy",
      "readout-review-rate",
      "curve-table-body",
      "confusions-list",
      "toast"
    ];
    for (const id of ids) {
      dom[id] = document.getElementById(id);
    }
    dom.tabs = [dom["tab-intake"], dom["tab-queue"], dom["tab-evaluation"]];
    dom.panels = {
      intake: dom["panel-intake"],
      queue: dom["panel-queue"],
      evaluation: dom["panel-evaluation"]
    };
    dom.submitSpinner = dom["route-submit-btn"].querySelector(".btn-spinner");
  }

  /* ── Helpers ───────────────────────────────────────────────────── */

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function isFiniteNum(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function clampUnit(value) {
    if (!isFiniteNum(value)) return null;
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
  }

  function toNonNegInt(value) {
    if (!isFiniteNum(value)) return 0;
    return Math.max(0, Math.floor(value));
  }

  function fmtPct(ratio, digits = 1) {
    const c = clampUnit(ratio);
    if (c === null) return "—";
    return `${(c * 100).toFixed(digits)}%`;
  }

  function fmtThreshold(value) {
    const c = clampUnit(value);
    if (c === null) return "—";
    return c.toFixed(2);
  }

  function fmtMs(value) {
    if (!isFiniteNum(value) || value < 0) return "—";
    return value >= 100 ? `${Math.round(value)} ms` : `${value.toFixed(1)} ms`;
  }

  function fmtIntent(slug) {
    if (typeof slug !== "string" || !slug.trim()) return "Unknown intent";
    const cleaned = slug.replace(/[_-]+/g, " ").trim();
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }

  function fmtUtcTimestamp(iso) {
    if (typeof iso !== "string" || !iso.trim()) return "Unknown time";
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    const yyyy = parsed.getUTCFullYear();
    const mm = String(parsed.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(parsed.getUTCDate()).padStart(2, "0");
    const hh = String(parsed.getUTCHours()).padStart(2, "0");
    const min = String(parsed.getUTCMinutes()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
  }

  function extractErrorDetail(payload, status) {
    if (payload && typeof payload === "object") {
      if (typeof payload.detail === "string" && payload.detail.trim()) {
        return payload.detail.trim();
      }
      if (Array.isArray(payload.detail) && payload.detail.length > 0) {
        const first = payload.detail[0];
        if (first && typeof first.msg === "string") {
          return first.msg;
        }
      }
    }
    if (status === 404) return "Requested resource was not found.";
    if (status === 409) return "This ticket has already been resolved.";
    if (status === 422) return "Invalid request payload or unknown intent label.";
    if (status >= 500) return "Server error while processing the request.";
    return `Request failed (${status}).`;
  }

  async function apiJson(url, options = {}) {
    const headers = Object.assign(
      { Accept: "application/json" },
      options.headers || {}
    );
    const res = await fetch(url, { ...options, headers });
    const raw = await res.text();
    let data = null;
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch (_err) {
        data = null;
      }
    }
    if (!res.ok) {
      const err = new Error(extractErrorDetail(data, res.status));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    if (data === null && raw) {
      throw new Error("Server returned non-JSON data.");
    }
    return data;
  }

  function showGlobalAlert(message, tone = "error") {
    dom["global-alert-text"].textContent = message;
    dom["global-alert"].className = `alert-banner ${tone === "warning" ? "is-warning" : "is-error"}`;
    dom["global-alert"].hidden = false;
  }

  function hideGlobalAlert() {
    dom["global-alert"].hidden = true;
    dom["global-alert-text"].textContent = "";
  }

  function showQueueMessage(message, isError = false) {
    dom["queue-status-msg"].textContent = message;
    dom["queue-status-msg"].className = isError ? "inline-feedback is-error" : "inline-feedback";
    dom["queue-status-msg"].hidden = false;
  }

  function hideQueueMessage() {
    dom["queue-status-msg"].hidden = true;
    dom["queue-status-msg"].textContent = "";
  }

  function showToast(message, tone = "default") {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
    }
    dom["toast"].textContent = message;
    dom["toast"].className = tone === "error"
      ? "toast is-error"
      : tone === "success"
        ? "toast is-success"
        : "toast";
    dom["toast"].hidden = false;
    state.toastTimer = window.setTimeout(() => {
      dom["toast"].hidden = true;
    }, 3400);
  }

  function setStatusPill(mode, text) {
    dom["api-status-pill"].className = "status-pill";
    if (mode === "online") dom["api-status-pill"].classList.add("is-online");
    if (mode === "error") dom["api-status-pill"].classList.add("is-error");
    dom["api-status-text"].textContent = text;
  }

  function updateCountsUi() {
    const pending = toNonNegInt(state.queueCounts.pending);
    const resolved = toNonNegInt(state.queueCounts.resolved);

    dom["nav-pending-badge"].textContent = String(pending);
    dom["nav-pending-badge"].classList.toggle("has-items", pending > 0);
    dom["intake-pending-count"].textContent = String(pending);
    dom["queue-count-pending"].textContent = String(pending);
    dom["queue-count-resolved"].textContent = String(resolved);
  }

  function updateThresholdUi() {
    const formatted = fmtThreshold(state.threshold);
    dom["nav-threshold-value"].textContent = formatted === "—" ? "τ —" : `τ ${formatted}`;
    dom["intake-threshold-value"].textContent = formatted;
  }

  function updateLabelCountUi() {
    const count = state.labels.length;
    dom["intake-label-count"].textContent = count > 0 ? String(count) : "—";
    dom["brand-intent-count"].textContent = count > 0 ? `${count} intents` : "Banking77";
  }

  /* ── Navigation ────────────────────────────────────────────────── */

  function switchView(viewName, { focusTab = false } = {}) {
    if (!dom.panels[viewName]) return;
    state.activeView = viewName;

    for (const tab of dom.tabs) {
      const active = tab.dataset.view === viewName;
      tab.classList.toggle("is-active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
      tab.tabIndex = active ? 0 : -1;
      if (active && focusTab) tab.focus();
    }

    for (const [name, panel] of Object.entries(dom.panels)) {
      const active = name === viewName;
      panel.classList.toggle("is-active", active);
      panel.hidden = !active;
    }

    if (viewName === "queue") {
      loadQueue(state.queueFilter);
    } else if (viewName === "evaluation") {
      loadEvaluation();
    }
  }

  function onTabKeyDown(event) {
    const idx = dom.tabs.indexOf(event.currentTarget);
    if (idx === -1) return;
    let nextIdx = idx;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % dom.tabs.length;
    else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + dom.tabs.length) % dom.tabs.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = dom.tabs.length - 1;
    else return;

    event.preventDefault();
    const target = dom.tabs[nextIdx];
    switchView(target.dataset.view, { focusTab: true });
  }

  /* ── Status Loading ────────────────────────────────────────────── */

  async function loadStatus({ silent = false } = {}) {
    const reqId = ++state.statusReqSeq;
    try {
      const data = await apiJson("/api/status");
      if (reqId !== state.statusReqSeq) return;

      const uniqueLabels = [];
      const seen = new Set();
      if (Array.isArray(data && data.labels)) {
        for (const item of data.labels) {
          if (typeof item === "string" && item.trim() && !seen.has(item)) {
            seen.add(item);
            uniqueLabels.push(item);
          }
        }
      }

      state.labels = uniqueLabels;
      state.sortedLabels = uniqueLabels.slice().sort((a, b) => a.localeCompare(b));
      state.labelSet = seen;
      state.threshold = clampUnit(data && data.threshold);

      if (data && data.queue && typeof data.queue === "object") {
        state.queueCounts = {
          pending: toNonNegInt(data.queue.pending),
          resolved: toNonNegInt(data.queue.resolved)
        };
      }

      state.statusLoaded = true;
      updateCountsUi();
      updateThresholdUi();
      updateLabelCountUi();
      setStatusPill("online", "Ready");
      if (!silent) hideGlobalAlert();
    } catch (err) {
      if (reqId !== state.statusReqSeq) return;
      setStatusPill("error", "Offline");
      if (!silent) {
        showGlobalAlert(`Could not load API status: ${err.message}`);
      }
    }
  }

  /* ── Intake View ───────────────────────────────────────────────── */

  function renderExampleChips() {
    clearNode(dom["example-chips"]);
    FICTIONAL_EXAMPLES.forEach((ex, idx) => {
      const btn = el("button", "example-chip");
      btn.type = "button";
      if (state.selectedExampleIdx === idx) btn.classList.add("is-selected");
      btn.appendChild(el("span", "example-chip-tag", ex.tag));
      btn.appendChild(el("span", "example-chip-text", ex.text));
      btn.addEventListener("click", () => {
        state.selectedExampleIdx = idx;
        dom["ticket-input"].value = ex.text;
        updateCharCount();
        hideRouteInputError();
        updateSelectedChipHighlight();
        dom["ticket-input"].focus();
      });
      dom["example-chips"].appendChild(btn);
    });
  }

  function updateSelectedChipHighlight() {
    const buttons = dom["example-chips"].querySelectorAll(".example-chip");
    buttons.forEach((btn, idx) => {
      btn.classList.toggle("is-selected", idx === state.selectedExampleIdx);
    });
  }

  function updateCharCount() {
    const len = dom["ticket-input"].value.length;
    dom["ticket-char-count"].textContent = `${len} / ${DEFAULT_ROUTE_MAX_LEN}`;
  }

  function showRouteInputError(msg) {
    dom["route-input-error"].textContent = msg;
    dom["route-input-error"].hidden = false;
  }

  function hideRouteInputError() {
    dom["route-input-error"].hidden = true;
    dom["route-input-error"].textContent = "";
  }

  function setRoutingLoading(loading) {
    state.isRouting = loading;
    dom["route-submit-btn"].disabled = loading;
    dom["route-clear-btn"].disabled = loading;
    dom.submitSpinner.hidden = !loading;
    dom["route-submit-label"].textContent = loading ? "Routing…" : "Route Ticket";

    if (loading) {
      dom["route-result-empty"].hidden = true;
      dom["route-result-body"].hidden = true;
      dom["route-result-loading"].hidden = false;
      dom["route-decision-badge"].className = "decision-badge is-idle";
      dom["route-decision-badge"].textContent = "Classifying";
    } else {
      dom["route-result-loading"].hidden = true;
    }
  }

  function clearIntake() {
    dom["ticket-input"].value = "";
    state.selectedExampleIdx = null;
    updateSelectedChipHighlight();
    updateCharCount();
    hideRouteInputError();
    state.lastRouteResult = null;
    dom["route-result-body"].hidden = true;
    dom["route-result-loading"].hidden = true;
    dom["route-result-empty"].hidden = false;
    dom["route-decision-badge"].className = "decision-badge is-idle";
    dom["route-decision-badge"].textContent = "Awaiting ticket";
    dom["ticket-input"].focus();
  }

  async function submitRoute(event) {
    event.preventDefault();
    if (state.isRouting) return;

    const text = dom["ticket-input"].value.trim();
    if (!text) {
      showRouteInputError("Enter a fictional customer message before routing.");
      dom["ticket-input"].focus();
      return;
    }
    if (text.length > DEFAULT_ROUTE_MAX_LEN) {
      showRouteInputError(`Keep the message under ${DEFAULT_ROUTE_MAX_LEN} characters.`);
      return;
    }

    hideRouteInputError();
    hideGlobalAlert();
    setRoutingLoading(true);

    try {
      const result = await apiJson("/api/route", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text })
      });

      state.lastRouteResult = result;
      renderRouteResult(result);

      if (result && result.decision === "review") {
        await loadStatus({ silent: true });
      }
    } catch (err) {
      showGlobalAlert(`Could not route ticket: ${err.message}`);
      if (state.lastRouteResult) {
        renderRouteResult(state.lastRouteResult);
      } else {
        dom["route-result-empty"].hidden = false;
        dom["route-result-body"].hidden = true;
        dom["route-decision-badge"].className = "decision-badge is-idle";
        dom["route-decision-badge"].textContent = "Error";
      }
    } finally {
      setRoutingLoading(false);
    }
  }

  function renderRouteResult(data) {
    const decision = data && data.decision === "routed" ? "routed" : "review";
    const threshold = clampUnit(data && data.threshold) ?? state.threshold;
    const predictions = Array.isArray(data && data.predictions) ? data.predictions.slice(0, 3) : [];
    const examples = Array.isArray(data && data.examples) ? data.examples.slice(0, 3) : [];
    const ticketId = data && Number.isInteger(data.ticket_id) ? data.ticket_id : null;
    const latency = isFiniteNum(data && data.latency_ms) ? data.latency_ms : null;

    if (threshold !== null) {
      state.threshold = threshold;
      updateThresholdUi();
    }

    // Badge
    dom["route-decision-badge"].className = `decision-badge ${decision === "routed" ? "is-routed" : "is-review"}`;
    dom["route-decision-badge"].textContent = decision === "routed" ? "Auto-routed" : "Sent to review";

    // Banner
    dom["decision-banner"].className = `decision-banner ${decision === "routed" ? "is-routed" : "is-review"}`;
    clearNode(dom["decision-banner-actions"]);

    if (decision === "routed") {
      dom["decision-banner-title"].textContent = "Confident match — auto-routed";
      dom["decision-banner-copy"].textContent =
        threshold !== null
          ? `The top prediction cleared the ${fmtPct(threshold, 0)} confidence and ${fmtPct(data.similarity_floor, 1)} similarity thresholds.`
          : "Top intent confidence met the active routing threshold.";
    } else {
      dom["decision-banner-title"].textContent = examples[0]?.similarity < data.similarity_floor ? "Weak match to training examples" : "Low confidence";
      dom["decision-banner-copy"].textContent =
        `Saved for review. Routing requires ${fmtPct(threshold,0)} confidence and ${fmtPct(data.similarity_floor,1)} similarity to an example.`;

      if (ticketId !== null) {
        dom["decision-banner-actions"].appendChild(el("span", "ticket-id-pill", `Ticket #${ticketId}`));
      }
      const openBtn = el("button", "btn-link", "Open in Queue");
      openBtn.type = "button";
      openBtn.addEventListener("click", () => {
        state.queueFilter = "pending";
        state.highlightTicketId = ticketId;
        updateQueueFilterButtons();
        switchView("queue");
      });
      dom["decision-banner-actions"].appendChild(openBtn);
    }

    // Top intent hero
    const topPred = predictions[0] || null;
    if (topPred && typeof topPred.label === "string") {
      dom["top-intent-name"].textContent = fmtIntent(topPred.label);
      dom["top-intent-slug"].textContent = topPred.label;
      dom["top-intent-score"].textContent = fmtPct(topPred.score, 1);
    } else {
      dom["top-intent-name"].textContent = "No prediction returned";
      dom["top-intent-slug"].textContent = "—";
      dom["top-intent-score"].textContent = "—";
    }

    dom["result-threshold-chip"].textContent = `Threshold ${threshold !== null ? fmtPct(threshold, 0) : "—"}`;
    dom["result-latency-chip"].textContent = fmtMs(latency);
    dom["confidence-threshold-legend"].textContent =
      threshold !== null ? `Threshold ${fmtPct(threshold, 0)}` : "Threshold —";

    // Confidence bars
    clearNode(dom["confidence-bars"]);
    if (predictions.length === 0) {
      dom["confidence-bars"].appendChild(el("p", "empty-copy", "No prediction scores available."));
    } else {
      predictions.forEach((pred, idx) => {
        const score = clampUnit(pred && pred.score);
        const pctWidth = score !== null ? (score * 100).toFixed(2) : "0";
        const label = pred && typeof pred.label === "string" ? pred.label : "unknown";

        const row = el("div", "conf-row");
        const head = el("div", "conf-row-head");
        const labelGroup = el("div", "conf-label-group");
        labelGroup.appendChild(el("span", "conf-rank", `#${idx + 1}`));
        labelGroup.appendChild(el("span", "conf-name", fmtIntent(label)));
        labelGroup.appendChild(el("span", "conf-slug", label));
        head.appendChild(labelGroup);
        head.appendChild(el("span", "conf-pct", fmtPct(score, 1)));

        const track = el("div", "conf-track");
        track.setAttribute("role", "progressbar");
        track.setAttribute("aria-label", `${fmtIntent(label)} confidence`);
        track.setAttribute("aria-valuemin", "0");
        track.setAttribute("aria-valuemax", "100");
        track.setAttribute("aria-valuenow", score !== null ? (score * 100).toFixed(1) : "0");

        const fill = el("div", "conf-fill");
        if (idx === 0) {
          fill.classList.add(decision === "routed" ? "is-top" : "is-top-review");
        } else if (idx === 1) {
          fill.classList.add("is-secondary");
        }
        fill.style.width = `${pctWidth}%`;
        track.appendChild(fill);

        if (threshold !== null) {
          const marker = el("span", "conf-threshold-marker");
          marker.style.left = `${(threshold * 100).toFixed(2)}%`;
          marker.title = `Threshold ${fmtPct(threshold, 0)}`;
          track.appendChild(marker);
        }

        row.appendChild(head);
        row.appendChild(track);
        dom["confidence-bars"].appendChild(row);
      });
    }

    // Similar training messages
    clearNode(dom["similar-examples"]);
    if (examples.length === 0) {
      dom["similar-examples"].appendChild(
        el("p", "empty-copy", "No similar training messages were returned for this query.")
      );
    } else {
      for (const ex of examples) {
        const sim = clampUnit(ex && ex.similarity);
        const item = el("div", "similar-item");
        item.appendChild(el("p", "similar-text", ex && typeof ex.text === "string" ? ex.text : "—"));

        const meta = el("div", "similar-meta");
        meta.appendChild(el("span", "label-pill", ex && typeof ex.label === "string" ? ex.label : "unknown"));

        const meter = el("div", "sim-meter");
        const simTrack = el("div", "sim-track");
        const simFill = el("div", "sim-fill");
        simFill.style.width = `${sim !== null ? (sim * 100).toFixed(1) : "0"}%`;
        simTrack.appendChild(simFill);
        meter.appendChild(simTrack);
        meter.appendChild(el("span", "sim-value", fmtPct(sim, 0)));
        meta.appendChild(meter);

        item.appendChild(meta);
        dom["similar-examples"].appendChild(item);
      }
    }

    dom["route-result-empty"].hidden = true;
    dom["route-result-loading"].hidden = true;
    dom["route-result-body"].hidden = false;
  }

  /* ── Review Queue View ─────────────────────────────────────────── */

  function updateQueueFilterButtons() {
    const isPending = state.queueFilter === "pending";
    dom["queue-filter-pending"].classList.toggle("is-active", isPending);
    dom["queue-filter-pending"].setAttribute("aria-pressed", isPending ? "true" : "false");
    dom["queue-filter-resolved"].classList.toggle("is-active", !isPending);
    dom["queue-filter-resolved"].setAttribute("aria-pressed", !isPending ? "true" : "false");
  }

  async function loadQueue(status = state.queueFilter) {
    state.queueFilter = status === "resolved" ? "resolved" : "pending";
    updateQueueFilterButtons();

    if (state.queueAbort) state.queueAbort.abort();
    const controller = new AbortController();
    state.queueAbort = controller;
    const reqId = ++state.queueReqSeq;

    dom["queue-loading"].hidden = false;
    dom["queue-empty"].hidden = true;
    clearNode(dom["queue-list"]);
    hideQueueMessage();

    if (!state.statusLoaded || state.labels.length === 0) {
      await loadStatus({ silent: true });
    }

    try {
      const data = await apiJson(
        `/api/tickets?status=${encodeURIComponent(state.queueFilter)}`,
        { signal: controller.signal }
      );
      if (reqId !== state.queueReqSeq) return;

      state.tickets = Array.isArray(data) ? data : [];
      if (state.queueFilter === "pending") {
        state.queueCounts.pending = state.tickets.length;
      } else {
        state.queueCounts.resolved = state.tickets.length;
      }
      updateCountsUi();
      renderQueue();
    } catch (err) {
      if (err.name === "AbortError" || reqId !== state.queueReqSeq) return;
      showQueueMessage(`Failed to load ${state.queueFilter} tickets: ${err.message}`, true);
      state.tickets = [];
      renderQueue();
    } finally {
      if (reqId === state.queueReqSeq) {
        dom["queue-loading"].hidden = true;
      }
    }
  }

  function getFilteredTickets() {
    const query = state.queueSearch.trim().toLowerCase();
    if (!query) return state.tickets;

    return state.tickets.filter((ticket) => {
      const idStr = `#${ticket && ticket.id !== undefined ? ticket.id : ""}`.toLowerCase();
      const textStr = ticket && typeof ticket.text === "string" ? ticket.text.toLowerCase() : "";
      const resStr = ticket && typeof ticket.resolution === "string" ? ticket.resolution.toLowerCase() : "";
      const preds = Array.isArray(ticket && ticket.predictions) ? ticket.predictions : [];
      const predMatch = preds.some((p) => p && typeof p.label === "string" && p.label.toLowerCase().includes(query));
      return idStr.includes(query) || textStr.includes(query) || resStr.includes(query) || predMatch;
    });
  }

  function defaultSelectedLabelFor(ticket) {
    const preds = Array.isArray(ticket && ticket.predictions) ? ticket.predictions : [];
    const topLabel = preds[0] && typeof preds[0].label === "string" ? preds[0].label : "";
    if (topLabel && state.labelSet.has(topLabel)) return topLabel;
    return state.sortedLabels[0] || "";
  }

  function populateLabelSelect(selectEl, filterText, selectedValue) {
    const needle = filterText.trim().toLowerCase();
    const matches = needle
      ? state.sortedLabels.filter((lbl) => {
          const formatted = fmtIntent(lbl).toLowerCase();
          return lbl.toLowerCase().includes(needle) || formatted.includes(needle);
        })
      : state.sortedLabels;

    clearNode(selectEl);
    if (matches.length === 0) {
      const emptyOpt = el("option", "", "No matching intent labels");
      emptyOpt.value = "";
      emptyOpt.disabled = true;
      emptyOpt.selected = true;
      selectEl.appendChild(emptyOpt);
      return "";
    }

    let finalSelected = matches.includes(selectedValue) ? selectedValue : matches[0];
    for (const label of matches) {
      const opt = document.createElement("option");
      opt.value = label;
      opt.textContent = `${fmtIntent(label)} (${label})`;
      if (label === finalSelected) opt.selected = true;
      selectEl.appendChild(opt);
    }
    return finalSelected;
  }

  function renderQueue() {
    clearNode(dom["queue-list"]);
    const filtered = getFilteredTickets();

    if (filtered.length === 0) {
      const hasSearch = Boolean(state.queueSearch.trim());
      if (hasSearch) {
        dom["queue-empty-title"].textContent = "No matching tickets";
        dom["queue-empty-copy"].textContent = "Try clearing or broadening your search filter.";
      } else if (state.queueFilter === "pending") {
        dom["queue-empty-title"].textContent = "Review queue is clear";
        dom["queue-empty-copy"].textContent =
          "Messages with low confidence or weak similarity to training examples appear here for review.";
      } else {
        dom["queue-empty-title"].textContent = "No resolved tickets yet";
        dom["queue-empty-copy"].textContent =
          "Confirm or correct a pending ticket to record human review feedback.";
      }
      dom["queue-empty"].hidden = false;
      return;
    }

    dom["queue-empty"].hidden = true;
    let highlightedCard = null;

    for (const ticket of filtered) {
      const card = state.queueFilter === "pending"
        ? buildPendingTicketCard(ticket)
        : buildResolvedTicketCard(ticket);

      if (state.highlightTicketId !== null && ticket.id === state.highlightTicketId) {
        card.classList.add("is-highlighted");
        highlightedCard = card;
      }
      dom["queue-list"].appendChild(card);
    }

    if (highlightedCard) {
      highlightedCard.scrollIntoView({ behavior: "smooth", block: "center" });
      window.setTimeout(() => {
        highlightedCard.classList.remove("is-highlighted");
      }, 3200);
      state.highlightTicketId = null;
    }
  }

  function buildPendingTicketCard(ticket) {
    const ticketId = Number.isInteger(ticket && ticket.id) ? ticket.id : null;
    const preds = Array.isArray(ticket && ticket.predictions) ? ticket.predictions.slice(0, 3) : [];
    const topLabel = preds[0] && typeof preds[0].label === "string" ? preds[0].label : "";

    let draft = ticketId !== null ? state.ticketDrafts.get(ticketId) : null;
    if (!draft) {
      draft = { filter: "", selected: defaultSelectedLabelFor(ticket) };
      if (ticketId !== null) state.ticketDrafts.set(ticketId, draft);
    }

    const card = el("article", "card ticket-card is-pending");

    const head = el("div", "ticket-card-head");
    const headLeft = el("div", "ticket-head-left");
    headLeft.appendChild(el("span", "ticket-id-tag", ticketId !== null ? `#${ticketId}` : "#—"));
    const createdEl = el("span", "ticket-time", fmtUtcTimestamp(ticket && ticket.created_at));
    if (ticket && typeof ticket.created_at === "string") createdEl.title = ticket.created_at;
    headLeft.appendChild(createdEl);
    head.appendChild(headLeft);
    head.appendChild(el("span", "decision-badge is-review", "Pending review"));
    card.appendChild(head);

    card.appendChild(el("p", "ticket-message", ticket && typeof ticket.text === "string" ? ticket.text : ""));

    const pillsRow = el("div", "pred-pills-row");
    const pillButtons = [];

    const errorBox = el("div", "ticket-error");
    errorBox.setAttribute("role", "alert");
    errorBox.hidden = true;

    const filterInput = el("input", "text-input");
    filterInput.type = "search";
    filterInput.placeholder = "Filter intent labels…";
    filterInput.value = draft.filter;

    const selectEl = el("select", "select-input");
    const filterId = `label-filter-${ticketId ?? "x"}`;
    const selectId = `label-select-${ticketId ?? "x"}`;
    filterInput.id = filterId;
    selectEl.id = selectId;

    const resolveBtn = el("button", "btn btn-primary btn-sm");
    resolveBtn.type = "submit";

    function syncBtnAndPills(selectedLabel) {
      const hasValid = Boolean(selectedLabel) && state.labelSet.has(selectedLabel) && ticketId !== null;
      resolveBtn.disabled = !hasValid;
      if (selectedLabel && topLabel && selectedLabel === topLabel) {
        resolveBtn.textContent = "Confirm & Resolve";
      } else {
        resolveBtn.textContent = "Save Correction";
      }
      for (const item of pillButtons) {
        item.btn.classList.toggle("is-chosen", item.label === selectedLabel);
      }
    }

    draft.selected = populateLabelSelect(selectEl, draft.filter, draft.selected);

    for (const pred of preds) {
      if (!pred || typeof pred.label !== "string") continue;
      const pill = el("button", "pred-pill-btn");
      pill.type = "button";
      pill.appendChild(el("span", "", pred.label));
      pill.appendChild(el("span", "pred-pill-score", fmtPct(pred.score, 0)));
      pill.disabled = !state.labelSet.has(pred.label);
      pill.addEventListener("click", () => {
        draft.filter = "";
        filterInput.value = "";
        draft.selected = populateLabelSelect(selectEl, "", pred.label);
        errorBox.hidden = true;
        syncBtnAndPills(draft.selected);
      });
      pillButtons.push({ btn: pill, label: pred.label });
      pillsRow.appendChild(pill);
    }

    if (pillButtons.length > 0) card.appendChild(pillsRow);

    const form = el("form", "resolve-form");
    const filterField = el("div", "resolve-field");
    const filterLabel = el("label", "", "Search 77 intents");
    filterLabel.htmlFor = filterId;
    filterField.appendChild(filterLabel);
    filterField.appendChild(filterInput);

    const selectField = el("div", "resolve-field");
    const selectLabel = el("label", "", "Assigned resolution");
    selectLabel.htmlFor = selectId;
    selectField.appendChild(selectLabel);
    selectField.appendChild(selectEl);

    form.appendChild(filterField);
    form.appendChild(selectField);
    form.appendChild(resolveBtn);

    filterInput.addEventListener("input", () => {
      draft.filter = filterInput.value;
      draft.selected = populateLabelSelect(selectEl, draft.filter, draft.selected);
      syncBtnAndPills(draft.selected);
    });

    selectEl.addEventListener("change", () => {
      draft.selected = selectEl.value;
      errorBox.hidden = true;
      syncBtnAndPills(draft.selected);
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (ticketId === null) {
        errorBox.textContent = "Invalid ticket identifier.";
        errorBox.hidden = false;
        return;
      }
      const chosen = selectEl.value;
      if (!state.labelSet.has(chosen)) {
        errorBox.textContent = "Select a valid Banking77 intent label from the list.";
        errorBox.hidden = false;
        return;
      }

      errorBox.hidden = true;
      resolveBtn.disabled = true;
      filterInput.disabled = true;
      selectEl.disabled = true;
      resolveBtn.textContent = "Saving…";

      try {
        await apiJson(`/api/tickets/${encodeURIComponent(String(ticketId))}/resolve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label: chosen })
        });
        state.ticketDrafts.delete(ticketId);
        showToast(`Ticket #${ticketId} resolved as ${chosen}.`, "success");
        await Promise.all([loadStatus({ silent: true }), loadQueue("pending")]);
      } catch (err) {
        if (err.status === 409) {
          state.ticketDrafts.delete(ticketId);
          showToast(`Ticket #${ticketId} was already resolved. Refreshing queue.`, "error");
          await Promise.all([loadStatus({ silent: true }), loadQueue("pending")]);
          return;
        }
        errorBox.textContent = err.message;
        errorBox.hidden = false;
        filterInput.disabled = false;
        selectEl.disabled = false;
        syncBtnAndPills(chosen);
      }
    });

    syncBtnAndPills(draft.selected);
    card.appendChild(form);
    card.appendChild(errorBox);
    return card;
  }

  function buildResolvedTicketCard(ticket) {
    const ticketId = Number.isInteger(ticket && ticket.id) ? ticket.id : null;
    const preds = Array.isArray(ticket && ticket.predictions) ? ticket.predictions : [];
    const topPred = preds[0] || null;
    const topLabel = topPred && typeof topPred.label === "string" ? topPred.label : null;
    const resolution = ticket && typeof ticket.resolution === "string" ? ticket.resolution : "—";
    const confirmed = Boolean(topLabel && resolution === topLabel);

    const card = el("article", "card ticket-card");

    const head = el("div", "ticket-card-head");
    const headLeft = el("div", "ticket-head-left");
    headLeft.appendChild(el("span", "ticket-id-tag", ticketId !== null ? `#${ticketId}` : "#—"));
    const createdText = fmtUtcTimestamp(ticket && ticket.created_at);
    const resolvedText = ticket && ticket.resolved_at ? fmtUtcTimestamp(ticket.resolved_at) : null;
    const timeEl = el("span", "ticket-time", resolvedText ? `${createdText} → ${resolvedText}` : createdText);
    headLeft.appendChild(timeEl);
    head.appendChild(headLeft);

    head.appendChild(
      el(
        "span",
        `outcome-badge ${confirmed ? "is-confirmed" : "is-corrected"}`,
        confirmed ? "Confirmed" : "Corrected"
      )
    );
    card.appendChild(head);

    card.appendChild(el("p", "ticket-message", ticket && typeof ticket.text === "string" ? ticket.text : ""));

    const summary = el("div", "resolution-summary");
    const pair = el("div", "resolution-pair");

    if (topLabel) {
      pair.appendChild(el("span", "conf-slug", `Model: ${topLabel} (${fmtPct(topPred.score, 0)})`));
      pair.appendChild(el("span", "arrow-sep", "→"));
    }
    pair.appendChild(el("span", "label-pill", resolution));
    summary.appendChild(pair);
    summary.appendChild(el("span", "ticket-time", fmtIntent(resolution)));

    card.appendChild(summary);
    return card;
  }

  /* ── CSV Export ────────────────────────────────────────────────── */

  function sanitizeCsvFilename(header) {
    if (!header || typeof header !== "string") return "feedback.csv";
    const match = header.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)"?/i);
    if (!match || !match[1]) return "feedback.csv";
    let raw = match[1].trim();
    try {
      raw = decodeURIComponent(raw);
    } catch (_err) {
      // Keep original string safely
    }
    const base = raw.replace(/[\\/]/g, "").replace(/[^a-zA-Z0-9._-]/g, "_");
    if (!base) return "feedback.csv";
    return base.toLowerCase().endsWith(".csv") ? base : `${base}.csv`;
  }

  async function exportCsv() {
    const btn = dom["export-csv-btn"];
    btn.disabled = true;
    hideQueueMessage();

    try {
      const res = await fetch("/api/feedback.csv", {
        method: "GET",
        headers: { Accept: "text/csv, application/json" }
      });

      if (!res.ok) {
        const text = await res.text();
        let payload = null;
        try {
          payload = text ? JSON.parse(text) : null;
        } catch (_err) {
          payload = null;
        }
        throw new Error(extractErrorDetail(payload, res.status));
      }

      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      if (contentType.includes("application/json")) {
        const payload = await res.json();
        throw new Error(extractErrorDetail(payload, res.status));
      }

      const blob = await res.blob();
      const filename = sanitizeCsvFilename(res.headers.get("content-disposition"));
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);

      showToast(`Exported ${filename}.`, "success");
    } catch (err) {
      showQueueMessage(`CSV export failed: ${err.message}`, true);
      showToast(`Export failed: ${err.message}`, "error");
    } finally {
      btn.disabled = false;
    }
  }

  /* ── Evaluation View ───────────────────────────────────────────── */

  async function loadEvaluation() {
    if (state.evalAbort) state.evalAbort.abort();
    const controller = new AbortController();
    state.evalAbort = controller;
    const reqId = ++state.evalReqSeq;

    dom["eval-loading"].hidden = false;
    dom["eval-content"].hidden = true;

    try {
      const data = await apiJson("/api/evaluation", { signal: controller.signal });
      if (reqId !== state.evalReqSeq) return;
      state.evalData = data;
      renderEvaluation(data);
      dom["eval-content"].hidden = false;
    } catch (err) {
      if (err.name === "AbortError" || reqId !== state.evalReqSeq) return;
      showGlobalAlert(`Could not load evaluation data: ${err.message}`);
      dom["eval-content"].hidden = false;
    } finally {
      if (reqId === state.evalReqSeq) {
        dom["eval-loading"].hidden = true;
      }
    }
  }

  function renderEvaluation(data) {
    const metrics = data && data.metrics && typeof data.metrics === "object" ? data.metrics : {};
    const confusions = Array.isArray(data && data.confusions) ? data.confusions : [];
    const rawCurve = Array.isArray(data && data.curve) ? data.curve : [];

    dom["eval-model-pill"].textContent =
      typeof metrics.model === "string" && metrics.model.trim() ? metrics.model : "Model —";

    renderKpiGrid(metrics);
    renderCurvePlot(rawCurve);
    renderConfusions(confusions);
  }

  function renderKpiGrid(metrics) {
    clearNode(dom["eval-kpi-grid"]);

    const acc = clampUnit(metrics.accuracy);
    const baseAcc = clampUnit(metrics.baseline_accuracy);
    let deltaText = "vs. baseline";
    let deltaClass = "kpi-note";
    if (acc !== null && baseAcc !== null) {
      const pp = (acc - baseAcc) * 100;
      const sign = pp > 0 ? "+" : "";
      deltaText = `${sign}${pp.toFixed(1)} pp vs. baseline`;
      if (pp > 0.05) deltaClass = "kpi-note delta-positive";
      else if (pp < -0.05) deltaClass = "kpi-note delta-negative";
    }

    const cards = [
      {
        label: "Routed Accuracy",
        value: fmtPct(metrics.routed_accuracy, 1),
        note: `${metrics.routed_errors} incorrect auto-routes`,
        accent: true
      },
      {
        label: "Auto-Route Coverage",
        value: fmtPct(metrics.coverage, 1),
        note: clampUnit(metrics.coverage) !== null
          ? `${fmtPct(1 - clampUnit(metrics.coverage), 1)} sent to review`
          : "Share handled automatically"
      },
      {
        label: "Overall Accuracy",
        value: fmtPct(metrics.accuracy, 1),
        note: deltaText,
        noteClass: deltaClass
      },
      {
        label: "Macro F1",
        value: fmtPct(metrics.macro_f1, 1),
        note: "Unweighted across intents"
      },
      {
        label: "Baseline Accuracy",
        value: fmtPct(metrics.baseline_accuracy, 1),
        note: "Reference baseline"
      },
      {
        label: "p95 Latency",
        value: fmtMs(metrics.p95_ms),
        note: "Local single-query"
      },
      {
        label: "Test Set Size",
        value: isFiniteNum(metrics.test_size) ? toNonNegInt(metrics.test_size).toLocaleString() : "—",
        note: "In-domain offline eval"
      },
      {
        label: "Human Reviewed",
        value: isFiniteNum(metrics.reviewed) ? toNonNegInt(metrics.reviewed).toLocaleString() : "—",
        note: "Stored separately"
      }
    ];

    for (const item of cards) {
      const card = el("div", `card kpi-card${item.accent ? " is-accent" : ""}`);
      card.appendChild(el("span", "kpi-label", item.label));
      card.appendChild(el("span", "kpi-value", item.value));
      card.appendChild(el("span", item.noteClass || "kpi-note", item.note));
      dom["eval-kpi-grid"].appendChild(card);
    }
  }

  function renderCurvePlot(rawCurve) {
    clearNode(dom["curve-svg-host"]);
    clearNode(dom["curve-table-body"]);

    const points = rawCurve
      .map((pt) => {
        const threshold = clampUnit(pt && pt.threshold);
        const coverage = clampUnit(pt && pt.coverage);
        const accuracy = clampUnit(pt && pt.accuracy);
        if (threshold === null || coverage === null || accuracy === null) return null;
        return { threshold, coverage, accuracy };
      })
      .filter(Boolean)
      .sort((a, b) => (a.coverage !== b.coverage ? a.coverage - b.coverage : b.threshold - a.threshold));

    state.curvePoints = points;

    if (points.length === 0) {
      dom["curve-empty"].hidden = false;
      dom["curve-readout"].hidden = true;
      return;
    }

    dom["curve-empty"].hidden = true;
    dom["curve-readout"].hidden = false;

    // Closest point to active threshold
    let activeIdx = 0;
    if (state.threshold !== null) {
      let bestDiff = Infinity;
      points.forEach((pt, idx) => {
        const diff = Math.abs(pt.threshold - state.threshold);
        if (diff < bestDiff) {
          bestDiff = diff;
          activeIdx = idx;
        }
      });
    }
    state.activeCurveIdx = activeIdx;
    state.selectedCurveIdx = activeIdx;

    // SVG layout
    const W = 660;
    const H = 310;
    const pad = { top: 22, right: 24, bottom: 48, left: 56 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const minAcc = Math.min(...points.map((p) => p.accuracy));
    const maxAcc = Math.max(...points.map((p) => p.accuracy));
    let yMin = Math.max(0, Math.floor((minAcc - 0.04) * 20) / 20);
    let yMax = Math.min(1, Math.ceil((maxAcc + 0.02) * 20) / 20);
    if (yMax - yMin < 0.12) {
      yMin = Math.max(0, yMax - 0.12);
    }

    const xOf = (cov) => pad.left + cov * plotW;
    const yOf = (acc) => pad.top + (1 - (acc - yMin) / (yMax - yMin)) * plotH;

    const svg = svgEl("svg", {
      viewBox: `0 0 ${W} ${H}`,
      class: "curve-svg",
      role: "img",
      "aria-label": "Accuracy versus coverage plot across confidence thresholds"
    });

    // Gradient definition
    const defs = svgEl("defs");
    const grad = svgEl("linearGradient", {
      id: "cobaltAreaGrad",
      x1: "0",
      y1: "0",
      x2: "0",
      y2: "1"
    });
    grad.appendChild(svgEl("stop", { offset: "0%", "stop-color": "#1D4ED8", "stop-opacity": "0.18" }));
    grad.appendChild(svgEl("stop", { offset: "100%", "stop-color": "#1D4ED8", "stop-opacity": "0.01" }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    // Horizontal grid & Y ticks
    const yTicks = 4;
    for (let i = 0; i <= yTicks; i++) {
      const val = yMin + ((yMax - yMin) * i) / yTicks;
      const y = yOf(val);
      svg.appendChild(svgEl("line", {
        x1: pad.left,
        y1: y.toFixed(1),
        x2: W - pad.right,
        y2: y.toFixed(1),
        class: "curve-grid-line"
      }));
      const lbl = svgEl("text", {
        x: pad.left - 10,
        y: (y + 4).toFixed(1),
        "text-anchor": "end",
        class: "curve-tick-label"
      });
      lbl.textContent = `${Math.round(val * 100)}%`;
      svg.appendChild(lbl);
    }

    // Vertical grid & X ticks (0..100%)
    const xTicks = [0, 0.25, 0.5, 0.75, 1];
    for (const val of xTicks) {
      const x = xOf(val);
      svg.appendChild(svgEl("line", {
        x1: x.toFixed(1),
        y1: pad.top,
        x2: x.toFixed(1),
        y2: H - pad.bottom,
        class: "curve-grid-line"
      }));
      const lbl = svgEl("text", {
        x: x.toFixed(1),
        y: H - pad.bottom + 18,
        "text-anchor": "middle",
        class: "curve-tick-label"
      });
      lbl.textContent = `${Math.round(val * 100)}%`;
      svg.appendChild(lbl);
    }

    // Axes lines
    svg.appendChild(svgEl("line", {
      x1: pad.left,
      y1: H - pad.bottom,
      x2: W - pad.right,
      y2: H - pad.bottom,
      class: "curve-axis-line"
    }));
    svg.appendChild(svgEl("line", {
      x1: pad.left,
      y1: pad.top,
      x2: pad.left,
      y2: H - pad.bottom,
      class: "curve-axis-line"
    }));

    // Axis titles
    const xTitle = svgEl("text", {
      x: (pad.left + plotW / 2).toFixed(1),
      y: H - 10,
      "text-anchor": "middle",
      class: "curve-axis-title"
    });
    xTitle.textContent = "Coverage (share auto-routed)";
    svg.appendChild(xTitle);

    const yTitle = svgEl("text", {
      x: 16,
      y: (pad.top + plotH / 2).toFixed(1),
      "text-anchor": "middle",
      transform: `rotate(-90 16 ${(pad.top + plotH / 2).toFixed(1)})`,
      class: "curve-axis-title"
    });
    yTitle.textContent = "Routed Accuracy";
    svg.appendChild(yTitle);

    // Area & Line path
    const coords = points.map((p) => ({ x: xOf(p.coverage), y: yOf(p.accuracy) }));
    const lineD = coords
      .map((c, idx) => `${idx === 0 ? "M" : "L"} ${c.x.toFixed(2)} ${c.y.toFixed(2)}`)
      .join(" ");

    if (coords.length > 1) {
      const areaD = `${lineD} L ${coords[coords.length - 1].x.toFixed(2)} ${(H - pad.bottom).toFixed(2)} L ${coords[0].x.toFixed(2)} ${(H - pad.bottom).toFixed(2)} Z`;
      svg.appendChild(svgEl("path", { d: areaD, fill: "url(#cobaltAreaGrad)" }));
    }
    svg.appendChild(svgEl("path", { d: lineD, class: "curve-path" }));

    // Active threshold crosshairs
    const act = coords[activeIdx];
    const actPt = points[activeIdx];
    svg.appendChild(svgEl("line", {
      x1: act.x.toFixed(1),
      y1: act.y.toFixed(1),
      x2: act.x.toFixed(1),
      y2: H - pad.bottom,
      class: "curve-ref-line"
    }));
    svg.appendChild(svgEl("line", {
      x1: pad.left,
      y1: act.y.toFixed(1),
      x2: act.x.toFixed(1),
      y2: act.y.toFixed(1),
      class: "curve-ref-line"
    }));

    // Callout pill positioned safely inside plot bounds
    const tagText = `τ ${actPt.threshold.toFixed(2)}`;
    const tagW = 54;
    const tagH = 20;
    const tagX = act.x + tagW + 12 > W - pad.right ? act.x - tagW - 8 : act.x + 8;
    const tagY = act.y - tagH - 6 < pad.top ? act.y + 8 : act.y - tagH - 6;
    svg.appendChild(svgEl("rect", {
      x: tagX.toFixed(1),
      y: tagY.toFixed(1),
      width: tagW,
      height: tagH,
      rx: 6,
      class: "curve-active-tag-bg"
    }));
    const tagLbl = svgEl("text", {
      x: (tagX + tagW / 2).toFixed(1),
      y: (tagY + 14).toFixed(1),
      "text-anchor": "middle",
      class: "curve-active-tag-text"
    });
    tagLbl.textContent = tagText;
    svg.appendChild(tagLbl);

    // Interactive points & table rows
    const dotNodes = [];
    const tableRows = [];

    function selectCurvePoint(idx) {
      state.selectedCurveIdx = idx;
      const pt = points[idx];
      dom["readout-threshold"].textContent = pt.threshold.toFixed(2);
      dom["readout-coverage"].textContent = fmtPct(pt.coverage, 1);
      dom["readout-accuracy"].textContent = fmtPct(pt.accuracy, 1);
      dom["readout-review-rate"].textContent = fmtPct(1 - pt.coverage, 1);

      dotNodes.forEach((dot, i) => {
        const isActive = i === activeIdx;
        const isSelected = i === idx;
        dot.classList.toggle("is-selected", isSelected);
        dot.setAttribute("r", isSelected ? "6.2" : isActive ? "5.5" : "4");
      });
      tableRows.forEach((tr, i) => {
        tr.classList.toggle("is-active-row", i === idx);
      });
    }

    points.forEach((pt, idx) => {
      const c = coords[idx];
      const dot = svgEl("circle", {
        cx: c.x.toFixed(2),
        cy: c.y.toFixed(2),
        r: idx === activeIdx ? "5.5" : "4",
        class: `curve-point${idx === activeIdx ? " is-active-threshold" : ""}`,
        tabindex: "0",
        role: "button",
        "aria-label": `Threshold ${pt.threshold.toFixed(2)}: coverage ${fmtPct(pt.coverage, 1)}, routed accuracy ${fmtPct(pt.accuracy, 1)}`
      });
      const hit = svgEl("circle", {
        cx: c.x.toFixed(2),
        cy: c.y.toFixed(2),
        r: "12",
        class: "curve-hit"
      });

      const activate = () => selectCurvePoint(idx);
      hit.addEventListener("mouseenter", activate);
      hit.addEventListener("click", activate);
      dot.addEventListener("mouseenter", activate);
      dot.addEventListener("focus", activate);
      dot.addEventListener("click", activate);
      dot.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          activate();
        }
      });

      svg.appendChild(hit);
      svg.appendChild(dot);
      dotNodes.push(dot);

      const tr = el("tr");
      tr.appendChild(el("td", "mono", pt.threshold.toFixed(2)));
      tr.appendChild(el("td", "mono", fmtPct(pt.coverage, 1)));
      tr.appendChild(el("td", "mono", fmtPct(pt.accuracy, 1)));
      tr.appendChild(el("td", "mono", fmtPct(1 - pt.coverage, 1)));
      tr.addEventListener("click", activate);
      dom["curve-table-body"].appendChild(tr);
      tableRows.push(tr);
    });

    dom["curve-svg-host"].appendChild(svg);
    selectCurvePoint(activeIdx);
  }

  function renderConfusions(confusions) {
    clearNode(dom["confusions-list"]);

    const cleaned = confusions
      .filter((item) => item && typeof item.actual === "string" && typeof item.predicted === "string")
      .map((item) => ({
        actual: item.actual,
        predicted: item.predicted,
        count: toNonNegInt(item.count)
      }))
      .sort((a, b) => b.count - a.count);

    if (cleaned.length === 0) {
      dom["confusions-list"].appendChild(
        el("p", "empty-copy", "No confusion pairs were reported for this evaluation run.")
      );
      return;
    }

    const maxCount = Math.max(1, ...cleaned.map((c) => c.count));

    for (const item of cleaned) {
      const row = el("div", "confusion-row");
      const head = el("div", "confusion-head");

      const pair = el("div", "confusion-pair");
      pair.appendChild(el("span", "confusion-readable", `${fmtIntent(item.actual)} → ${fmtIntent(item.predicted)}`));
      pair.appendChild(el("span", "confusion-slugs", `${item.actual} → ${item.predicted}`));

      head.appendChild(pair);
      head.appendChild(el("span", "confusion-count", `${item.count}`));

      const track = el("div", "confusion-track");
      const fill = el("div", "confusion-fill");
      fill.style.width = `${((item.count / maxCount) * 100).toFixed(1)}%`;
      track.appendChild(fill);

      row.appendChild(head);
      row.appendChild(track);
      dom["confusions-list"].appendChild(row);
    }
  }

  /* ── Global Refresh & Init ─────────────────────────────────────── */

  async function refreshAll() {
    const btn = dom["global-refresh-btn"];
    btn.classList.add("is-spinning");
    btn.disabled = true;
    try {
      await loadStatus();
      if (state.activeView === "queue") {
        await loadQueue(state.queueFilter);
      } else if (state.activeView === "evaluation") {
        await loadEvaluation();
      }
    } finally {
      btn.classList.remove("is-spinning");
      btn.disabled = false;
    }
  }

  function bindEvents() {
    for (const tab of dom.tabs) {
      tab.addEventListener("click", () => switchView(tab.dataset.view));
      tab.addEventListener("keydown", onTabKeyDown);
    }

    dom["global-refresh-btn"].addEventListener("click", refreshAll);
    dom["global-alert-dismiss"].addEventListener("click", hideGlobalAlert);

    dom["route-form"].addEventListener("submit", submitRoute);
    dom["route-clear-btn"].addEventListener("click", clearIntake);
    dom["ticket-input"].addEventListener("input", () => {
      updateCharCount();
      hideRouteInputError();
      const val = dom["ticket-input"].value;
      const matchIdx = FICTIONAL_EXAMPLES.findIndex((ex) => ex.text === val);
      state.selectedExampleIdx = matchIdx === -1 ? null : matchIdx;
      updateSelectedChipHighlight();
    });
    dom["ticket-input"].addEventListener("keydown", (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
        event.preventDefault();
        dom["route-form"].requestSubmit();
      }
    });

    dom["intake-open-queue-btn"].addEventListener("click", () => {
      state.queueFilter = "pending";
      updateQueueFilterButtons();
      switchView("queue");
    });

    dom["queue-filter-pending"].addEventListener("click", () => loadQueue("pending"));
    dom["queue-filter-resolved"].addEventListener("click", () => loadQueue("resolved"));
    dom["queue-search"].addEventListener("input", () => {
      state.queueSearch = dom["queue-search"].value;
      renderQueue();
    });
    dom["queue-refresh-btn"].addEventListener("click", () => loadQueue(state.queueFilter));
    dom["export-csv-btn"].addEventListener("click", exportCsv);

    dom["eval-refresh-btn"].addEventListener("click", async () => {
      await loadStatus({ silent: true });
      await loadEvaluation();
    });
  }

  function init() {
    cacheDom();
    renderExampleChips();
    updateCharCount();
    updateCountsUi();
    updateThresholdUi();
    bindEvents();
    loadStatus();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
