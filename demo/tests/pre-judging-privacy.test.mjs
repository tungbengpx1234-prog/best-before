import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { makeSQLiteD1 } from "./helpers/sqlite-d1.mjs";
import { MekoDemoClient } from "../src/meko.ts";

const root = path.resolve(import.meta.dirname, "..");
const w = (await import(path.join(root, "dist/worker.js"))).default;
const FRIENDLY = "The demo cannot save new fixes right now. See the recorded run instead.";
const START = Date.parse("2026-12-31T10:00:00Z");
const END = Date.parse("2027-01-18T00:30:00+07:00");
const toolError = (body) => new Response(JSON.stringify({
  result: { isError: true, content: [{ type: "text", text: JSON.stringify(body) }] },
}));

async function harness(fn, { migrate = true, salt = "test-only-salt" } = {}) {
  const originalFetch = globalThis.fetch;
  const OriginalDate = globalThis.Date;
  let now = START;
  class FakeDate extends OriginalDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  globalThis.Date = FakeDate;
  const db = makeSQLiteD1({ migrate });
  const calls = [];
  const faults = {};
  const env = {
    AI: { run: async () => { calls.push("MODEL"); throw new Error("3036: model quota exceeded"); } },
    MEKO_API_KEY: "dummy",
    IP_HASH_SALT: salt,
    MEKO_MCP_URL: "http://mock.invalid/mcp",
    CAPS: db,
    DEMO_MEKO_DATAPACK_ID: "test-demo-datapack",
  };
  globalThis.fetch = async (input, init) => {
    if (String(input) !== env.MEKO_MCP_URL) throw new Error("Blocked external request");
    const { params } = JSON.parse(init.body);
    calls.push(params.name);
    if (faults[params.name]) {
      const f = faults[params.name];
      if (typeof f === "function") {
        const result = f();
        if (result) return result;
      } else return f();
    }
    let body;
    switch (params.name) {
      case "conversation_create": body = { conversation_id: "c1" }; break;
      case "memory_get_all": body = { memories: [], total_pages: 1 }; break;
      case "context_search": body = { results: { memory: [] } }; break;
      case "memory_add": body = { memory_id: "m1" }; break;
      default: throw new Error("Unexpected mock tool " + params.name);
    }
    return new Response(JSON.stringify({ result: { content: [{ text: JSON.stringify(body) }] } }));
  };
  try {
    const cfg = await (await w.fetch(new Request("http://x/api/config"), env)).json();
    let seq = 0;
    const run = async ({ ip = "198.51.100." + (++seq % 250 + 1), step = "step2", custom = false } = {}) => {
      const res = await w.fetch(new Request("http://x/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({
          session_id: "test-session-" + ++seq + "-xx",
          agent_id: cfg.presets[step].agent_id,
          ticket_text: custom ? "A synthetic custom ticket" : cfg.presets[step].ticket_text,
          step,
        }),
      }), env);
      const data = await res.json();
      return { status: res.status, data };
    };
    const post = async (route, body = {}) => {
      const res = await w.fetch(new Request("http://x" + route, {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.8" },
        body: JSON.stringify({ session_id: "test-approve-session", agent_id: "chat-agent", ...body }),
      }), env);
      return { status: res.status, data: await res.json() };
    };
    const caps = async () => (await w.fetch(new Request("http://x/api/search-caps"), env)).json();
    const searches = () => calls.filter((c) => c === "context_search").length;
    const rows = () => db.sqlite.prepare("SELECT ip, ts FROM ip_search ORDER BY ts").all();
    await fn({ env, db, calls, faults, run, post, caps, searches, rows, setTime: (t) => { now = t; } });
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.Date = OriginalDate;
    db.sqlite.close();
  }
}

test("cumulative cap stops at 100 across days and ends exactly at 00:30 18 January 2027 UTC+7", async () => {
  await harness(async (h) => {
    let initial = await h.caps();
    assert.equal(initial.pre_judging.used, 0);
    assert.equal(initial.pre_judging.ends_at, "2027-01-18T00:30:00+07:00");
    let allowed = 0;
    for (let d = 0; d < 3; d++) {
      h.setTime(START + d * 86400000);
      for (let i = 0; i < 40 && allowed < 100; i++) {
        const r = await h.run();
        assert.equal(r.data.quota_cause, "model_quota", JSON.stringify(r.data));
        allowed++;
      }
    }
    assert.equal(h.searches(), 100);
    let c = await h.caps();
    assert.equal(c.pre_judging.used, 100);
    assert.equal(c.pre_judging.remaining, 0);

    h.setTime(END - 1);
    const blocked = await h.run({ step: "step2" });
    assert.equal(blocked.data.recorded_run, true);
    assert.equal(blocked.data.recorded_step, "step2");
    assert.equal(blocked.data.quota_cause, "site_total_cap");
    assert.match(blocked.data.quota_note, /100 Meko searches before judging/);

    const custom = await h.run({ custom: true });
    assert.equal(custom.data.quota_cause, "site_total_cap");
    assert.equal(custom.data.output, null);
    assert.equal(h.searches(), 100);

    h.setTime(END);
    const after = await h.run();
    assert.equal(after.data.quota_cause, "model_quota");
    assert.equal(h.searches(), 101);
    c = await h.caps();
    assert.equal(c.pre_judging.active, false);
    assert.equal(c.pre_judging.used, 100);
    assert.equal(c.today.used, 1);

    for (let i = 0; i < 39; i++) await h.run();
    const daily = await h.run();
    assert.equal(daily.data.quota_cause, "site_daily_cap");
    assert.equal(h.searches(), 140);
  });
});

