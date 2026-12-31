import {
  runSystem,
  requiredConditionManifest,
  type ApprovedMemory,
  type ModelCallOptions,
  type StructuredOutput,
  type TicketInput,
} from "./agent.ts";
import {
  BENCHMARK_RESULTS,
  DEMO_DAILY_NEURON_LIMIT,
  DEMO_MAX_INPUT_CHARS,
  DEMO_MAX_OUTPUT_TOKENS,
  DEMO_MAX_TICKET_CHARS,
  DEMO_MODEL,
  DEMO_PREPARED_FIX,
  DEMO_STEP_PRESETS,
  LOCKED_FILE_HASHES,
  MEKO_CAPABILITY_MATRIX,
} from "./demo_data.ts";
import { RECORDED_STEPS } from "./recorded_runs.ts";
import { MekoDemoClient, MekoError, MEKO_MCP_URL } from "./meko.ts";
import { renderDemoHtml } from "./ui.ts";

export interface DemoEnv {
  AI: {
    run: (model: string, input: Record<string, unknown>, options?: Record<string, unknown>) => Promise<unknown>;
  };
  MEKO_API_KEY?: string;
  MEKO_MCP_URL?: string;
  DEMO_MEKO_DATAPACK_ID?: string;
  WORKER_NAME?: string;
  IP_HASH_SALT?: string;
  CAPS?: {
    prepare: (sql: string) => {
      bind: (...args: unknown[]) => {
        run: () => Promise<{ meta?: { changes?: number } }>;
        first: <T>() => Promise<T | null>;
      };
    };
  };
}

const VALID_AGENTS = new Set(["chat-agent", "email-agent"]);
const SESSION_RE = /^[a-zA-Z0-9_-]{8,64}$/;

// Free-tier daily neuron counter & per-IP sliding window (isolate-local, reset on UTC day rollover)
let quotaDay = new Date().toISOString().slice(0, 10);
let dailyNeuronsUsed = 0;
const ipHits = new Map<string, number[]>();
const IP_WINDOW_MS = 10 * 60 * 1000;
const IP_MAX_RUNS_PER_WINDOW = 30;
const ipActionHits = new Map<string, number[]>();
const IP_ACTION_MAX_PER_WINDOW = 20;

function checkAndRecordIpAction(ip: string): boolean {
  const now = Date.now();
  const prev = (ipActionHits.get(ip) ?? []).filter((ts) => now - ts < IP_WINDOW_MS);
  if (prev.length >= IP_ACTION_MAX_PER_WINDOW) {
    ipActionHits.set(ip, prev);
    return false;
  }
  prev.push(now);
  ipActionHits.set(ip, prev);
  return true;
}

function clientIp(request: Request): string {
  return request.headers.get("cf-connecting-ip") || "local";
}

function isModelQuotaErrorMessage(msg: string): boolean {
  return /quota|neuron|allocation|capacity exceeded|limit exceeded|3036|3040/i.test(msg);
}

const SITE_SEARCH_CAP_PER_DAY = 40;
const IP_SEARCH_CAP_PER_HOUR = 15;

class SearchCapError extends Error {
  readonly causeCode: "site_total_cap" | "site_daily_cap" | "ip_hourly_cap" | "cap_store_unavailable";
  constructor(causeCode: "site_total_cap" | "site_daily_cap" | "ip_hourly_cap" | "cap_store_unavailable") {
    super(causeCode);
    this.causeCode = causeCode;
  }
}

const PRE_JUDGING_SEARCH_CAP = 100;
const PRE_JUDGING_END_MS = Date.parse("2027-01-18T00:30:00+07:00");
const PRE_JUDGING_END = "2027-01-18T00:30:00+07:00";

async function visitorHash(secret: string, ip: string, day: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, enc.encode("best-before-visitor-v1\n" + day + "\n" + ip));
  return "h1_" + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function purgeVisitorRecords(env: DemoEnv, now = Date.now()): Promise<void> {
  if (!env.CAPS) return;
  await env.CAPS.prepare("DELETE FROM ip_search WHERE ts < ? OR length(ip) != 67 OR substr(ip, 1, 3) != 'h1_'")
    .bind(now - 2 * 60 * 60 * 1000).run();
}

