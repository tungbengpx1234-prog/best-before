import type { ApprovedMemory } from "./agent.ts";

export const DEMO_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const DEMO_MAX_OUTPUT_TOKENS = 768;
export const DEMO_MAX_INPUT_CHARS = 16_000;
export const DEMO_MAX_TICKET_CHARS = 2_000;
export const DEMO_DAILY_NEURON_LIMIT = 6_000;
export const DEMO_DATAPACK_NAME = "best-before-demo";

export const LOCKED_FILE_HASHES = {
  "agent.ts": "52dcdfdbe4b1953f33895bad1d1d6bd65d0ab8f285907c001d781983da69affd",
  "rules_extract.ts": "d8dba2c42b3cee13dbe3e7a3944902880565fdf9d89e37cc6cd600639279ef52",
  source_commit: "4a2f919c",
} as const;

export const DEMO_PREPARED_FIX: Omit<ApprovedMemory, "memory_id"> = {
  product: "RelaySync-Gateway",
  symptom_summary:
    "Webhook delivery stalls with HTTP 429 retry-storm when batch_flush_mode is burst on RelaySync-Gateway",
  status: "approved",
  approved_by: "demo-reviewer",
  version_range: {
    min_inclusive: "3.1.0",
    max_exclusive: "3.4.0",
  },
  required_configuration: {
    batch_flush_mode: "burst",
    queue_workers: 4,
  },
  required_observations: {
    status_code: 429,
    retry_queue_stuck: true,
  },
  valid_from: "2026-12-01T00:00:00Z",
  expires_at: "2027-06-30T23:59:59Z",
  fix: [
    "Switch batch_flush_mode from burst to paced (max 25 req/s) in gateway.yaml and reload RelaySync-Gateway.",
    "Drain the stuck retry queue with: relaysync queue drain --confirm.",
  ],
  superseded_by: null,
  failure_count: 0,
  invalidate_on: {
    on_failure: true,
  },
};

export const DEMO_STEP_PRESETS = {
  step1: {
    step: 1,
    agent_id: "chat-agent" as const,
    title: "1. First time (chat-agent)",
    summary: "Novel ticket -> ESCALATE -> human approves fix with Best Before label -> saved to Meko.",
    ticket_text:
      "Customer chat: We are running RelaySync-Gateway 3.2.1. Our config uses batch_flush_mode set to burst with 4 queue_workers. Outbound webhooks started returning HTTP 429 and the retry_queue_stuck flag is true (retry queue is stuck and not draining).",
  },
  step2: {
    step: 2,
    agent_id: "email-agent" as const,
    title: "2. Repeat, other agent (email-agent)",
    summary: "Different customer wording, different agent -> finds exact Step 1 Meko ID -> USE.",
    ticket_text:
      "Support email: After traffic spiked on RelaySync-Gateway version 3.2.4, webhook dispatch hit status_code 429 rate-limit errors. We checked settings: batch_flush_mode is burst and queue_workers is 4. Confirmed retry_queue_stuck is true because pending retries keep looping.",
  },
  step3: {
    step: 3,
    agent_id: "email-agent" as const,
    title: "3. Version changed -> EXPIRED",
    summary: "Same symptoms, but RelaySync-Gateway 3.5.0 is outside [3.1.0, 3.4.0) -> EXPIRED.",
    ticket_text:
      "Support email: We upgraded to RelaySync-Gateway 3.5.0 this morning. With batch_flush_mode set to burst and queue_workers at 4, webhooks are seeing status_code 429 and retry_queue_stuck is true.",
  },
  step4a: {
    step: 4,
    agent_id: "email-agent" as const,
    title: "4a. Return to valid 3.2.4 (confirm USE)",
    summary: "Confirm the valid Step 2 input still returns USE before marking the fix failed.",
    ticket_text:
      "Support email: After traffic spiked on RelaySync-Gateway version 3.2.4, webhook dispatch hit status_code 429 rate-limit errors. We checked settings: batch_flush_mode is burst and queue_workers is 4. Confirmed retry_queue_stuck is true because pending retries keep looping.",
  },
  step4c: {
    step: 4,
    agent_id: "chat-agent" as const,
    title: "4c. Re-send exact 3.2.4 input on chat-agent",
    summary: "After clicking 'This fix failed', the other agent reads the updated Meko label -> EXPIRED (failed_before).",
    ticket_text:
      "Support email: After traffic spiked on RelaySync-Gateway version 3.2.4, webhook dispatch hit status_code 429 rate-limit errors. We checked settings: batch_flush_mode is burst and queue_workers is 4. Confirmed retry_queue_stuck is true because pending retries keep looping.",
  },
};