test("concurrent requests cannot exceed the cumulative cap", async () => {
  await harness(async (h) => {
    h.db.sqlite.prepare("UPDATE search_total SET n = 98").run();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => h.run({ ip: "192.0.2." + (i + 1) })));
    assert.equal(h.searches(), 2);
    assert.equal(results.filter((r) => r.data.quota_cause === "site_total_cap").length, 6);
    const c = await h.caps();
    assert.equal(c.pre_judging.used, 100);
    assert.equal(c.today.used, 2);
  });
});

test("ten sequential custom tickets consume ten searches without reaching the hourly IP cap", async () => {
  await harness(async (h) => {
    for (let i = 0; i < 10; i++) {
      const r = await h.run({ ip: "203.0.113.20", custom: true });
      assert.equal(r.data.quota_cause, "model_quota");
    }
    const c = await h.caps();
    assert.equal(h.searches(), 10);
    assert.equal(c.pre_judging.used, 10);
    assert.equal(c.pre_judging.remaining, 90);
    assert.equal(c.today.used, 10);
  });
});

test("visitor identifiers are salted daily hashes and the hourly limit survives midnight", async () => {
  await harness(async (h) => {
    const ip = "203.0.113.77";
    const ipv6 = "2001:db8::1234";
    h.setTime(Date.parse("2026-12-31T23:50:00Z"));
    for (let i = 0; i < 15; i++) await h.run({ ip });
    const before = h.rows();
    assert.equal(before.length, 15);
    for (const row of before) assert.match(row.ip, /^h1_[0-9a-f]{64}$/);
    assert.equal(new Set(before.map((r) => r.ip)).size, 1);

    h.setTime(Date.parse("2027-01-01T00:05:00Z"));
    const blocked = await h.run({ ip });
    assert.equal(blocked.data.quota_cause, "ip_hourly_cap");
    assert.equal(h.searches(), 15);

    await h.run({ ip: ipv6 });
    const report = JSON.stringify(await h.caps());
    assert.equal(report.includes(ip), false);
    assert.equal(report.includes(ipv6), false);
    assert.equal(report.includes("test-only-salt"), false);
    assert.equal(report.includes("h1_"), false);

    h.setTime(Date.parse("2027-01-01T01:00:00Z"));
    await h.run({ ip });
    const later = h.rows().at(-1).ip;
    assert.notEqual(later, before[0].ip);

    h.env.IP_HASH_SALT = "different-test-only-salt";
    await h.run({ ip });
    assert.notEqual(h.rows().at(-1).ip, later);

    const dump = JSON.stringify(h.rows());
    assert.equal(dump.includes(ip), false);
    assert.equal(dump.includes(ipv6), false);
    assert.throws(() => h.db.sqlite.prepare("INSERT INTO ip_search(ip, ts) VALUES (?, ?)").run(ip, Date.now()), /visitor_hash_required/);

    h.setTime(Date.parse("2027-01-01T04:00:00Z"));
    await h.caps();
    assert.equal(h.rows().length, 0);
    assert.equal((await h.caps()).pre_judging.used, 18);
  });
});

test("legacy raw IPs and expired rows are deleted when the page is opened", async () => {
  await harness(async (h) => {
    const insert = h.db.sqlite.prepare("INSERT INTO ip_search(ip, ts) VALUES (?, ?)");
    h.db.sqlite.exec("DROP TRIGGER ip_search_require_hash");
    insert.run("192.0.2.99", START);
    h.db.sqlite.exec(fs.readFileSync(path.join(root, "migrations/0002_total_cap_and_hashed_visitors.sql"), "utf8"));
    await w.fetch(new Request("http://x/"), h.env);
    assert.equal(h.rows().length, 0);
  });
});