async function reserveContextSearch(env: DemoEnv, ip: string): Promise<void> {
  const db = env.CAPS;
  if (!db || !env.IP_HASH_SALT) throw new SearchCapError("cap_store_unavailable");
  try {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const previousDay = new Date(now - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const hashed = await visitorHash(env.IP_HASH_SALT, ip, day);
    const previousHash = await visitorHash(env.IP_HASH_SALT, ip, previousDay);
    await purgeVisitorRecords(env, now);

    // Fail closed if the atomic counter migration has not been installed.
    const triggers = await db.prepare(
      "SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'trigger' AND name IN ('ip_search_require_hash', 'ip_search_reserve', 'ip_search_count')"
    ).bind().first<{ c: number }>();
    if (Number(triggers?.c) !== 3) throw new SearchCapError("cap_store_unavailable");

    // Preserve the rolling hourly limit across the daily salt rotation.
    await db.prepare("UPDATE ip_search SET ip = ? WHERE ip = ? AND ts > ?")
      .bind(hashed, previousHash, now - 60 * 60 * 1000).run();

    const inserted = await db.prepare("INSERT INTO ip_search (ip, ts) VALUES (?, ?)")
      .bind(hashed, now).run();
    if (!inserted.meta || inserted.meta.changes < 1) throw new SearchCapError("cap_store_unavailable");
  } catch (err) {
    if (err instanceof SearchCapError) throw err;
    const messages: string[] = [];
    let current: unknown = err;
    for (let i = 0; i < 5 && current; i++) {
      messages.push(current instanceof Error ? current.message : String(current));
      current = current instanceof Error ? (current as Error & { cause?: unknown }).cause : null;
    }
    const msg = messages.join(" ");
    for (const cause of ["site_total_cap", "site_daily_cap", "ip_hourly_cap"] as const) {
      if (msg.includes(cause)) throw new SearchCapError(cause);
    }
    throw new SearchCapError("cap_store_unavailable");
  }
}

async function searchCapsResponse(env: DemoEnv): Promise<Response> {
  if (!env.CAPS) return json({ ok: false, error: "cap_store_unavailable" }, 503);
  try {
    const now = Date.now();
    await purgeVisitorRecords(env, now);
    const day = new Date(now).toISOString().slice(0, 10);
    const total = await env.CAPS.prepare("SELECT n, started_at FROM search_total WHERE id = ?")
      .bind("pre_judging").first<{ n: number; started_at: string }>();
    const daily = await env.CAPS.prepare("SELECT n FROM site_day WHERE day = ?")
      .bind(day).first<{ n: number }>();
    if (!total) return json({ ok: false, error: "cap_store_unavailable" }, 503);
    const used = Number(total.n);
    const today = Number(daily?.n ?? 0);
    const res = json({
      ok: true,
      pre_judging: {
        used,
        limit: PRE_JUDGING_SEARCH_CAP,
        remaining: Math.max(0, PRE_JUDGING_SEARCH_CAP - used),
        active: now < PRE_JUDGING_END_MS,
        started_at: total.started_at,
        ends_at: PRE_JUDGING_END,
      },
      today: { day_utc: day, used: today, limit: SITE_SEARCH_CAP_PER_DAY, remaining: Math.max(0, SITE_SEARCH_CAP_PER_DAY - today) },
      per_visitor: { limit: IP_SEARCH_CAP_PER_HOUR, window_minutes: 60 },
    });
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch {
    return json({ ok: false, error: "cap_store_unavailable" }, 503);
  }
}

function exhaustionLead(cause: string): string {
  switch (cause) {
    case "model_quota":
    case "daily_neuron_estimate":
    case "provider_quota_error":
      return "The model free-tier quota is exhausted.";
    case "meko_search_quota":
      return "The Meko search allowance is exhausted.";
    case "site_total_cap":
      return "The demo limit of 100 Meko searches before judging starts on 18 January 2027 is reached.";
    case "site_daily_cap":
      return "The demo limit of 40 Meko searches per day is reached.";
    case "ip_hourly_cap":
      return "The demo limit of 15 Meko searches per hour for this visitor is reached.";
    case "ip_rate_limit":
      return "This visitor sent too many demo runs in a short time.";
    case "forced":
      return "Quota exhaustion was forced for this check.";
    default:
      return "A free-tier limit is exhausted.";
  }
}

function mekoBusyResponse(agentId: string, sessionId: string) {
  return {
    ok: true,
    meko_busy: true,
    recorded_run: false,
    output: null,
    matched_memory: null,
    condition_details: [],
    agent_id: agentId,
    session_id: sessionId,
    message: "Meko is busy. Try again in 60 seconds.",
    meko_trace: [],
  };
}

const STEP_KEYS = ["step1", "step2", "step3", "step4a", "step4c"] as const;

function normalizeTicket(t: string): string {
  return t.replace(/\s+/g, " ").trim();
}

/** Recorded-run response: a real recorded step when the ticket is exactly that step's ticket, else quota-only. */
function recordedResponse(agentId: string, sessionId: string, ticketText: string, stepHint: unknown, cause: string) {
  const base = {
    ok: true,
    recorded_run: true,
    banner: "Recorded run",
    quota_cause: cause,
    agent_id: agentId,
    session_id: sessionId,
  };
  const hint = typeof stepHint === "string" && (STEP_KEYS as readonly string[]).includes(stepHint) ? stepHint : null;
  const rec = hint ? RECORDED_STEPS[hint] : undefined;
  if (rec && normalizeTicket(rec.ticket_text) === normalizeTicket(ticketText) && rec.agent_id === agentId) {
    const r = rec.response as Record<string, unknown>;
    return {
      ...base,
      recorded_step: rec.step,
      recorded_at_utc: rec.recorded_at_utc,
      recorded_source: rec.source,
      quota_note: exhaustionLead(cause) + " Showing the recorded live run of this step from " + rec.recorded_at_utc + ". Not a live run.",
      output: r.output,
      matched_memory: r.matched_memory ?? null,
      condition_details: r.condition_details ?? [],
      elapsed_ms: r.elapsed_ms ?? null,
      tokens: r.tokens ?? null,
      steps: r.steps ?? null,
      meko_trace: [],
    };
  }
  return {
    ...base,
    recorded_step: null,
    quota_exhausted: true,
    quota_note: hint
      ? exhaustionLead(cause) + " No recorded run is available for this step yet, so no decision is shown."
      : exhaustionLead(cause) + " Custom tickets are not run and no decision is shown.",
    output: null,
    matched_memory: null,
    condition_details: [],
    meko_trace: [],
  };
}

function resetQuotaIfNewDay(): void {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== quotaDay) {
    quotaDay = today;
    dailyNeuronsUsed = 0;
  }
}

function checkAndRecordIp(ip: string): boolean {
  const now = Date.now();
  const prev = (ipHits.get(ip) ?? []).filter((ts) => now - ts < IP_WINDOW_MS);
  if (prev.length >= IP_MAX_RUNS_PER_WINDOW) {
    ipHits.set(ip, prev);
    return false;
  }
  prev.push(now);
  ipHits.set(ip, prev);
  return true;
}

async function actionVisitor(request: Request, env: DemoEnv): Promise<string> {
  // Never retain a raw IP. Cleanup remains available if the salt is missing.
  if (!env.IP_HASH_SALT) return "";
  return visitorHash(env.IP_HASH_SALT, clientIp(request), new Date().toISOString().slice(0, 10));
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function validateSessionId(raw: unknown): string | null {
  if (typeof raw !== "string" || !SESSION_RE.test(raw)) return null;
  return raw;
}

function validateAgentId(raw: unknown): "chat-agent" | "email-agent" | null {
  if (typeof raw !== "string" || !VALID_AGENTS.has(raw)) return null;
  return raw as "chat-agent" | "email-agent";
}

function extractAiTextAndTokens(raw: unknown): { text: string; inputTokens: number; outputTokens: number } {
  const unwrap = (obj: unknown): Record<string, unknown> | null => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    const rec = obj as Record<string, unknown>;
    if (rec.result && typeof rec.result === "object" && !Array.isArray(rec.result)) {
      return rec.result as Record<string, unknown>;
    }
    return rec;
  };
  const data = unwrap(raw);
  if (!data) return { text: String(raw ?? ""), inputTokens: 0, outputTokens: 0 };

  let text = "";
  const choices = data.choices as Array<{ message?: { content?: unknown }; text?: unknown }> | undefined;
  if (Array.isArray(choices) && choices.length > 0) {
    const content = choices[0]?.message?.content ?? choices[0]?.text;
    text = typeof content === "string" ? content : JSON.stringify(content ?? "");
  } else if (typeof data.response === "string") {
    text = data.response;
  } else if (data.response && typeof data.response === "object") {
    text = JSON.stringify(data.response);
  } else {
    text = JSON.stringify(data);
  }

  const usage = (data.usage ?? {}) as Record<string, unknown>;
  const inputTokens = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0) || 0;
  const outputTokens = Number(usage.completion_tokens ?? usage.output_tokens ?? 0) || 0;
  return { text, inputTokens, outputTokens };
}

