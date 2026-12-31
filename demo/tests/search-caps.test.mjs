
import http from "node:http";
import test from "node:test";
import path from "node:path";
import assert from "node:assert/strict";
const w = (await import(path.resolve(import.meta.dirname, "../dist/worker.js"))).default;

const mem = new Map();
let n = 0;
let searchMode = "ok"; // ok | busy | search_quota
let modelMode = "ok"; // ok | quota
let searches = 0;
const T = {
  conversation_create: () => ({ conversation_id: "c" + (++n) }),
  memory_add: (a) => { const id = "m-" + String(++n).padStart(4, "0"); mem.set(id, { id, memory: a.text, data: a.text }); return { results: [{ id }] }; },
  context_search: (a) => {
    searches++;
    if (searchMode === "busy") return { __error: "too many requests for this token; retry after 60s" };
    if (searchMode === "search_quota") return { __error: "context search quota exceeded" };
    return { results: { memory: [...mem.values()].reverse().slice(0, a.limit) } };
  },
  memory_get_by_id: (a) => mem.get(a.memory_id) ?? { error: "nf" },
  memory_update: (a) => { const row = mem.get(a.memory_id); if (row) { row.memory = a.text; row.data = a.text; } return { message: "ok" }; },
  memory_get_all: () => ({ memories: [...mem.values()], total_pages: 1 }),
  memory_delete_by_id: (a) => { mem.delete(a.memory_id); return { message: "ok" }; },
};
const server = http.createServer(async (q, s) => {
  let b = "";
  for await (const c of q) b += c;
  const { params: p } = JSON.parse(b);
  const r = T[p.name](p.arguments || {});
  if (r && r.__error) {
    s.end(JSON.stringify({ result: { isError: true, content: [{ text: JSON.stringify({ error: r.__error, detail: r.__error }) }] } }));
    return;
  }
  s.end(JSON.stringify({ result: { content: [{ text: JSON.stringify(r) }] } }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

const AI = {
  run: async (_, pl) => {
    if (modelMode === "quota") throw new Error("3036: Account limited: you have used up your daily free allocation of 10,000 neurons");
    const p = pl.messages[0].content;
    let o;
    if (p.startsWith("Task: verify")) {
      const f = pl.response_format.json_schema.schema.properties;
      o = { memory_id: f.memory_id.enum[0], condition_results: f.condition_results.items.properties.condition_id.enum.map((c) => ({ condition_id: c, verdict: "YES" })) };
    } else {
      const t = globalThis.T_ || "";
      const ids = pl.response_format.json_schema.schema.properties.memory_id?.anyOf?.[0]?.enum ?? [];
      const g = (re, v) => { const m = t.match(re); return m ? { value: v ?? m[1], quote: m[0] } : null; };
      const c = {}, ob = {};
      const b = g(/batch_flush_mode (?:set to|is) burst/, "burst"); if (b) c.batch_flush_mode = b;
      const k = g(/4 queue_workers|queue_workers (?:is|at) 4/, 4); if (k) c.queue_workers = k;
      const st = g(/HTTP 429|status_code 429/, 429); if (st) ob.status_code = st;
      const rr = g(/retry_queue_stuck (?:flag )?is true/, true); if (rr) ob.retry_queue_stuck = rr;
      const id = ids[0] ?? null;
      const ver = t.match(/\d+\.\d+\.\d+/);
      o = { version: ver ? { value: ver[0], quote: ver[0] } : null, configuration: c, observations: ob, search_query: "x", decision: id ? "USE" : "ESCALATE", memory_id: id, next_step: id ? { code: "APPLY_APPROVED_FIX", parameters: { memory_id: id } } : { code: "HUMAN_NEW_ISSUE", parameters: {} } };
    }
    return { choices: [{ message: { content: JSON.stringify(o) } }], usage: { prompt_tokens: 1100, completion_tokens: 190 } };
  },
};

import { makeSQLiteD1 as makeD1 } from "./helpers/sqlite-d1.mjs";

test("Meko busy, exhaustion reasons, and persistent demo caps", async () => {
const caps = makeD1();
const env = { AI, MEKO_API_KEY: "x", IP_HASH_SALT: "test-only-salt", MEKO_MCP_URL: `http://127.0.0.1:${server.address().port}/`, CAPS: caps, DEMO_MEKO_DATAPACK_ID: "test-demo-datapack" };

async function call(path, body, headers = {}) {
  if (body?.ticket_text) globalThis.T_ = body.ticket_text;
  const r = await w.fetch(new Request("http://x" + path, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined }), env);
  return { status: r.status, data: await r.json() };
}

const cfg = (await call("/api/config")).data;
const P = cfg.presets;
const results = [];
function note(name, ok, extra) { results.push({ name, ok, ...extra }); assert.ok(ok, name + ": " + JSON.stringify(extra)); }

try {
  const sid = "mock-flow-01";
  let r = await call("/api/run", { session_id: sid, agent_id: P.step1.agent_id, ticket_text: P.step1.ticket_text, step: "step1" }, { "cf-connecting-ip": "1.1.1.1" });
  note("step1 live", r.data.output?.decision === "ESCALATE" && !r.data.recorded_run && !r.data.meko_busy, { decision: r.data.output?.decision, status: r.status, err: r.data.error, msg: r.data.message });
  const a = await call("/api/approve", { session_id: sid, agent_id: "chat-agent" });
  note("approve", !!a.data.memory_id, { id: a.data.memory_id, msg: a.data.message });

  searchMode = "busy";
  r = await call("/api/run", { session_id: sid, agent_id: P.step2.agent_id, ticket_text: P.step2.ticket_text, step: "step2" }, { "cf-connecting-ip": "1.1.1.1" });
  note("meko busy", r.data.meko_busy === true && r.data.recorded_run === false && r.data.output === null && r.data.message === "Meko is busy. Try again in 60 seconds.", { status: r.status, body: { meko_busy: r.data.meko_busy, recorded_run: r.data.recorded_run, output: r.data.output, message: r.data.message, note: r.data.quota_note } });
  searchMode = "ok";

  searchMode = "search_quota";
  r = await call("/api/run", { session_id: sid, agent_id: P.step2.agent_id, ticket_text: P.step2.ticket_text, step: "step2" }, { "cf-connecting-ip": "1.1.1.1" });
  note("meko search quota", r.data.recorded_run === true && /Meko search allowance/.test(r.data.quota_note || "") && r.data.output?.decision === "USE", { note: r.data.quota_note, decision: r.data.output?.decision, cause: r.data.quota_cause });
  searchMode = "ok";

  modelMode = "quota";
  r = await call("/api/run", { session_id: sid, agent_id: P.step1.agent_id, ticket_text: P.step1.ticket_text, step: "step1" }, { "cf-connecting-ip": "1.1.1.1" });
  note("model quota", r.data.recorded_run === true && /model free-tier quota/.test(r.data.quota_note || "") && r.data.output?.decision === "ESCALATE", { note: r.data.quota_note, decision: r.data.output?.decision, cause: r.data.quota_cause, status: r.status, err: r.data.error, msg: r.data.message });
  modelMode = "ok";

  // IP cap: same IP, 15 searches already partly used. Count current ip rows.
  const ip = "9.9.9.9";
  let ipHits = 0;
  let ipBlocked = null;
  for (let i = 0; i < 16; i++) {
    r = await call("/api/run", { session_id: "mock-ip-" + i + "-xx", agent_id: P.step1.agent_id, ticket_text: P.step1.ticket_text, step: "step1" }, { "cf-connecting-ip": ip });
    if (r.data.recorded_run && r.data.quota_cause === "ip_hourly_cap") { ipBlocked = i + 1; break; }
    if (!r.data.recorded_run && !r.data.meko_busy && r.data.output) ipHits++;
    else { ipBlocked = "unexpected " + JSON.stringify({ i, cause: r.data.quota_cause, err: r.data.error, msg: r.data.message, decision: r.data.output?.decision }); break; }
  }
  note("ip hourly cap", ipHits === 15 && ipBlocked === 16, { ipHits, ipBlocked, note: r.data.quota_note });

  // Fill site day to 40 using different IPs, then next is site cap.
  let guard = 0;
  while ((caps.site.get(new Date().toISOString().slice(0, 10)) || 0) < 40 && guard < 60) {
    guard++;
    await call("/api/run", { session_id: "mock-site-" + guard + "-yy", agent_id: P.step1.agent_id, ticket_text: P.step1.ticket_text, step: "step1" }, { "cf-connecting-ip": "8.8." + guard + ".1" });
  }
  const siteN = caps.site.get(new Date().toISOString().slice(0, 10));
  r = await call("/api/run", { session_id: "mock-site-over", agent_id: P.step2.agent_id, ticket_text: P.step2.ticket_text, step: "step2" }, { "cf-connecting-ip": "8.8.200.1" });
  note("site daily cap", siteN === 40 && r.data.recorded_run === true && r.data.quota_cause === "site_daily_cap" && /40 Meko searches per day/.test(r.data.quota_note || ""), { siteN, cause: r.data.quota_cause, note: r.data.quota_note, decision: r.data.output?.decision });

  assert.equal(results.length, 7);
} finally {
  server.close();
}

});
