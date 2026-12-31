import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const w = (await import(path.join(root, "dist/worker.js"))).default;
const { RECORDED_STEPS } = await import(path.join(root, "src/recorded_runs.ts"));

import { makeSQLiteD1 as makeD1 } from "./helpers/sqlite-d1.mjs";

const tool = (body, extra = {}) => ({ result: { isError: true, content: [{ type: "text", text: typeof body === "string" ? body : JSON.stringify(body) }], ...extra } });
const exhausted = { error: "free_tier_limit_reached", metric_name: "context_searches", usage_url: "https://cloud.mekodata.ai/usage" };

let seq = 0;
async function scenario(fn, fault) {
  const original = globalThis.fetch;
  const calls = [];
  const env = {
    AI: { run: async () => { calls.push("MODEL"); throw new Error("unexpected model call"); } },
    MEKO_API_KEY: "dummy", IP_HASH_SALT: "test-only-salt",
    MEKO_MCP_URL: "http://mock.invalid/mcp",
    CAPS: makeD1(),
    DEMO_MEKO_DATAPACK_ID: "test-demo-datapack",
  };
  globalThis.fetch = async (input, init) => {
    if (String(input) !== env.MEKO_MCP_URL) throw new Error("Blocked external request");
    const { params } = JSON.parse(init.body);
    calls.push(params.name);
    if (params.name === (fault?.tool || "context_search") && fault?.response) {
      const f = fault.response;
      if (f.http) return new Response(typeof f.httpBody === "string" ? f.httpBody : JSON.stringify(f.httpBody), { status: f.http });
      if (f.sse) return new Response("event: message\ndata: " + JSON.stringify(f.sse) + "\n\n", { status: 200 });
      return new Response(JSON.stringify(f), { status: 200 });
    }
    let body;
    if (params.name === "conversation_create") body = { conversation_id: "c1" };
    else if (params.name === "memory_get_all") body = { memories: [], total_pages: 1 };
    else if (params.name === "context_search") body = { results: { memory: [] } };
    else throw new Error("Unexpected mock tool " + params.name);
    return new Response(JSON.stringify({ result: { content: [{ type: "text", text: JSON.stringify(body) }] } }), { status: 200 });
  };
  try {
    const cfg = await (await w.fetch(new Request("http://x/api/config"), env)).json();
    const run = async (step = "step1") => {
      seq++;
      const res = await w.fetch(new Request("http://x/api/run", {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": "192.0.2." + (seq % 250 + 1) },
        body: JSON.stringify({ session_id: "mock-error-" + String(seq).padStart(4, "0"), agent_id: cfg.presets[step].agent_id, ticket_text: cfg.presets[step].ticket_text, step }),
      }), env);
      return { status: res.status, data: await res.json() };
    };
    await fn({ run, calls, env });
  } finally {
    globalThis.fetch = original;
  }
}

const exhaustionCases = [
  ["bare documented code", tool({ error: "free_tier_limit_reached" })],
  ["documented code with metric", tool({ ...exhausted, resets_at: "2027-01-01T00:00:00Z" })],
  ["separate human-readable detail", tool({ ...exhausted, detail: "Upgrade to continue." })],
  ["error without isError flag", { result: { content: [{ text: JSON.stringify(exhausted) }] } }],
  ["plain text tool error", tool("free_tier_limit_reached")],
  ["second content item", { result: { isError: true, content: [{ text: "Request failed" }, { text: JSON.stringify(exhausted) }] } }],
  ["structured content", { result: { isError: true, structuredContent: exhausted } }],
  ["structured content without isError", { result: { structuredContent: exhausted } }],
  ["nested tool error", tool({ error: { code: "free_tier_limit_reached", metric_name: "context_searches" } })],
  ["documented replay error", tool({ code: "FREE_TIER_LIMIT", detail: "The replay would go over your search limit." })],
  ["quota_exceeded", tool({ error: "quota_exceeded", metric_name: "context_searches" })],
  ["previous quota wording", tool({ error: "context search quota exceeded" })],
  ["search limit reached wording", tool({ error: "Search limit reached" })],
  ["JSON-RPC error", { jsonrpc: "2.0", error: { code: -32000, message: "Blocked", data: exhausted } }],
  ["HTTP 402", { http: 402, httpBody: exhausted }],
  ["HTTP 403", { http: 403, httpBody: exhausted }],
  ["HTTP error after padding", { http: 403, httpBody: { padding: "x".repeat(400), ...exhausted } }],
  ["SSE tool error", { sse: tool(exhausted) }],
];