function estimateNeurons(inputTokens: number, outputTokens: number): number {
  // Conservative free-tier estimate for gemma-4-26b-a4b-it on Workers AI
  return Math.max(1, Math.ceil((inputTokens * 0.009) + (outputTokens * 0.03)));
}

type CondStatus = "ok" | "fail" | "missing" | "not_checked";

/**
 * Mirrors the order of hardCheck in the locked agent.ts WITHOUT changing it:
 * superseded -> failed_before -> status expired -> status approved -> time window -> version -> configuration/observations.
 * Rows after the point where hardCheck stops are "Not checked". Configuration/observation rows are only
 * OK/FAIL when the verifier ran and answered YES/CONTRADICTS; UNKNOWN or no verifier run = "Not checked".
 */
function buildConditionDetails(output: StructuredOutput, memory: ApprovedMemory | null, ticketText: string) {
  if (!memory) return [];
  const manifest = requiredConditionManifest(memory);
  const verdictMap = new Map((output.verification ?? []).map((v) => [v.condition_id, v.verdict]));
  const reason =
    output.next_step.code === "HUMAN_REVIEW_OLD_FIX" ? output.next_step.parameters.reason : null;
  const missing =
    output.next_step.code === "ASK_CUSTOMER" ? new Set(output.next_step.parameters.conditions) : new Set<string>();
  const quoted = new Map(output.quotes.map((q) => [q.field, q]));

  const superseded = memory.status === "superseded" || (typeof memory.superseded_by === "string" && memory.superseded_by.length > 0);
  const failedBefore = memory.status === "failed" || (memory.invalidate_on?.on_failure === true && (memory.failure_count ?? 0) > 0);
  const statusExpired = memory.status === "expired";
  const notApproved = memory.status !== "approved";

  type Stop = "superseded" | "failed_before" | "status" | "time" | "version" | null;
  let stop: Stop = null;
  if (superseded) stop = "superseded";
  else if (failedBefore) stop = "failed_before";
  else if (statusExpired || notApproved) stop = "status";
  else if (reason === "time") stop = "time";
  else if (reason === "version") stop = "version";

  const order = ["superseded", "failed_before", "status", "time", "version", "conditions"];
  const reached = (stage: string) => stop === null || order.indexOf(stage) <= order.indexOf(stop);

  const rows: Array<{ label: string; status: CondStatus; detail: string }> = [];
  rows.push({
    label: "superseded_by",
    status: superseded ? "fail" : "ok",
    detail: memory.superseded_by ? "Superseded by " + memory.superseded_by : "null (status " + memory.status + ")",
  });
  rows.push({
    label: "failure_count / invalidate_on.on_failure",
    status: !reached("failed_before") ? "not_checked" : failedBefore ? "fail" : "ok",
    detail: "failure_count=" + memory.failure_count + ", invalidate_on.on_failure=" + String(Boolean(memory.invalidate_on?.on_failure)),
  });
  rows.push({
    label: "expires_at",
    status: !reached("time") ? "not_checked" : stop === "time" || stop === "status" ? "fail" : "ok",
    detail: "valid_from " + memory.valid_from + " -> expires_at " + memory.expires_at,
  });
  let versionStatus: CondStatus;
  if (!reached("version")) versionStatus = "not_checked";
  else if (stop === "version") versionStatus = "fail";
  else if (missing.has("version")) versionStatus = "missing";
  else if (!quoted.has("version")) versionStatus = "not_checked";
  else versionStatus = "ok";
  rows.push({
    label: "version_range",
    status: versionStatus,
    detail: memory.version_range.min_inclusive + " <= version < " + memory.version_range.max_exclusive
      + (quoted.has("version") ? " (ticket: " + String(quoted.get("version")?.value) + ")" : ""),
  });

  for (const c of manifest.conditions) {
    if (c.id === "version") continue;
    const v = verdictMap.get(c.id);
    let st: CondStatus;
    if (stop !== null) st = "not_checked";
    else if (v === "YES") st = "ok";
    else if (v === "CONTRADICTS") st = "fail";
    else if (missing.has(c.id)) st = "missing";
    else st = "not_checked";
    rows.push({
      label: c.id,
      status: st,
      detail: v ? c.description + " (verifier: " + v + ")" : c.description,
    });
  }
  void ticketText;
  return rows;
}

