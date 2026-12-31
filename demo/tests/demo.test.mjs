import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

test("agent.ts and rules_extract.ts match 4a2f919c byte-for-byte", () => {
  assert.equal(
    sha256File(path.join(root, "src/agent.ts")),
    "52dcdfdbe4b1953f33895bad1d1d6bd65d0ab8f285907c001d781983da69affd",
  );
  assert.equal(
    sha256File(path.join(root, "src/rules_extract.ts")),
    "d8dba2c42b3cee13dbe3e7a3944902880565fdf9d89e37cc6cd600639279ef52",
  );
});

test("worker handles quota -> Recorded run, Meko down -> 503, ticket > 2000 -> 400", async () => {
  const mod = await import(path.join(root, "dist/worker.js"));
  const fakeEnv = {
    AI: { run: async () => ({ choices: [{ message: { content: "{}" } }] }) },
    MEKO_API_KEY: "dummy-test-key",
    DEMO_MEKO_DATAPACK_ID: "test-demo-datapack",
  };

  // Health
  const hRes = await mod.default.fetch(new Request("https://example.test/api/health"), fakeEnv);
  assert.equal(hRes.status, 200);
  const hJson = await hRes.json();
  assert.equal(hJson.ok, true);
  assert.equal(hJson.model, "@cf/google/gemma-4-26b-a4b-it");

  // Ticket > 2000 chars -> 400
  const longRes = await mod.default.fetch(
    new Request("https://example.test/api/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: "sess_test_1234", agent_id: "chat-agent", ticket_text: "a".repeat(2001) }),
    }),
    fakeEnv,
  );
  assert.equal(longRes.status, 400);

  // Force quota -> Recorded run
  const qRes = await mod.default.fetch(
    new Request("https://example.test/api/run", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Demo-Force-Quota": "1" },
      body: JSON.stringify({ session_id: "sess_test_1234", agent_id: "chat-agent", ticket_text: "RelaySync-Gateway 3.2.4 HTTP 429" }),
    }),
    fakeEnv,
  );
  assert.equal(qRes.status, 200);
  const qJson = await qRes.json();
  assert.equal(qJson.recorded_run, true);
  assert.equal(qJson.banner, "Recorded run");
  assert.equal(qJson.output, null);

  // Force Meko down -> 503 error (no silent local fallback)
  const mRes = await mod.default.fetch(
    new Request("https://example.test/api/run", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Demo-Force-Meko-Down": "1" },
      body: JSON.stringify({ session_id: "sess_test_1234", agent_id: "chat-agent", ticket_text: "RelaySync-Gateway 3.2.4 HTTP 429" }),
    }),
    fakeEnv,
  );
  assert.equal(mRes.status, 503);
  const mJson = await mRes.json();
  assert.equal(mJson.ok, false);
  assert.equal(mJson.error, "meko_forced_down");
});