for (const [name, response] of exhaustionCases) {
  test("Meko search exhaustion -> recorded run: " + name, async () => {
    await scenario(async ({ run, calls }) => {
      for (const step of ["step1", "step2", "step3", "step4a", "step4c"]) {
        const { status, data } = await run(step);
        assert.equal(status, 200, JSON.stringify(data));
        assert.equal(data.recorded_run, true);
        assert.equal(data.quota_cause, "meko_search_quota");
        assert.equal(data.recorded_step, step);
        assert.match(data.quota_note, /^The Meko search allowance is exhausted\./);
        assert.deepEqual(data.output, RECORDED_STEPS[step].response.output);
        assert.notEqual(data.meko_busy, true);
      }
      assert.equal(calls.includes("MODEL"), false);
    }, { response });
  });
}

const busyCases = [
  ["too many requests", tool({ error: "too many requests for this token; retry after 60s" })],
  ["RATE_LIMITED", tool({ code: "RATE_LIMITED", detail: "Wait, then try again.", error: "RATE_LIMITED" })],
  ["PAT_RATE_LIMITED", { http: 400, httpBody: { error: { code: "PAT_RATE_LIMITED" } } }],
  ["HTTP 429", { http: 429, httpBody: "" }],
  ["HTTP 429 with quota wording", { http: 429, httpBody: { error: "quota exceeded for this minute" } }],
  ["separate detail", tool({ error: "RATE_LIMITED", detail: "Please wait." })],
  ["JSON-RPC rate limit", { jsonrpc: "2.0", error: { code: -32000, message: "Too many requests" } }],
  ["structured rate limit", { result: { isError: true, structuredContent: { error: "RATE_LIMITED" } } }],
];

for (const [name, response] of busyCases) {
  test("Meko rate limit -> busy without decision: " + name, async () => {
    await scenario(async ({ run, calls }) => {
      const { status, data } = await run("step2");
      assert.equal(status, 200, JSON.stringify(data));
      assert.equal(data.meko_busy, true);
      assert.equal(data.recorded_run, false);
      assert.equal(data.output, null);
      assert.equal(data.matched_memory, null);
      assert.equal(data.message, "Meko is busy. Try again in 60 seconds.");
      assert.equal(calls.includes("MODEL"), false);
    }, { response });
  });
}

for (const [name, fault] of [
  ["unrelated tool error", { response: tool({ error: "internal_error" }) }],
  ["HTTP 403 unrelated", { response: { http: 403, httpBody: { error: "FORBIDDEN" } } }],
  ["unrelated JSON-RPC error", { response: { error: { code: -32600, message: "Invalid request" } } }],
  ["memory adds exhausted before search", { tool: "conversation_create", response: tool({ error: "free_tier_limit_reached", metric_name: "memory_adds" }) }],
]) {
  test("non-search-exhaustion error does not show recorded run: " + name, async () => {
    await scenario(async ({ run }) => {
      const { status, data } = await run("step2");
      assert.equal(status, 502, JSON.stringify(data));
      assert.equal(data.recorded_run, false);
      assert.equal(data.output ?? null, null);
    }, fault);
  });
}

test("successful search containing limit text is not treated as an error", async () => {
  await scenario(async ({ run, env }) => {
    env.AI.run = async () => { throw new Error("3036: quota exceeded"); };
    const { status, data } = await run("step1");
    assert.equal(status, 200);
    assert.equal(data.quota_cause, "model_quota");
  }, { response: { result: { content: [{ text: JSON.stringify({ results: { memory: [] }, note: "free_tier_limit_reached" }) }] } } });
});