function memoryQuotaResponse(sessionId: string, meko: MekoDemoClient): Response {
  const recorded = RECORDED_STEPS["step2"];
  const data = recorded.response as Record<string, any>;
  return json({
    ok: false,
    error: "meko_memory_quota",
    message: "The demo cannot save new fixes right now. See the recorded run instead.",
    recorded_run: false,
    output: null,
    recorded_preview: {
      step: "step2",
      recorded_at_utc: recorded.recorded_at_utc,
      output: data.output,
    },
    session_id: sessionId,
    meko_trace: meko.trace.map((t) => ({ ...t, detail: t.ok ? t.detail : undefined })),
  }, 503);
}

function makeMekoClient(env: DemoEnv, forceDown: boolean): MekoDemoClient {
  if (forceDown) {
    throw new MekoError("meko_forced_down", "Meko Cloud disabled (test hook). No local fallback is used.", 503);
  }
  if (!env.MEKO_API_KEY) {
    throw new MekoError("meko_not_configured", "MEKO_API_KEY is not configured on this Worker.", 503);
  }
  if (!env.DEMO_MEKO_DATAPACK_ID || env.DEMO_MEKO_DATAPACK_ID.startsWith("REPLACE_")) {
    throw new MekoError("meko_not_configured", "DEMO_MEKO_DATAPACK_ID is not configured on this Worker.", 503);
  }
  return new MekoDemoClient({
    apiKey: env.MEKO_API_KEY,
    datapackId: env.DEMO_MEKO_DATAPACK_ID,
    endpoint: env.MEKO_MCP_URL || MEKO_MCP_URL,
  });
}