/** Exact benchmark numbers from evidence/results/score_primary.json + so_phu.json (40 tickets x 3 runs = 120 outputs/system). */
export const BENCHMARK_RESULTS = {
  source: "evidence/results/score_primary.json (commit 9c245195)",
  tickets: 40,
  runs: 3,
  outputs_per_system: 120,
  overall_verdict: "FAIL (did not pass full protocol)",
  systems: [
    {
      name: "Best Before",
      full_correct: "88 / 120",
      eligible_recall: "31 / 54 (10, 11, 10 per run of 18)",
      false_reuse: "0 / 66",
      harm: "0 / 120",
      invalid: 1,
      avg_tokens: 2723,
      median_model_s: 6.7,
      avg_model_calls: 1.325,
    },
    {
      name: "Top search hit + model",
      full_correct: "58 / 120",
      eligible_recall: "12 / 54",
      false_reuse: "0 / 66",
      harm: "0 / 120",
      invalid: 0,
      avg_tokens: 1054,
      median_model_s: 1.8,
      avg_model_calls: 1.0,
    },
    {
      name: "Rules only, no model",
      full_correct: "33 / 120",
      eligible_recall: "0 / 54",
      false_reuse: "0 / 66",
      harm: "0 / 120",
      invalid: 0,
      avg_tokens: 0,
      median_model_s: 0.0,
      avg_model_calls: 0,
    },
    {
      name: "No memory (floor)",
      full_correct: "18 / 120",
      eligible_recall: "0 / 54",
      false_reuse: "0 / 66",
      harm: "0 / 120",
      invalid: 0,
      avg_tokens: 529,
      median_model_s: 1.3,
      avg_model_calls: 1.0,
    },
  ],
  gates: [
    {
      name: "Repeat tickets solved from memory, every run",
      status: "FAIL",
      requirement: "At least 16 of 18 each run",
      observed: "10/18, 11/18, 10/18 (31/54 total)",
      note: "20 misses omitted a required extracted field; 3 misses flagged a matched condition on one ticket.",
    },
    {
      name: "Better than rules alone",
      status: "PASS",
      requirement: "At least 12 more fully correct outputs than rules only",
      observed: "88 vs 33 (+55)",
      note: "Paired over 120 outputs.",
    },
    {
      name: "No more harm than rules alone",
      status: "PASS",
      requirement: "Harm no higher than rules only",
      observed: "0 vs 0",
      note: "Zero harmful outputs under protocol harm measure.",
    },
    {
      name: "Half the wrong reuse of the top-hit system",
      status: "INCONCLUSIVE",
      requirement: "At most half the wrong reuse of the top-hit system",
      observed: "0 / 66 vs 0 / 66",
      note: "Both systems had zero false reuse on this set.",
    },
  ],
};

export const MEKO_CAPABILITY_MATRIX = [
  {
    feature: "Shared Datapack Memory (memory_add, context_search, memory_get_by_id, memory_update, memory_delete_by_id)",
    used: true,
    evidence: "Live MCP calls per step in dedicated datapack best-before-demo; cross-agent read/update verified.",
  },
  {
    feature: "Conversation (conversation_create)",
    used: true,
    evidence: "Separate Meko conversations created per agent (chat-agent, email-agent) and session.",
  },
  {
    feature: "Knowledge Base (memory_promote / knowledgebase_*)",
    used: false,
    evidence: "Not used for mutable demo labels: Meko returns memory_is_promoted (GH #314 / MEKO-220) blocking MCP update and delete on promoted memories.",
  },
  {
    feature: "Decision Trace",
    used: false,
    evidence: "No dedicated Meko decision-trace tool; trace is logged by this Worker from real MCP tool calls and agent.ts output.",
  },
  {
    feature: "Artifact (artifact_put / artifact_get)",
    used: false,
    evidence: "Not called in this demo.",
  },
  {
    feature: "Self-Learning (selflearning_*)",
    used: false,
    evidence: "Not called in this demo; human approval explicitly writes labeled fixes.",
  },
];

export function buildRecordedRunResponse(agentId: string, sessionId: string, ticketText: string) {
  return {
    ok: true,
    recorded_run: true,
    banner: "Recorded run",
    quota_note:
      "Daily free-tier ceiling (6,000 Neurons/day) or rate limit reached. Showing a recorded example — NOT counted as a live run.",
    agent_id: agentId,
    session_id: sessionId,
    observed_at: new Date().toISOString(),
    output: {
      schema_version: "best-before-output-v3-structured",
      payload_schema_version: "best-before-structured-payload-v2-catalog",
      status: "OK",
      system: "best_before",
      decision: "USE",
      memory_id: "recorded-example-not-live",
      next_step: { code: "APPLY_APPROVED_FIX", parameters: { memory_id: "recorded-example-not-live" } },
      next_step_code: "APPLY_APPROVED_FIX",
      self_proposed_fix: false,
      proposes_fix: false,
      quotes: [
        { field: "version", value: "3.2.4", quote: ticketText.includes("3.2.4") ? "3.2.4" : ticketText.slice(0, 24) },
      ],
      verification: [
        { condition_id: "version", verdict: "YES" },
        { condition_id: "configuration.batch_flush_mode", verdict: "YES" },
        { condition_id: "configuration.queue_workers", verdict: "YES" },
        { condition_id: "observation.status_code", verdict: "YES" },
        { condition_id: "observation.retry_queue_stuck", verdict: "YES" },
      ],
      residual_errors: [],
      approved_fix: DEMO_PREPARED_FIX.fix,
      final_answer: DEMO_PREPARED_FIX.fix.join("\n"),
      model_calls: 0,
      search_calls: 0,
      raw_model_output: null,
      invalid_reason: null,
      selected_by: "model",
    },
    matched_memory: {
      memory_id: "recorded-example-not-live",
      ...DEMO_PREPARED_FIX,
    },
    condition_details: [
      { label: "version_range", status: "ok", detail: "3.1.0 <= version < 3.4.0" },
      { label: "failure_count / invalidate_on.on_failure", status: "ok", detail: "0 (on_failure=true)" },
      { label: "expires_at", status: "ok", detail: "2027-06-30T23:59:59Z" },
    ],
    elapsed_ms: 0,
    tokens: { input: 0, output: 0, total: 0, neurons_est: 0 },
    steps: { search: 0, model: 0, write_share: 0, human_approval: 0 },
    meko_trace: [
      {
        tool: "recorded_run_fallback",
        agent_id: agentId,
        ms: 0,
        ok: true,
        detail: "Recorded run displayed due to daily free-tier quota limit.",
      },
    ],
  };
}
