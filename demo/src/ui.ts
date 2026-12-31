export function renderDemoHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Best Before — 4-Step Demo (Preview)</title>
<style>
  :root {
    --bg: #f7f8fa; --card: #ffffff; --ink: #111827; --muted: #4b5563; --line: #d1d5db;
    --use: #065f46; --use-bg: #d1fae5;
    --exp: #991b1b; --exp-bg: #fee2e2;
    --rec: #92400e; --rec-bg: #fef3c7;
    --esc: #1e40af; --esc-bg: #dbeafe;
    --accent: #1f2937;
  }
  * { box-sizing: border-box; }
  html, body { max-width: 100%; overflow-x: hidden; }
  body { margin: 0; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.45; }
  header { background: var(--accent); color: #fff; padding: 14px 16px; }
  header h1 { margin: 0 0 4px; font-size: 20px; }
  header p { margin: 0; font-size: 13px; color: #e5e7eb; max-width: 960px; }
  .wrap { max-width: 1280px; margin: 0 auto; padding: 14px; }
  .explain { background: #fff; border: 1px solid var(--line); border-left: 4px solid #2563eb; border-radius: 6px; padding: 10px 12px; margin-bottom: 12px; font-size: 13px; }
  .tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
  .tab { border: 1px solid var(--line); background: #fff; padding: 8px 12px; border-radius: 6px; cursor: pointer; font-weight: 600; font-size: 13px; }
  .tab.active { background: var(--accent); color: #fff; border-color: var(--accent); }
  .grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; align-items: start; }
  @media (max-width: 820px) { .grid { grid-template-columns: minmax(0, 1fr); } }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 14px; min-width: 0; }
  .card h2 { margin: 0 0 10px; font-size: 15px; }
  .steps { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; align-items: center; }
  .step-btn { border: 1px solid var(--line); background: #f3f4f6; padding: 6px 9px; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 600; }
  .step-btn:hover { background: #e5e7eb; }
  .step-btn.current { outline: 2px solid #2563eb; }
  .step-note { font-size: 12px; color: var(--muted); border: 1px dashed var(--line); padding: 5px 8px; border-radius: 6px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 8px; }
  select, textarea, button { font: inherit; max-width: 100%; }
  select { padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: #fff; }
  textarea { width: 100%; min-height: 120px; padding: 10px; border: 1px solid var(--line); border-radius: 6px; resize: vertical; font-size: 13px; }
  .btn { padding: 8px 14px; border-radius: 6px; border: 1px solid var(--accent); background: var(--accent); color: #fff; cursor: pointer; font-weight: 600; font-size: 13px; }
  .btn.secondary { background: #fff; color: var(--ink); border-color: var(--line); }
  .btn.danger { background: #b91c1c; border-color: #b91c1c; color: #fff; }
  .btn.ok { background: #047857; border-color: #047857; color: #fff; }
  .btn:disabled { opacity: 0.55; cursor: not-allowed; }
  .badge { display: inline-block; padding: 6px 14px; border-radius: 8px; font-size: 24px; font-weight: 800; letter-spacing: 0.5px; }
  .badge.USE { background: var(--use-bg); color: var(--use); }
  .badge.EXPIRED { background: var(--exp-bg); color: var(--exp); }
  .badge.RECHECK { background: var(--rec-bg); color: var(--rec); }
  .badge.ESCALATE { background: var(--esc-bg); color: var(--esc); }
  .badge.INVALID, .badge.RECORDED { background: #e5e7eb; color: #111827; }
  .banner { padding: 8px 10px; border-radius: 6px; font-size: 13px; font-weight: 600; margin-bottom: 10px; }
  .banner.warn { background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; }
  .banner.err { background: #fee2e2; color: #991b1b; border: 1px solid #ef4444; }
  .banner.info { background: #eff6ff; color: #1e3a8a; border: 1px solid #93c5fd; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; word-break: break-all; overflow-wrap: anywhere; }
  .quote-box { background: #f9fafb; border: 1px solid var(--line); border-radius: 6px; padding: 10px; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
  mark { background: #fde68a; padding: 1px 2px; border-radius: 3px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 8px; table-layout: fixed; }
  th, td { border: 1px solid var(--line); padding: 6px 8px; text-align: left; vertical-align: top; overflow-wrap: anywhere; word-break: break-word; }
  th { background: #f3f4f6; }
  .st-ok { color: var(--use); font-weight: 700; }
  .st-fail { color: var(--exp); font-weight: 700; background: #fef2f2; }
  .st-missing { color: var(--rec); font-weight: 700; }
  .st-not_checked { color: var(--muted); font-style: italic; }
  .label-row.fail-line { background: #fee2e2; color: #991b1b; font-weight: 700; }
  .hidden { display: none !important; }
  .before-failure { opacity: 0.45; filter: grayscale(1); }
  .small { font-size: 12px; color: var(--muted); }
  .answer-box { background: #ecfdf5; border: 1px solid #6ee7b7; border-radius: 6px; padding: 10px; white-space: pre-wrap; font-size: 13px; margin-top: 8px; overflow-wrap: anywhere; }
  .answer-box.held { background: #fef2f2; border-color: #fca5a5; }
  #decision-card { scroll-margin-top: 8px; }
  @media (max-width: 600px) {
    table.stack, table.stack tbody, table.stack tr, table.stack td { display: block; width: 100%; }
    table.stack thead { display: none; }
    table.stack tr { border: 1px solid var(--line); border-radius: 6px; margin-bottom: 8px; padding: 4px 6px; }
    table.stack td { border: none; padding: 3px 4px; }
    table.stack td::before { content: attr(data-label); display: block; font-weight: 700; color: var(--muted); font-size: 11px; }
  }
</style>
</head>
<body>
<header>
  <h1>Best Before — 4-Step Demo (Preview)</h1>
  <p>Checks whether a stored fix still applies before a support agent reuses it across agents via Meko Cloud.</p>
</header>

<div class="wrap">
  <div class="explain">
    <strong>In 30 seconds:</strong> Best Before reuses a stored fix (<strong>USE</strong>) only when every condition on its label matches the ticket, the fix has not expired, has not been superseded, and has not failed before. If a label condition fails or the fix failed before, it returns <strong>EXPIRED</strong> and flags for human review; if facts are missing it asks (<strong>RECHECK</strong>); if no fix fits it escalates (<strong>ESCALATE</strong>).
  </div>

  <div class="tabs">
    <button class="tab active" data-tab="demo">4-Step Demo</button>
    <button class="tab" data-tab="results">Results (Benchmark)</button>
    <button class="tab" data-tab="trace">Meko Trace &amp; Capabilities</button>
  </div>

  <div id="tab-demo">
    <div class="grid">
      <div class="card">
        <h2>Ticket</h2>
        <div class="steps">
          <button class="step-btn" data-preset="step1">1. First time (chat-agent)</button>
          <button class="step-btn" data-preset="step2">2. Repeat (email-agent)</button>
          <button class="step-btn" data-preset="step3">3. Expired version</button>
          <button class="step-btn" data-preset="step4a">4a. Confirm USE</button>
          <span class="step-note">4b. Press “This fix failed”</span>
          <button class="step-btn" data-preset="step4c">4c. Re-run after fail</button>
        </div>
        <div class="row">
          <label for="agent-select"><strong>Agent:</strong></label>
          <select id="agent-select">
            <option value="chat-agent">chat-agent</option>
            <option value="email-agent">email-agent</option>
          </select>
          <span class="small">Session: <span id="session-badge" class="mono"></span></span>
        </div>
        <textarea id="ticket-input" maxlength="2000" placeholder="Enter support ticket (plain text, max 2000 chars)..."></textarea>
        <div class="row" style="margin-top:8px;">
          <button id="run-btn" class="btn">Run step 1</button>
          <button id="cleanup-btn" class="btn secondary">Clear session memories</button>
          <span id="char-count" class="small">0 / 2000</span>
        </div>
        <div id="quote-section" class="hidden" style="margin-top:12px;">
          <div class="small" style="margin-bottom:4px;"><strong>Ticket with model-quoted evidence highlighted (plain text):</strong></div>
          <div id="quote-box" class="quote-box"></div>
        </div>
      </div>

      <div class="card" id="decision-card">
        <h2>Decision &amp; label</h2>
        <div id="banner-area"></div>
        <div id="before-failure-note" class="small hidden" style="margin-bottom:6px; font-weight:700;">Before the failure report</div>
        <div id="decision-area"><span class="small">Run step 1 to start.</span></div>

        <div id="retry-box" class="hidden" style="margin-top:12px;">
          <button id="retry-btn" class="btn">Retry</button>
        </div>

        <div id="approve-box" class="hidden" style="margin-top:12px; padding:10px; border:1px solid #93c5fd; background:#eff6ff; border-radius:6px;">
          <strong>Step 1 human review:</strong> No approved fix matched yet. Approve the prepared fix with its Best Before label (<span class="mono">invalidate_on.on_failure = true</span>, expires <span class="mono">2027-06-30</span>) and write it to Meko Cloud.
          <div style="margin-top:8px;">
            <button id="approve-btn" class="btn ok">Approve &amp; write to Meko</button>
          </div>
        </div>

        <div id="next-box" class="hidden" style="margin-top:12px;">
          <button id="next-btn" class="btn"></button>
        </div>

        <div id="fail-box" class="hidden" style="margin-top:12px; padding:10px; border:1px solid #fca5a5; background:#fef2f2; border-radius:6px;">
          <strong>4b. Failure report:</strong> Mark this exact Meko memory ID as failed (<span class="mono">failure_count + 1</span> written directly in Meko, then read back).
          <div style="margin-top:8px;">
            <button id="fail-btn" class="btn danger">4b. This fix failed</button>
            <div id="fail-progress" class="hidden" role="status" aria-live="polite" style="margin-top:8px; font-weight:600;">Updating Meko…</div>
          </div>
        </div>

        <div id="answer-section" class="hidden">
          <div class="small" style="margin-top:10px;"><strong>Customer answer:</strong></div>
          <div id="answer-box" class="answer-box"></div>
        </div>

        <div id="label-section" class="hidden" style="margin-top:12px;">
          <div class="small"><strong>Memory label (read from Meko):</strong></div>
          <div id="label-card"></div>
        </div>

        <div id="cond-section" class="hidden" style="margin-top:12px;">
          <div class="small"><strong>Condition checks:</strong></div>
          <table id="cond-table" class="stack"><thead><tr><th>Condition</th><th>Status</th><th>Detail</th></tr></thead><tbody></tbody></table>
        </div>
      </div>
    </div>

    <div class="card" style="margin-top:14px;">
      <h2>First time vs repeat (measured live from your step 1 and step 2 runs)</h2>
      <div class="small">Live measurements only, never mixed with benchmark numbers. Human approval wait time is recorded separately.</div>
      <table class="stack">
        <thead>
          <tr>
            <th>Run</th><th>Agent</th><th>Decision</th><th>Memory ID</th>
            <th>Run time (ms)</th><th>Human wait (ms)</th><th>Tokens (in/out)</th>
            <th>Steps (search / model / write / approve)</th>
          </tr>
        </thead>
        <tbody id="compare-body">
          <tr><td colspan="8" class="small">Run step 1 and step 2 to populate live measurements.</td></tr>
        </tbody>
      </table>
      <p class="small" id="compare-note" style="margin:8px 0 0;">The repeat run makes an extra model call to verify each condition. The first run has no fix yet and must wait for a person to approve one.</p>
    </div>
  </div>

  <div id="tab-results" class="hidden">
    <div class="card">
      <h2>Benchmark results (40 tickets &times; 3 runs = 120 outputs/system)</h2>
      <div class="small" id="bench-source"></div>
      <table class="stack">
        <thead>
          <tr><th>System</th><th>Fully correct</th><th>Reused the right fix</th><th>Wrong reuse</th><th>Harm</th><th>Mean tokens</th><th>Model time, median (s)</th><th>Mean model calls</th></tr>
        </thead>
        <tbody id="bench-systems"></tbody>
      </table>
      <h2 style="margin-top:16px;">Four protocol thresholds (failed and inconclusive shown clearly)</h2>
      <table class="stack">
        <thead><tr><th>Threshold</th><th>Status</th><th>Requirement</th><th>Observed</th><th>Note</th></tr></thead>
        <tbody id="bench-gates"></tbody>
      </table>
    </div>
  </div>

  <div id="tab-trace" class="hidden">
    <div class="card">
      <h2>Live Meko MCP call trace (this session)</h2>
      <div class="small">Every call below hit Meko Cloud directly. Active memory ID: <span id="active-mem-id" class="mono">none</span></div>
      <table class="stack">
        <thead><tr><th>#</th><th>Tool</th><th>Agent</th><th>Latency (ms)</th><th>Memory ID</th><th>OK</th><th>Detail</th></tr></thead>
        <tbody id="trace-body"><tr><td colspan="7" class="small">No Meko calls yet.</td></tr></tbody>
      </table>
      <h2 style="margin-top:16px;">Raw answer strings from the decision code</h2>
      <div class="small">The decision card shows a plain sentence for EXPIRED; the original string from the locked decision code is kept here.</div>
      <table class="stack">
        <thead><tr><th>#</th><th>Step</th><th>Decision</th><th>Raw final_answer</th></tr></thead>
        <tbody id="raw-body"><tr><td colspan="4" class="small">No runs yet.</td></tr></tbody>
      </table>
      <h2 style="margin-top:16px;">Meko capabilities (honest status)</h2>
      <table class="stack">
        <thead><tr><th>Capability</th><th>Used?</th><th>Evidence / note</th></tr></thead>
        <tbody id="cap-body"></tbody>
      </table>
    </div>
  </div>
</div>

<script>
(() => {
  const sidKey = "bb_demo_session_id";
  let sessionId = sessionStorage.getItem(sidKey);
  if (!sessionId) {
    sessionId = "s-" + (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, "").slice(0, 16) : Math.random().toString(36).slice(2, 18));
    sessionStorage.setItem(sidKey, sessionId);
  }
  document.getElementById("session-badge").textContent = sessionId;

  let configData = null;
  let activeMemoryId = null;
  let step1EscalateAt = null;
  let currentPreset = "step1";
  let failedMarked = false;
  const liveCompare = { step1: null, step2: null };
  const allTrace = [];
  const rawAnswers = [];

  const elTicket = document.getElementById("ticket-input");
  const elAgent = document.getElementById("agent-select");
  const elChar = document.getElementById("char-count");
  const elBanner = document.getElementById("banner-area");
  const elDecision = document.getElementById("decision-area");
  const elApproveBox = document.getElementById("approve-box");
  const elFailBox = document.getElementById("fail-box");
  const elNextBox = document.getElementById("next-box");
  const elNextBtn = document.getElementById("next-btn");
  const elRetryBox = document.getElementById("retry-box");
  const elAnswerSec = document.getElementById("answer-section");
  const elAnswerBox = document.getElementById("answer-box");
  const elLabelSec = document.getElementById("label-section");
  const elLabelCard = document.getElementById("label-card");
  const elCondSec = document.getElementById("cond-section");
  const elCondBody = document.querySelector("#cond-table tbody");
  const elQuoteSec = document.getElementById("quote-section");
  const elQuoteBox = document.getElementById("quote-box");
  const runBtn = document.getElementById("run-btn");

  const STEP_LABEL = { step1: "step 1", step2: "step 2", step3: "step 3", step4a: "step 4a", step4c: "step 4c" };
  const NEXT = {
    step2: { label: "Next: send the same problem to email-agent", preset: "step2" },
    step3: { label: "Next: step 3, same fault on version 3.5.0", preset: "step3" },
    step4a: { label: "Next: 4a, go back to the valid version and confirm USE", preset: "step4a" },
    step4c: { label: "Next: 4c, send the same input to chat-agent", preset: "step4c" },
  };

  function clearEl(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  function labelCells(table) {
    const heads = Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent);
    table.querySelectorAll("tbody tr").forEach((tr) => {
      Array.from(tr.children).forEach((td, i) => { if (heads[i] && !td.hasAttribute("colspan")) td.setAttribute("data-label", heads[i]); });
    });
  }
  function labelAllTables() { document.querySelectorAll("table.stack").forEach(labelCells); }

  function setRunPrimary(isPrimary) {
    runBtn.classList.toggle("secondary", !isPrimary);
  }

  function markBeforeFailure(on) {
    document.getElementById("before-failure-note").classList.toggle("hidden", !on);
    [elDecision, elAnswerSec, elCondSec].forEach((el) => el.classList.toggle("before-failure", on));
  }

  function clearResults() {
    markBeforeFailure(false);
    showBanner("", "");
    clearEl(elDecision);
    const s = document.createElement("span");
    s.className = "small";
    s.textContent = "Press “" + runBtn.textContent + "” to run this step.";
    elDecision.appendChild(s);
    [elApproveBox, elFailBox, elNextBox, elRetryBox, elAnswerSec, elLabelSec, elCondSec, elQuoteSec].forEach((el) => el.classList.add("hidden"));
    elAnswerBox.classList.remove("held");
  }

  function showBanner(type, text) {
    clearEl(elBanner);
    if (!text) return;
    const d = document.createElement("div");
    d.className = "banner " + type;
    d.textContent = text;
    elBanner.appendChild(d);
  }

  function showNext(key) {
    const n = NEXT[key];
    if (!n) { elNextBox.classList.add("hidden"); return; }
    elNextBtn.textContent = n.label;
    elNextBtn.setAttribute("data-goto", n.preset);
    elNextBox.classList.remove("hidden");
    setRunPrimary(false);
  }

  function scrollToDecision() {
    if (window.innerWidth <= 820) {
      document.getElementById("decision-card").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  elTicket.addEventListener("input", () => {
    elChar.textContent = elTicket.value.length + " / 2000";
  });

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = btn.getAttribute("data-tab");
      ["demo", "results", "trace"].forEach((id) => {
        document.getElementById("tab-" + id).classList.toggle("hidden", id !== target);
      });
    });
  });

  function renderHighlightedTicket(text, quotes) {
    clearEl(elQuoteBox);
    const spans = [];
    for (const q of (quotes || [])) {
      if (!q || typeof q.quote !== "string" || !q.quote) continue;
      const idx = text.indexOf(q.quote);
      if (idx >= 0) spans.push([idx, idx + q.quote.length]);
    }
    spans.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const s of spans) {
      if (!merged.length || s[0] > merged[merged.length - 1][1]) merged.push(s);
      else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], s[1]);
    }
    let pos = 0;
    for (const [start, end] of merged) {
      if (start > pos) elQuoteBox.appendChild(document.createTextNode(text.slice(pos, start)));
      const m = document.createElement("mark");
      m.textContent = text.slice(start, end);
      elQuoteBox.appendChild(m);
      pos = end;
    }
    if (pos < text.length) elQuoteBox.appendChild(document.createTextNode(text.slice(pos)));
    elQuoteSec.classList.remove("hidden");
  }

  function renderLabelCard(mem, failReason) {
    clearEl(elLabelCard);
    if (!mem) { elLabelSec.classList.add("hidden"); return; }
    elLabelSec.classList.remove("hidden");
    const tbl = document.createElement("table");
    tbl.className = "stack";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    ["Field", "Value"].forEach((h) => { const th = document.createElement("th"); th.textContent = h; hr.appendChild(th); });
    thead.appendChild(hr); tbl.appendChild(thead);
    const tb = document.createElement("tbody");
    const rows = [
      ["memory_id (Meko)", mem.memory_id, false],
      ["product", mem.product, false],
      ["version_range", mem.version_range.min_inclusive + " <= v < " + mem.version_range.max_exclusive, failReason === "version"],
      ["required_configuration", JSON.stringify(mem.required_configuration), false],
      ["required_observations", JSON.stringify(mem.required_observations), false],
      ["expires_at", mem.expires_at, failReason === "time"],
      ["superseded_by", String(mem.superseded_by), failReason === "superseded"],
      ["failure_count / on_failure", mem.failure_count + " / " + Boolean(mem.invalidate_on && mem.invalidate_on.on_failure), failReason === "failed_before"],
    ];
    for (const [k, v, isFail] of rows) {
      const tr = document.createElement("tr");
      tr.className = "label-row" + (isFail ? " fail-line" : "");
      const td1 = document.createElement("td"); td1.textContent = k; td1.setAttribute("data-label", "Field");
      const td2 = document.createElement("td"); td2.className = "mono"; td2.textContent = v; td2.setAttribute("data-label", "Value");
      tr.appendChild(td1); tr.appendChild(td2); tb.appendChild(tr);
    }
    tbl.appendChild(tb);
    elLabelCard.appendChild(tbl);
  }

  function appendTrace(entries) {
    for (const e of (entries || [])) allTrace.push(e);
    document.getElementById("active-mem-id").textContent = activeMemoryId || "none";
    const tbody = document.getElementById("trace-body");
    clearEl(tbody);
    if (!allTrace.length) {
      const tr = document.createElement("tr"); const td = document.createElement("td");
      td.colSpan = 7; td.className = "small"; td.textContent = "No Meko calls yet."; tr.appendChild(td); tbody.appendChild(tr);
    }
    allTrace.forEach((e, i) => {
      const tr = document.createElement("tr");
      [String(i + 1), e.tool, e.agent_id, String(e.ms), e.memory_id || "-", e.ok ? "YES" : "NO", e.detail || (e.hits !== undefined ? "hits=" + e.hits : "-")].forEach((val, idx) => {
        const td = document.createElement("td");
        if (idx === 4) td.className = "mono";
        td.textContent = val;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    labelCells(document.getElementById("trace-body").parentElement);
  }

  function appendRawAnswer(step, decision, raw) {
    rawAnswers.push({ step, decision, raw });
    const tbody = document.getElementById("raw-body");
    clearEl(tbody);
    rawAnswers.forEach((e, i) => {
      const tr = document.createElement("tr");
      [String(i + 1), e.step, e.decision, e.raw == null ? "-" : e.raw].forEach((val) => {
        const td = document.createElement("td"); td.textContent = val; tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });
    labelCells(tbody.parentElement);
  }

  function renderCompare() {
    const tbody = document.getElementById("compare-body");
    clearEl(tbody);
    const items = [
      ["Step 1 (first time)", liveCompare.step1],
      ["Step 2 (repeat)", liveCompare.step2],
    ].filter(([, v]) => Boolean(v));
    if (!items.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 8; td.className = "small"; td.textContent = "Run step 1 and step 2 to populate live measurements.";
      tr.appendChild(td); tbody.appendChild(tr); return;
    }
    for (const [label, r] of items) {
      const tr = document.createElement("tr");
      const cols = [
        label, r.agent_id, r.decision, r.memory_id || "-",
        String(r.elapsed_ms), r.human_wait_ms != null ? String(r.human_wait_ms) : "-",
        r.tokens.input + " / " + r.tokens.output,
        r.steps.search + " / " + r.steps.model + " / " + r.steps.write_share + " / " + r.steps.human_approval,
      ];
      cols.forEach((c, idx) => {
        const td = document.createElement("td");
        if (idx === 3) td.className = "mono";
        td.textContent = c;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    labelCells(tbody.parentElement);
  }

  function fillRow(tbody, values, statusIdx) {
    const tr = document.createElement("tr");
    values.forEach((v, idx) => {
      const td = document.createElement("td");
      if (idx === statusIdx) td.className = v === "PASS" ? "st-ok" : v === "FAIL" ? "st-fail" : v === "INCONCLUSIVE" ? "st-missing" : (v === "YES" ? "st-ok" : "st-missing");
      td.textContent = v; tr.appendChild(td);
    });
    tbody.appendChild(tr);
  }

  async function loadConfig() {
    const res = await fetch("/api/config");
    configData = await res.json();
    document.getElementById("bench-source").textContent = "Source: " + configData.benchmark_results.source + " — Overall: " + configData.benchmark_results.overall_verdict;
    const sb = document.getElementById("bench-systems");
    for (const s of configData.benchmark_results.systems) {
      fillRow(sb, [s.name, s.full_correct, s.eligible_recall, s.false_reuse, s.harm, String(s.avg_tokens), String(s.median_model_s), String(s.avg_model_calls)], -1);
    }
    const gb = document.getElementById("bench-gates");
    for (const g of configData.benchmark_results.gates) {
      fillRow(gb, [g.name, g.status, g.requirement, g.observed, g.note], 1);
    }
    const cb = document.getElementById("cap-body");
    for (const c of configData.meko_capabilities) {
      fillRow(cb, [c.feature, c.used ? "YES" : "NO", c.evidence], 1);
    }
    labelAllTables();
    applyPreset("step1", false);
  }

  function stepForCurrentInput() {
    if (!configData) return null;
    const p = configData.presets[currentPreset];
    if (p && p.ticket_text.trim() === elTicket.value.trim() && p.agent_id === elAgent.value) return currentPreset;
    return null;
  }

  function applyPreset(key, clear) {
    if (!configData || !configData.presets[key]) return;
    const p = configData.presets[key];
    currentPreset = key;
    elAgent.value = p.agent_id;
    elTicket.value = p.ticket_text;
    elChar.textContent = elTicket.value.length + " / 2000";
    runBtn.textContent = "Run " + STEP_LABEL[key];
    document.querySelectorAll(".step-btn").forEach((b) => b.classList.toggle("current", b.getAttribute("data-preset") === key));
    if (clear) clearResults();
    setRunPrimary(true);
  }

  document.querySelectorAll(".step-btn").forEach((btn) => {
    btn.addEventListener("click", () => applyPreset(btn.getAttribute("data-preset"), true));
  });

  elNextBtn.addEventListener("click", () => {
    const key = elNextBtn.getAttribute("data-goto");
    applyPreset(key, true);
    runStep();
  });

  async function runStep() {
    memorySaveBlocked = null;
    document.getElementById("approve-btn").disabled = false;
    runBtn.disabled = true;
    elNextBtn.disabled = true;
    const stepKey = stepForCurrentInput();
    clearResults();
    clearEl(elDecision);
    elDecision.textContent = "Running against Meko Cloud + Workers AI...";

    try {
      const res = await fetch("/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: sessionId,
          agent_id: elAgent.value,
          ticket_text: elTicket.value,
          step: stepKey,
        }),
      });
      const data = await res.json();
      appendTrace(data.meko_trace || []);

      if (!res.ok || !data.ok) {
        showBanner("err", "Error (" + (data.error || res.status) + "): " + (data.message || "Request failed"));
        clearEl(elDecision);
        elDecision.textContent = "No decision (error).";
        elRetryBox.classList.remove("hidden");
        return;
      }

      if (data.meko_busy) {
        showBanner("warn", "Meko is busy. Try again in 60 seconds.");
        clearEl(elDecision);
        elDecision.textContent = "No decision.";
        elRetryBox.classList.remove("hidden");
        return;
      }

      if (data.recorded_run) {
        showBanner("warn", "Recorded run — " + (data.quota_note || "A free-tier limit is exhausted."));
        if (!data.output) {
          clearEl(elDecision);
          const b = document.createElement("span");
          b.className = "badge RECORDED";
          b.textContent = "Quota exhausted";
          elDecision.appendChild(b);
          return;
        }
      }

      const out = data.output;
      clearEl(elDecision);

      if (out.status === "INVALID") {
        const b = document.createElement("span");
        b.className = "badge INVALID";
        b.textContent = "No decision";
        elDecision.appendChild(b);
        const m = document.createElement("div");
        m.style.marginTop = "6px";
        m.textContent = "No decision: the model output failed validation.";
        elDecision.appendChild(m);
        appendRawAnswer(stepKey || "custom", "INVALID", (out.invalid_reason || "") + " | " + (out.final_answer || ""));
        elRetryBox.classList.remove("hidden");
        setRunPrimary(false);
        return;
      }

      const badge = document.createElement("span");
      badge.className = "badge " + out.decision;
      badge.textContent = out.decision;
      elDecision.appendChild(badge);

      const meta = document.createElement("div");
      meta.className = "small";
      meta.style.marginTop = "6px";
      const reason = out.next_step && out.next_step.code === "HUMAN_REVIEW_OLD_FIX" ? " (reason: " + out.next_step.parameters.reason + ")" : "";
      const timing = data.recorded_run
        ? "recorded " + data.recorded_at_utc + " | recorded run time " + data.elapsed_ms + " ms"
        : data.elapsed_ms + " ms | tokens: " + data.tokens.input + "/" + data.tokens.output;
      meta.textContent = "Next step: " + out.next_step_code + reason + " | " + timing + (out.memory_id ? " | memory ID " + out.memory_id : "");
      elDecision.appendChild(meta);

      appendRawAnswer(stepKey || "custom", out.decision, out.final_answer);
      renderHighlightedTicket(elTicket.value, out.quotes);
      if (out.decision === "EXPIRED") {
        elAnswerBox.textContent = "Not sent. A person must review the old fix.";
        elAnswerBox.classList.add("held");
      } else {
        elAnswerBox.textContent = out.final_answer;
      }
      elAnswerSec.classList.remove("hidden");

      const failReason = out.next_step && out.next_step.code === "HUMAN_REVIEW_OLD_FIX" ? out.next_step.parameters.reason : null;
      renderLabelCard(data.matched_memory, failReason);

      clearEl(elCondBody);
      if (data.condition_details && data.condition_details.length) {
        elCondSec.classList.remove("hidden");
        for (const c of data.condition_details) {
          const tr = document.createElement("tr");
          const statusText = c.status === "not_checked" ? "Not checked" : c.status.toUpperCase();
          [c.label, statusText, c.detail].forEach((val, idx) => {
            const td = document.createElement("td");
            if (idx === 1) td.className = "st-" + c.status;
            td.textContent = val; tr.appendChild(td);
          });
          elCondBody.appendChild(tr);
        }
        labelCells(elCondBody.parentElement);
      } else {
        elCondSec.classList.add("hidden");
      }

      if (data.recorded_run) return;

      if (out.decision === "ESCALATE" && !activeMemoryId && stepKey === "step1") {
        elApproveBox.classList.remove("hidden");
        setRunPrimary(false);
        step1EscalateAt = Date.now();
        liveCompare.step1 = {
          agent_id: data.agent_id,
          decision: out.decision,
          memory_id: null,
          elapsed_ms: data.elapsed_ms,
          human_wait_ms: null,
          tokens: data.tokens,
          steps: { ...data.steps },
        };
        renderCompare();
      } else if (activeMemoryId && stepKey === "step2" && !liveCompare.step2) {
        liveCompare.step2 = {
          agent_id: data.agent_id,
          decision: out.decision,
          memory_id: out.memory_id,
          elapsed_ms: data.elapsed_ms,
          human_wait_ms: 0,
          tokens: data.tokens,
          steps: { ...data.steps },
        };
        renderCompare();
      }

      if (stepKey === "step2") showNext("step3");
      if (stepKey === "step3") showNext("step4a");
      if (stepKey === "step4a" && out.decision === "USE" && out.memory_id) {
        activeMemoryId = out.memory_id;
        elFailBox.classList.remove("hidden");
        setRunPrimary(false);
      }
      if (stepKey === "step2" && out.decision === "USE" && out.memory_id) activeMemoryId = out.memory_id;
    } catch (err) {
      showBanner("err", "Network error: " + String(err));
      elRetryBox.classList.remove("hidden");
    } finally {
      runBtn.disabled = false;
      elNextBtn.disabled = false;
      scrollToDecision();
    }
  }

  runBtn.addEventListener("click", runStep);
  document.getElementById("retry-btn").addEventListener("click", runStep);

  let memorySaveBlocked = null;
  function showMemoryQuota(data, button) {
    showBanner("warn", data.message);
    const rec = data.recorded_preview;
    if (!rec || !rec.output) return;
    memorySaveBlocked = button;
    const view = document.createElement("button");
    view.className = "btn secondary";
    view.type = "button";
    view.textContent = "View recorded run";
    elDecision.appendChild(document.createElement("br"));
    elDecision.appendChild(view);
    view.addEventListener("click", () => {
      clearEl(elDecision);
      showBanner("warn", "Recorded run — " + data.message + " Recorded at " + rec.recorded_at_utc + ". Not a live run.");
      const badge = document.createElement("span");
      badge.className = "badge RECORDED";
      badge.textContent = "Recorded example: " + rec.output.decision;
      elDecision.appendChild(badge);
      clearEl(elAnswerBox);
      elAnswerBox.textContent = rec.output.final_answer || "";
      elAnswerSec.classList.remove("hidden");
      elLabelSec.classList.add("hidden");
      elCondSec.classList.add("hidden");
      elApproveBox.classList.add("hidden");
      elFailBox.classList.add("hidden");
      elNextBox.classList.add("hidden");
    }, { once: true });
  }

  document.getElementById("approve-btn").addEventListener("click", async () => {
    const btn = document.getElementById("approve-btn");
    btn.disabled = true;
    const humanWaitMs = step1EscalateAt ? Date.now() - step1EscalateAt : 0;
    try {
      const res = await fetch("/api/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, agent_id: "chat-agent" }),
      });
      const data = await res.json();
      appendTrace(data.meko_trace || []);
      if (!res.ok || !data.ok) {
        if (data.error === "meko_memory_quota") {
          showMemoryQuota(data, btn);
          return;
        }
        showBanner("err", "Approve failed: " + (data.message || res.status));
        return;
      }
      activeMemoryId = data.memory_id;
      elApproveBox.classList.add("hidden");
      showBanner("info", "Approved and written to Meko Cloud. Memory ID: " + data.memory_id);
      renderLabelCard(data.memory, null);
      showNext("step2");
      if (liveCompare.step1) {
        liveCompare.step1.memory_id = data.memory_id;
        liveCompare.step1.human_wait_ms = humanWaitMs;
        liveCompare.step1.elapsed_ms += data.elapsed_ms;
        liveCompare.step1.steps.write_share += 1;
        liveCompare.step1.steps.human_approval += 1;
        renderCompare();
      }
    } finally {
      btn.disabled = memorySaveBlocked === btn;
    }
  });

  document.getElementById("fail-btn").addEventListener("click", async () => {
    if (!activeMemoryId) return;
    const btn = document.getElementById("fail-btn");
    if (btn.disabled) return;
    btn.disabled = true;
    showBanner("", "");
    const progress = document.getElementById("fail-progress");
    progress.classList.remove("hidden");
    elFailBox.setAttribute("aria-busy", "true");
    try {
      const res = await fetch("/api/fail", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId, agent_id: elAgent.value, memory_id: activeMemoryId }),
      });
      const data = await res.json();
      appendTrace(data.meko_trace || []);
      if (!res.ok || !data.ok) {
        if (data.error === "meko_memory_quota") showMemoryQuota(data, btn);
        else showBanner("err", "Failure update failed: " + (data.message || res.status));
        return;
      }
      failedMarked = true;
      elFailBox.classList.add("hidden");
      markBeforeFailure(true);
      showBanner("info", "4b done: Meko memory ID " + data.memory_id + " now has failure_count=" + data.memory.failure_count + " (read back from Meko).");
      renderLabelCard(data.memory, "failed_before");
      showNext("step4c");
    } catch (err) {
      showBanner("err", "Failure update failed: " + String(err));
    } finally {
      progress.classList.add("hidden");
      elFailBox.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  });

  document.getElementById("cleanup-btn").addEventListener("click", async () => {
    const btn = document.getElementById("cleanup-btn");
    btn.disabled = true;
    try {
      const res = await fetch("/api/session/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: sessionId }),
      });
      const data = await res.json();
      appendTrace(data.meko_trace || []);
      activeMemoryId = null;
      failedMarked = false;
      liveCompare.step1 = null;
      liveCompare.step2 = null;
      renderCompare();
      applyPreset("step1", true);
      if (!res.ok || !data.ok) {
        showBanner("err", "Cleanup failed: " + (data.message || res.status));
      } else {
        showBanner("info", "Cleaned up " + data.deleted_ids.length + " Meko record(s). Records of this session left: " + data.remaining_session_records + ".");
      }
    } finally {
      btn.disabled = false;
    }
  });

  window.addEventListener("pagehide", () => {
    try {
      navigator.sendBeacon("/api/session/cleanup", new Blob([JSON.stringify({ session_id: sessionId })], { type: "application/json" }));
    } catch (e) { /* stale sweep still removes old sessions */ }
  });

  loadConfig();
})();
</script>
</body>
</html>`;
}