export async function handleRequest(request: Request, env: DemoEnv): Promise<Response> {
  const url = new URL(request.url);
  resetQuotaIfNewDay();

  if (request.method === "GET" && url.pathname === "/api/search-caps") {
    return searchCapsResponse(env);
  }

  if (request.method === "GET" && url.pathname === "/") {
    try {
      await purgeVisitorRecords(env);
    } catch {
      // A failed cleanup does not prevent viewing the page; searches still require a successful cleanup.
    }
    return new Response(renderDemoHtml(), {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (request.method === "GET" && url.pathname === "/api/health") {
    return json({
      ok: true,
      worker: env.WORKER_NAME || "best-before",
      model: DEMO_MODEL,
      max_output_tokens: DEMO_MAX_OUTPUT_TOKENS,
      max_input_chars: DEMO_MAX_INPUT_CHARS,
      meko_configured: Boolean(env.MEKO_API_KEY),
      ai_bound: Boolean(env.AI),
      locked_hashes: LOCKED_FILE_HASHES,
      quota: {
        day_utc: quotaDay,
        neurons_used_est: dailyNeuronsUsed,
        neurons_limit: DEMO_DAILY_NEURON_LIMIT,
      },
    });
  }

  if (request.method === "GET" && url.pathname === "/api/config") {
    return json({
      ok: true,
      presets: DEMO_STEP_PRESETS,
      prepared_fix: DEMO_PREPARED_FIX,
      benchmark_results: BENCHMARK_RESULTS,
      meko_capabilities: MEKO_CAPABILITY_MATRIX,
      locked_hashes: LOCKED_FILE_HASHES,
      limits: {
        max_ticket_chars: DEMO_MAX_TICKET_CHARS,
        daily_neuron_limit: DEMO_DAILY_NEURON_LIMIT,
        neurons_used_est: dailyNeuronsUsed,
      },
    });
  }

  if (request.method === "POST" && url.pathname === "/api/run") {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return json({ ok: false, error: "invalid_json", message: "Request body must be JSON." }, 400);
    }

    const sessionId = validateSessionId(body.session_id);
    if (!sessionId) {
      return json({ ok: false, error: "invalid_session_id", message: "Valid session_id (8-64 safe chars) is required." }, 400);
    }
    const agentId = validateAgentId(body.agent_id);
    if (!agentId) {
      return json({ ok: false, error: "invalid_agent_id", message: "agent_id must be chat-agent or email-agent." }, 400);
    }
    const ticketText = typeof body.ticket_text === "string" ? body.ticket_text.trim() : "";
    if (!ticketText) {
      return json({ ok: false, error: "empty_ticket", message: "ticket_text is required." }, 400);
    }
    if (ticketText.length > DEMO_MAX_TICKET_CHARS) {
      return json(
        { ok: false, error: "ticket_too_long", message: `ticket_text exceeds ${DEMO_MAX_TICKET_CHARS} characters.` },
        400,
      );
    }

    const forceQuota =
      request.headers.get("x-demo-force-quota") === "1" ||
      url.searchParams.get("force_quota") === "1" ||
      body.force_quota === true;
    const forceMekoDown =
      request.headers.get("x-demo-force-meko-down") === "1" ||
      url.searchParams.get("force_meko_down") === "1" ||
      body.force_meko_down === true;

    const ip = clientIp(request);
    const visitor = await actionVisitor(request, env);
    if (forceQuota || dailyNeuronsUsed >= DEMO_DAILY_NEURON_LIMIT || !checkAndRecordIp(visitor)) {
      const cause = forceQuota ? "forced" : dailyNeuronsUsed >= DEMO_DAILY_NEURON_LIMIT ? "model_quota" : "ip_rate_limit";
      return json(recordedResponse(agentId, sessionId, ticketText, body.step, cause), 200);
    }

    let meko: MekoDemoClient;
    try {
      meko = makeMekoClient(env, forceMekoDown);
    } catch (err) {
      const me = err instanceof MekoError ? err : new MekoError("meko_error", String(err), 503);
      return json({ ok: false, error: me.code, message: me.message, recorded_run: false }, me.status);
    }

    const t0 = Date.now();
    const observedAt = new Date().toISOString();
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let retrievedHits: ApprovedMemory[] = [];

    try {
      const convId = await meko.conversationCreate(agentId, sessionId, `Best Before Demo - ${agentId}`);
      // Old sessions clean themselves: sweep demo records older than 45 minutes on every run.
      const sweep = await meko.cleanupSession(agentId, convId, null, true);
      const ticket: TicketInput = {
        ticket_id: `demo-${Date.now().toString(36)}`,
        text: ticketText,
        locale: "en",
        observed_at: observedAt,
      };

      meko.beforeSearchRetry = () => reserveContextSearch(env, ip);
      const output = await runSystem("best_before", ticket, {
        search: async (query: string) => {
          await reserveContextSearch(env, ip);
          retrievedHits = await meko.contextSearch(agentId, convId, sessionId, query, 5);
          return retrievedHits;
        },
        callModel: async (promptText: string, options?: ModelCallOptions) => {
          const cappedPrompt =
            promptText.length > DEMO_MAX_INPUT_CHARS ? promptText.slice(0, DEMO_MAX_INPUT_CHARS) : promptText;
          const payload: Record<string, unknown> = {
            messages: [{ role: "user", content: cappedPrompt }],
            max_tokens: DEMO_MAX_OUTPUT_TOKENS,
            temperature: 0,
            chat_template_kwargs: { enable_thinking: false },
          };
          if (options?.response_format) {
            payload.response_format = options.response_format;
          }
          const rawAi = await env.AI.run(DEMO_MODEL, payload);
          const { text, inputTokens, outputTokens } = extractAiTextAndTokens(rawAi);
          totalInputTokens += inputTokens;
          totalOutputTokens += outputTokens;
          return text;
        },
      });

      const elapsedMs = Date.now() - t0;
      const neuronsEst = estimateNeurons(totalInputTokens, totalOutputTokens);
      dailyNeuronsUsed += neuronsEst;

      let matchedMemory = output.memory_id
        ? (retrievedHits.find((h) => h.memory_id === output.memory_id) ?? null)
        : null;
      if (!matchedMemory && output.memory_id && output.status !== "INVALID") {
        // Read the label fresh from Meko by ID when it was not among the kept hits.
        try {
          matchedMemory = (await meko.memoryGetById(agentId, convId, sessionId, output.memory_id)).approved;
        } catch {
          matchedMemory = null;
        }
      }

      return json({
        ok: true,
        recorded_run: false,
        agent_id: agentId,
        session_id: sessionId,
        observed_at: observedAt,
        output,
        matched_memory: matchedMemory,
        retrieved_count: retrievedHits.length,
        condition_details: buildConditionDetails(output, matchedMemory, ticketText),
        stale_swept: sweep.deleted.length,
        elapsed_ms: elapsedMs,
        tokens: {
          input: totalInputTokens,
          output: totalOutputTokens,
          total: totalInputTokens + totalOutputTokens,
          neurons_est: neuronsEst,
        },
        steps: {
          search: output.search_calls,
          model: output.model_calls,
          write_share: 0,
          human_approval: 0,
        },
        meko_trace: meko.trace,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (err instanceof SearchCapError) {
        if (err.causeCode === "cap_store_unavailable") {
          return json({ ok: false, error: "cap_store_unavailable", message: "The search limit store is unavailable, so no decision is shown.", recorded_run: false }, 503);
        }
        return json(recordedResponse(agentId, sessionId, ticketText, body.step, err.causeCode), 200);
      }
      if (err instanceof MekoError && err.code === "meko_busy") {
        return json({ ...mekoBusyResponse(agentId, sessionId), meko_trace: meko.trace }, 200);
      }
      if (err instanceof MekoError && err.code === "meko_search_quota") {
        return json(recordedResponse(agentId, sessionId, ticketText, body.step, "meko_search_quota"), 200);
      }
      if (err instanceof MekoError && err.code === "meko_memory_quota") {
        return memoryQuotaResponse(sessionId, meko);
      }
      if (!(err instanceof MekoError) && isModelQuotaErrorMessage(msg)) {
        return json(recordedResponse(agentId, sessionId, ticketText, body.step, "model_quota"), 200);
      }
      if (err instanceof MekoError) {
        return json(
          {
            ok: false,
            error: err.code,
            message: err.message,
            recorded_run: false,
            meko_trace: meko.trace,
          },
          err.status,
        );
      }
      return json(
        {
          ok: false,
          error: "run_failed",
          message: msg.slice(0, 300),
          recorded_run: false,
          meko_trace: meko.trace,
        },
        502,
      );
    }
  }

  if (request.method === "POST" && url.pathname === "/api/approve") {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return json({ ok: false, error: "invalid_json", message: "Request body must be JSON." }, 400);
    }
    const sessionId = validateSessionId(body.session_id);
    if (!sessionId) return json({ ok: false, error: "invalid_session_id", message: "Valid session_id is required." }, 400);
    const agentId = validateAgentId(body.agent_id) ?? "chat-agent";
    if (!checkAndRecordIpAction(await actionVisitor(request, env))) {
      return json({ ok: false, error: "rate_limited", message: "Too many approve requests from this IP. Try again later." }, 429);
    }
    const forceMekoDown =
      request.headers.get("x-demo-force-meko-down") === "1" || body.force_meko_down === true;

    let meko: MekoDemoClient;
    try {
      meko = makeMekoClient(env, forceMekoDown);
    } catch (err) {
      const me = err instanceof MekoError ? err : new MekoError("meko_error", String(err), 503);
      return json({ ok: false, error: me.code, message: me.message }, me.status);
    }

    const t0 = Date.now();
    try {
      const convId = await meko.conversationCreate(agentId, sessionId, `Best Before Approve - ${agentId}`);
      // One record per session: drop this session earlier record and stale records of old sessions.
      const sweep = await meko.cleanupSession(agentId, convId, sessionId, true);
      const { memory_id, approved } = await meko.memoryAdd(agentId, convId, sessionId, DEMO_PREPARED_FIX);
      return json({
        ok: true,
        memory_id,
        memory: approved,
        elapsed_ms: Date.now() - t0,
        steps: { search: 0, model: 0, write_share: 1, human_approval: 1 },
        replaced_ids: sweep.deleted,
        meko_trace: meko.trace,
      });
    } catch (err) {
      if (err instanceof MekoError) {
        if (err.code === "meko_busy") {
          return json({ ok: false, error: "meko_busy", meko_busy: true, message: "Meko is busy. Try again in 60 seconds.", meko_trace: meko.trace }, 503);
        }
        if (err.code === "meko_memory_quota") return memoryQuotaResponse(sessionId, meko);
        return json({ ok: false, error: err.code, message: err.message, meko_trace: meko.trace }, err.status);
      }
      return json({ ok: false, error: "approve_failed", message: String(err).slice(0, 300), meko_trace: meko.trace }, 502);
    }
  }

  if (request.method === "POST" && url.pathname === "/api/fail") {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return json({ ok: false, error: "invalid_json", message: "Request body must be JSON." }, 400);
    }
    const sessionId = validateSessionId(body.session_id);
    if (!sessionId) return json({ ok: false, error: "invalid_session_id", message: "Valid session_id is required." }, 400);
    const memoryId = typeof body.memory_id === "string" && body.memory_id.trim() ? body.memory_id.trim() : "";
    if (!memoryId) return json({ ok: false, error: "missing_memory_id", message: "memory_id is required." }, 400);
    if (!checkAndRecordIpAction(await actionVisitor(request, env))) {
      return json({ ok: false, error: "rate_limited", message: "Too many failure reports from this IP. Try again later." }, 429);
    }
    const agentId = validateAgentId(body.agent_id) ?? "email-agent";
    const forceMekoDown =
      request.headers.get("x-demo-force-meko-down") === "1" || body.force_meko_down === true;

    let meko: MekoDemoClient;
    try {
      meko = makeMekoClient(env, forceMekoDown);
    } catch (err) {
      const me = err instanceof MekoError ? err : new MekoError("meko_error", String(err), 503);
      return json({ ok: false, error: me.code, message: me.message }, me.status);
    }

    const t0 = Date.now();
    try {
      const convId = await meko.conversationCreate(agentId, sessionId, `Best Before Failure Update - ${agentId}`);
      const updated = await meko.markMemoryFailed(agentId, convId, sessionId, memoryId);
      return json({
        ok: true,
        memory_id: memoryId,
        memory: updated,
        elapsed_ms: Date.now() - t0,
        meko_trace: meko.trace,
      });
    } catch (err) {
      if (err instanceof MekoError) {
        if (err.code === "meko_busy") {
          return json({ ok: false, error: "meko_busy", meko_busy: true, message: "Meko is busy. Try again in 60 seconds.", meko_trace: meko.trace }, 503);
        }
        if (err.code === "meko_memory_quota") return memoryQuotaResponse(sessionId, meko);
        return json({ ok: false, error: err.code, message: err.message, meko_trace: meko.trace }, err.status);
      }
      return json({ ok: false, error: "fail_update_error", message: String(err).slice(0, 300), meko_trace: meko.trace }, 502);
    }
  }

  if (request.method === "POST" && url.pathname === "/api/session/cleanup") {
    let body: Record<string, unknown>;
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return json({ ok: false, error: "invalid_json", message: "Request body must be JSON." }, 400);
    }
    const sessionId = validateSessionId(body.session_id);
    if (!sessionId) return json({ ok: false, error: "invalid_session_id", message: "Valid session_id is required." }, 400);
    if (!checkAndRecordIpAction(await actionVisitor(request, env))) {
      return json({ ok: false, error: "rate_limited", message: "Too many cleanup requests from this IP. Try again later." }, 429);
    }

    let meko: MekoDemoClient;
    try {
      meko = makeMekoClient(env, false);
    } catch (err) {
      const me = err instanceof MekoError ? err : new MekoError("meko_error", String(err), 503);
      return json({ ok: false, error: me.code, message: me.message }, me.status);
    }

    try {
      const convId = await meko.conversationCreate("chat-agent", sessionId, "Best Before Session Cleanup");
      const res = await meko.cleanupSession("chat-agent", convId, sessionId, true);
      return json({
        ok: true,
        deleted_ids: res.deleted,
        remaining_session_records: res.remaining_session_records,
        remaining_demo_records: res.remaining_demo_records,
        meko_trace: meko.trace,
      });
    } catch (err) {
      if (err instanceof MekoError) {
        if (err.code === "meko_busy") {
          return json({ ok: false, error: "meko_busy", meko_busy: true, message: "Meko is busy. Try again in 60 seconds.", meko_trace: meko.trace }, 503);
        }
        return json({ ok: false, error: err.code, message: err.message, meko_trace: meko.trace }, err.status);
      }
      return json({ ok: false, error: "cleanup_failed", message: String(err).slice(0, 300), meko_trace: meko.trace }, 502);
    }
  }

  return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

export default {
  fetch: handleRequest,
};