test("missing salt or missing migration fails closed without searching or storing raw IPs", async () => {
  for (const options of [{ salt: "" }, { migrate: false }]) {
    await harness(async (h) => {
      const r = await h.run({ ip: "192.0.2.55" });
      assert.equal(r.status, 503);
      assert.equal(r.data.error, "cap_store_unavailable");
      assert.equal(h.searches(), 0);
      assert.equal(h.rows().length, 0);
    }, options);
  }
  await harness(async (h) => {
    h.db.sqlite.exec("DROP TRIGGER ip_search_count");
    const r = await h.run();
    assert.equal(r.status, 503);
    assert.equal(h.searches(), 0);
  });
});

test("automatic search retries are counted and cannot exceed the cumulative cap", async () => {
  await harness(async (h) => {
    let n = 0;
    h.faults.context_search = () => (++n === 1 ? new Response("unavailable", { status: 503 }) : null);
    await h.run({ ip: "192.0.2.10" });
    assert.equal(h.searches(), 2);
    assert.equal((await h.caps()).pre_judging.used, 2);

    h.db.sqlite.prepare("UPDATE search_total SET n = 99").run();
    h.faults.context_search = () => new Response("unavailable", { status: 503 });
    const r = await h.run({ ip: "192.0.2.11" });
    assert.equal(r.data.quota_cause, "site_total_cap");
    assert.equal(h.searches(), 3);
    assert.equal((await h.caps()).pre_judging.used, 100);
  });
});

for (const [name, response] of [
  ["documented tool error", () => toolError({ error: "free_tier_limit_reached", metric_name: "memory_adds" })],
  ["separate detail", () => toolError({ error: "free_tier_limit_reached", detail: "Upgrade your plan." })],
  ["quota wording", () => toolError({ error: "memory quota exceeded" })],
  ["HTTP 402", () => new Response(JSON.stringify({ error: "free_tier_limit_reached", metric_name: "memory_adds" }), { status: 402 })],
  ["HTTP 403", () => new Response(JSON.stringify({ error: "free_tier_limit_reached" }), { status: 403 })],
  ["JSON-RPC", () => new Response(JSON.stringify({ error: { code: -32000, message: "free_tier_limit_reached" } }))],
  ["structured content", () => new Response(JSON.stringify({ result: { isError: true, structuredContent: { error: "free_tier_limit_reached" } } }))],
]) {
  test("approve shows friendly message when memory limit is reached: " + name, async () => {
    await harness(async (h) => {
      h.faults.memory_add = response;
      const r = await h.post("/api/approve");
      assert.equal(r.status, 503, JSON.stringify(r.data));
      assert.equal(r.data.error, "meko_memory_quota");
      assert.equal(r.data.message, FRIENDLY);
      assert.equal(r.data.output, null);
      assert.equal(r.data.recorded_preview.step, "step2");
      assert.ok(r.data.recorded_preview.output.decision);
      assert.equal(JSON.stringify(r.data.meko_trace).includes("free_tier_limit_reached"), false);
      assert.equal(h.searches(), 0);
      assert.equal((await h.caps()).pre_judging.used, 0);
    });
  });
}

test("approve rate limits remain busy and unrelated errors are not reported as exhausted memory", async () => {
  await harness(async (h) => {
    h.faults.memory_add = () => toolError({ error: "RATE_LIMITED" });
    let r = await h.post("/api/approve");
    assert.equal(r.data.meko_busy, true);
    assert.equal(r.data.message, "Meko is busy. Try again in 60 seconds.");

    h.faults.memory_add = () => toolError({ error: "internal_error" });
    r = await h.post("/api/approve");
    assert.equal(r.status, 502);
    assert.equal(r.data.error, "meko_tool_error");

    h.faults.memory_add = null;
    r = await h.post("/api/approve");
    assert.equal(r.status, 200);
    assert.equal(r.data.memory_id, "m1");
  });
});

test("memory update exhaustion is classified as a memory write limit", async () => {
  const client = new MekoDemoClient({
    apiKey: "dummy",
    datapackId: "d",
    endpoint: "http://mock.invalid",
    fetchImpl: async () => toolError({ error: "free_tier_limit_reached", metric_name: "memory_adds" }),
  });
  await assert.rejects(client.callTool("memory_update", "chat-agent", {}), (e) => e.code === "meko_memory_quota");
});

test("rendered page contains valid JavaScript", async () => {
  await harness(async (h) => {
    const html = await (await w.fetch(new Request("http://x/"), h.env)).text();
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
    assert.ok(scripts.length > 0);
    for (const s of scripts) new vm.Script(s[1]);
    assert.ok(html.includes("function showMemoryQuota"));
  });
});
