import type { ApprovedMemory } from "./agent.ts";

export const MEKO_MCP_URL = "https://mcp.mekodata.ai/mcp";
export const DEMO_RECORD_PREFIX = "BEST_BEFORE_DEMO_V1:";
const SESSION_STALE_MS = 45 * 60 * 1000;
export const WIDE_SEARCH_LIMIT = 100;

export interface MekoTraceEntry {
  tool: string;
  agent_id: string;
  ms: number;
  ok: boolean;
  memory_id?: string;
  hits?: number;
  detail?: string;
}

export interface StoredDemoEnvelope {
  schema: "best-before-demo-v1";
  demo_session: string;
  created_at_ms: number;
  author_agent: string;
  memory: Omit<ApprovedMemory, "memory_id">;
}


/** Meko rate limit is not a model-quota exhaustion. Search-allowance exhaustion is separate. */
export function classifyMekoFailure(tool: string, detail: string): "meko_busy" | "meko_search_quota" | null {
  const text = detail || "";
  if (/too many requests|retry[ _-]after|rate.?limit|\b429\b/i.test(text)) return "meko_busy";

  // Meko MCP usage quotas: free_tier_limit_reached names the exhausted meter in metric_name.
  if (/\bfree_tier_limit_reached\b|\bFREE_TIER_LIMIT\b|\bquota_exceeded\b/i.test(text)) {
    const metric = text.match(/\\?["']?metric_name\\?["']?\s*[:=]\s*\\?["']?([a-z_]+)/i)?.[1]?.toLowerCase();
    if (metric && /^(?:memory_adds|memory_searches|memory_search|kb_searches|knowledge_base_searches|knowledgebase_searches|conversation_turns|searchable_conversation_turns|workbench_tokens|datapacks|kb_storage|knowledge_storage)$/.test(metric)) return null;
    if (tool === "context_search") return "meko_search_quota";
    if (metric) return "meko_search_quota";
    if (/\bfree_tier_limit_reached\b|\bFREE_TIER_LIMIT\b/i.test(text)) return null;
  }

  if (tool === "context_search" && /quota|allowance|limit[ _]exceeded|exceeded.*limit|(?:limit|allowance|quota)[ _](?:has been[ _])?reached|reached.*(?:search|free.tier).*limit|searches? (?:are |have been )?exhausted|no searches|out of .*searches/i.test(text)) return "meko_search_quota";
  if (/search(?:es)?[ _]quota|context_search.*(?:quota|limit)|allowance.*search/i.test(text)) return "meko_search_quota";
  return null;
}

type MekoFailure = "meko_busy" | "meko_search_quota" | "meko_memory_quota";

function classifyWriteFailure(tool: string, text: string, kind: "meko_busy" | "meko_search_quota" | null): MekoFailure {
  if (kind === "meko_busy") return kind;
  if ((tool === "memory_add" || tool === "memory_update") &&
      /free_tier_limit_reached|free_tier_limit|quota|allowance|limit[ _]exceeded|exceeded.*limit|limit[ _]reached|reached.*limit/i.test(text)) {
    return "meko_memory_quota";
  }
  return kind;
}

export class MekoError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(code: string, message: string, status = 502) {
    super(message);
    this.name = "MekoError";
    this.code = code;
    this.status = status;
  }
}

function parseSseOrJson(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  if (!trimmed) throw new MekoError("meko_empty_response", "Meko Cloud returned an empty response.");
  if (trimmed.startsWith("{")) {
    return JSON.parse(trimmed) as Record<string, unknown>;
  }
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim();
      if (payload && payload !== "[DONE]") {
        return JSON.parse(payload) as Record<string, unknown>;
      }
    }
  }
  throw new MekoError("meko_bad_sse", "Could not parse Meko Cloud MCP response.");
}

export function serializeDemoEnvelope(env: StoredDemoEnvelope): string {
  return DEMO_RECORD_PREFIX + JSON.stringify(env);
}

export function parseDemoEnvelope(rawText: unknown): StoredDemoEnvelope | null {
  if (typeof rawText !== "string") return null;
  const idx = rawText.indexOf(DEMO_RECORD_PREFIX);
  if (idx < 0) return null;
  try {
    const parsed = JSON.parse(rawText.slice(idx + DEMO_RECORD_PREFIX.length)) as Partial<StoredDemoEnvelope>;
    if (
      parsed.schema !== "best-before-demo-v1" ||
      typeof parsed.demo_session !== "string" ||
      !parsed.memory ||
      typeof parsed.memory !== "object"
    ) {
      return null;
    }
    return parsed as StoredDemoEnvelope;
  } catch {
    return null;
  }
}

export function toApprovedMemory(mekoId: string, env: StoredDemoEnvelope): ApprovedMemory {
  return {
    ...env.memory,
    memory_id: mekoId,
    invalidate_on: {
      ...(env.memory.invalidate_on ?? {}),
      on_failure: env.memory.invalidate_on?.on_failure ?? true,
    },
  };
}

export class MekoDemoClient {
  private readonly apiKey: string;
  private readonly datapackId: string;
  private readonly endpoint: string;
  private readonly fetchFn: typeof fetch;
  private rpcId = 1;
  readonly trace: MekoTraceEntry[] = [];
  beforeSearchRetry?: () => Promise<void>;

  constructor(opts: { apiKey: string; datapackId: string; endpoint?: string; fetchImpl?: typeof fetch }) {
    this.apiKey = opts.apiKey;
    this.datapackId = opts.datapackId;
    this.endpoint = opts.endpoint || MEKO_MCP_URL;
    const base = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
    this.fetchFn = (input: RequestInfo | URL, init?: RequestInit) => base(input, init);
  }

  private async callTool(tool: string, agentId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    // One retry for transient transport failures (network error, HTTP 429/5xx). Tool-level errors are not retried.
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.callToolOnce(tool, agentId, args);
      } catch (err) {
        lastErr = err;
        const transient = err instanceof MekoError && (err.code === "meko_unreachable" || (err.code === "meko_http_error" && /HTTP (429|5[0-9][0-9])/.test(err.message)));
        if (!transient || attempt === 1) throw err;
        await new Promise((r) => setTimeout(r, 400));
        // Every additional search attempt must consume and respect the same caps.
        if (tool === "context_search") {
          if (!this.beforeSearchRetry) throw err;
          await this.beforeSearchRetry();
        }
      }
    }
    throw lastErr;
  }

  private async callToolOnce(tool: string, agentId: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const t0 = Date.now();
    let res: Response;
    try {
      res = await this.fetchFn(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: this.rpcId++,
          method: "tools/call",
          params: { name: tool, arguments: args },
        }),
      });
    } catch (err) {
      const ms = Date.now() - t0;
      const msg = err instanceof Error ? err.message : String(err);
      this.trace.push({ tool, agent_id: agentId, ms, ok: false, detail: msg.slice(0, 160) });
      throw new MekoError("meko_unreachable", `Meko Cloud unreachable during ${tool}: ${msg}`, 503);
    }

    const raw = await res.text();
    const ms = Date.now() - t0;
    if (!res.ok) {
      this.trace.push({ tool, agent_id: agentId, ms, ok: false, detail: `HTTP ${res.status}` });
      const kind = classifyWriteFailure(tool, raw, classifyMekoFailure(tool, `HTTP ${res.status} ${raw}`));
      throw new MekoError(kind || "meko_http_error", `Meko Cloud ${tool} returned HTTP ${res.status}`, kind === "meko_busy" ? 503 : 502);
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = parseSseOrJson(raw);
    } catch (err) {
      this.trace.push({ tool, agent_id: agentId, ms, ok: false, detail: "Invalid JSON/SSE response" });
      throw err;
    }

    if (parsed.error) {
      this.trace.push({ tool, agent_id: agentId, ms, ok: false, detail: "JSON-RPC error" });
      const kind = classifyWriteFailure(tool, JSON.stringify(parsed.error, (k, v) => k === "usage_url" ? undefined : v), classifyMekoFailure(tool, JSON.stringify(parsed.error)));
      throw new MekoError(kind || "meko_rpc_error", `Meko Cloud ${tool} RPC error`, kind === "meko_busy" ? 503 : 502);
    }

    const result = parsed.result as { isError?: boolean; content?: Array<{ text?: string }>; structuredContent?: Record<string, unknown> } | undefined;
    const contentText = result?.content?.[0]?.text ?? "";
    let body: Record<string, unknown> = {};
    try {
      const decoded = JSON.parse(contentText);
      body = Array.isArray(decoded) ? { items: decoded } : (decoded as Record<string, unknown>);
    } catch {
      body = { raw: contentText };
    }

    const structured = result?.structuredContent;
    const structuredError = structured && typeof structured.error === "string" && structured.error.length > 0;
    if (result?.isError || (typeof body?.error === "string" && body.error.length > 0) ||
        (structuredError && classifyMekoFailure(tool, JSON.stringify(structured)) !== null) ||
        (typeof body?.error === "object" && body.error !== null && classifyMekoFailure(tool, JSON.stringify(body.error)) !== null)) {
      const errDetail = typeof body?.detail === "string"
        ? body.detail
        : body?.error !== undefined && body.error !== null
          ? (typeof body.error === "object" ? JSON.stringify(body.error) : String(body.error))
          : structuredError ? String(structured!.error) : "tool_error";
      this.trace.push({ tool, agent_id: agentId, ms, ok: false, detail: errDetail.slice(0, 180) });
      // The error code may be separate from a human-readable detail, or in another content item.
      const primaryKind = classifyMekoFailure(tool, errDetail);
      const allErrorText = JSON.stringify({
        body,
        content: result?.isError ? result.content : undefined,
        structuredContent: structured,
      }, (key, value) => key === "usage_url" ? undefined : value);
      const fullKind = classifyMekoFailure(tool, allErrorText);
      // Preserve rate-limit precedence; explicit metric information can rule out search exhaustion.
      const kind = classifyWriteFailure(tool, allErrorText, primaryKind === "meko_busy" || fullKind === "meko_busy"
        ? "meko_busy"
        : /metric_name/i.test(allErrorText) ? fullKind : (primaryKind || fullKind));
      if (kind === "meko_memory_quota") {
        this.trace[this.trace.length - 1].detail = "The demo cannot save new fixes right now.";
      }
      throw new MekoError(kind || "meko_tool_error", `Meko Cloud ${tool} failed: ${errDetail}`, kind === "meko_busy" ? 503 : 502);
    }

    this.trace.push({ tool, agent_id: agentId, ms, ok: true });
    return body;
  }

  async conversationCreate(agentId: string, sessionId: string, title: string): Promise<string> {
    const body = await this.callTool("conversation_create", agentId, {
      agent_id: agentId,
      session_id: `${sessionId}-${agentId}`,
      datapack_id: this.datapackId,
      title,
      metadata: JSON.stringify({ demo_session: sessionId, agent_id: agentId }),
    });
    const convId = String(body.conversation_id ?? body.id ?? "");
    if (!convId) throw new MekoError("meko_no_conversation_id", "Meko did not return conversation_id");
    return convId;
  }

  async memoryAdd(
    agentId: string,
    conversationId: string,
    sessionId: string,
    memory: Omit<ApprovedMemory, "memory_id">,
  ): Promise<{ memory_id: string; approved: ApprovedMemory }> {
    const envelope: StoredDemoEnvelope = {
      schema: "best-before-demo-v1",
      demo_session: sessionId,
      created_at_ms: Date.now(),
      author_agent: agentId,
      memory: {
        ...memory,
        invalidate_on: { ...(memory.invalidate_on ?? {}), on_failure: true },
      },
    };
    const body = await this.callTool("memory_add", agentId, {
      text: serializeDemoEnvelope(envelope),
      conversation_id: conversationId,
      agent_id: agentId,
      datapack_id: this.datapackId,
      metadata: JSON.stringify({
        demo_session: sessionId,
        author_agent: agentId,
        product: memory.product,
      }),
    });
    const results = Array.isArray(body.results) ? (body.results as Array<{ id?: string }>) : [];
    const mekoId = String(body.memory_id ?? body.id ?? results[0]?.id ?? "");
    if (!mekoId) throw new MekoError("meko_no_memory_id", "Meko memory_add did not return a memory ID");
    const last = this.trace[this.trace.length - 1];
    if (last) last.memory_id = mekoId;
    return { memory_id: mekoId, approved: toApprovedMemory(mekoId, envelope) };
  }

  /**
   * Meko context_search has no session filter, and every session stores a near-identical record.
   * Ask for a wide window (WIDE_SEARCH_LIMIT), keep Meko's order, drop other sessions, then cut to limit.
   */
  async contextSearch(
    agentId: string,
    conversationId: string,
    sessionId: string,
    query: string,
    limit = 5,
  ): Promise<ApprovedMemory[]> {
    const body = await this.callTool("context_search", agentId, {
      query,
      conversation_id: conversationId,
      agent_id: agentId,
      datapack_id: this.datapackId,
      limit: WIDE_SEARCH_LIMIT,
    });
    const resultsObj = (body.results ?? {}) as { memory?: Array<Record<string, unknown>> };
    const rawHits = Array.isArray(resultsObj.memory) ? resultsObj.memory : [];
    const matched: ApprovedMemory[] = [];
    let otherSessions = 0;
    for (const hit of rawHits) {
      const mekoId = typeof hit.id === "string" ? hit.id : typeof hit.memory_id === "string" ? hit.memory_id : "";
      if (!mekoId) continue;
      const env = parseDemoEnvelope(hit.memory ?? hit.text ?? hit.data);
      if (!env || env.demo_session !== sessionId) {
        otherSessions += 1;
        continue;
      }
      if (matched.length < limit) matched.push(toApprovedMemory(mekoId, env));
    }
    const last = this.trace[this.trace.length - 1];
    if (last) {
      last.hits = matched.length;
      last.detail = "asked " + WIDE_SEARCH_LIMIT + ", Meko returned " + rawHits.length + ", other sessions dropped " + otherSessions + ", kept " + matched.length + " (max " + limit + ", Meko order)";
      if (matched[0]) last.memory_id = matched[0].memory_id;
    }
    return matched;
  }

  async memoryGetById(
    agentId: string,
    conversationId: string,
    sessionId: string,
    memoryId: string,
  ): Promise<{ envelope: StoredDemoEnvelope; approved: ApprovedMemory }> {
    const body = await this.callTool("memory_get_by_id", agentId, {
      memory_id: memoryId,
      conversation_id: conversationId,
      agent_id: agentId,
      datapack_id: this.datapackId,
    });
    const env = parseDemoEnvelope(body.memory ?? body.text ?? body.data);
    if (!env || env.demo_session !== sessionId) {
      throw new MekoError("meko_session_mismatch", "Memory does not belong to this session or is not a demo record", 404);
    }
    const last = this.trace[this.trace.length - 1];
    if (last) last.memory_id = memoryId;
    return { envelope: env, approved: toApprovedMemory(memoryId, env) };
  }

  async markMemoryFailed(
    agentId: string,
    conversationId: string,
    sessionId: string,
    memoryId: string,
  ): Promise<ApprovedMemory> {
    const { envelope } = await this.memoryGetById(agentId, conversationId, sessionId, memoryId);
    const updatedEnvelope: StoredDemoEnvelope = {
      ...envelope,
      memory: {
        ...envelope.memory,
        failure_count: (Number(envelope.memory.failure_count) || 0) + 1,
        invalidate_on: { ...(envelope.memory.invalidate_on ?? {}), on_failure: true },
      },
    };
    await this.callTool("memory_update", agentId, {
      memory_id: memoryId,
      text: serializeDemoEnvelope(updatedEnvelope),
      conversation_id: conversationId,
      agent_id: agentId,
      datapack_id: this.datapackId,
    });
    const last = this.trace[this.trace.length - 1];
    if (last) last.memory_id = memoryId;
    // Read back fresh from Meko to prove updated label is persisted in Meko (no local cache)
    const fresh = await this.memoryGetById(agentId, conversationId, sessionId, memoryId);
    return fresh.approved;
  }

  /** All rows in the demo datapack, following pagination. */
  async listAllRows(agentId: string, conversationId: string): Promise<Array<Record<string, unknown>>> {
    const rows: Array<Record<string, unknown>> = [];
    for (let page = 1; page <= 50; page++) {
      const body = await this.callTool("memory_get_all", agentId, {
        conversation_id: conversationId,
        datapack_id: this.datapackId,
        page,
        page_size: 100,
      });
      const batch = Array.isArray(body.memories)
        ? (body.memories as Array<Record<string, unknown>>)
        : Array.isArray(body.items)
          ? (body.items as Array<Record<string, unknown>>)
          : Array.isArray(body.results)
            ? (body.results as Array<Record<string, unknown>>)
            : [];
      rows.push(...batch);
      const totalPages = Number(body.total_pages ?? 1) || 1;
      if (page >= totalPages || batch.length === 0) break;
    }
    return rows;
  }

  private async deleteIds(agentId: string, conversationId: string, ids: string[]): Promise<string[]> {
    const deleted: string[] = [];
    for (const id of ids) {
      try {
        await this.callTool("memory_delete_by_id", agentId, {
          memory_id: id,
          conversation_id: conversationId,
          agent_id: agentId,
          datapack_id: this.datapackId,
        });
      } catch (err) {
        if (!(err instanceof MekoError && /not_found|No memory found/i.test(err.message))) throw err;
      }
      const last = this.trace[this.trace.length - 1];
      if (last) last.memory_id = id;
      deleted.push(id);
    }
    return deleted;
  }

  /**
   * Deletes every demo record of sessionId (null = none) plus, when alsoSweepStale, demo records older
   * than SESSION_STALE_MS. Rows that are not demo records are never touched.
   */
  async cleanupSession(
    agentId: string,
    conversationId: string,
    sessionId: string | null,
    alsoSweepStale = true,
  ): Promise<{ deleted: string[]; remaining_demo_records: number; remaining_session_records: number }> {
    const rows = await this.listAllRows(agentId, conversationId);
    const now = Date.now();
    const toDelete: string[] = [];
    for (const row of rows) {
      const id = typeof row.id === "string" ? row.id : typeof row.memory_id === "string" ? row.memory_id : "";
      if (!id) continue;
      const env = parseDemoEnvelope(row.data ?? row.memory ?? row.text);
      if (!env) continue;
      const stale = alsoSweepStale && now - env.created_at_ms > SESSION_STALE_MS;
      if ((sessionId !== null && env.demo_session === sessionId) || stale) toDelete.push(id);
    }
    const deleted = await this.deleteIds(agentId, conversationId, toDelete);
    const after = await this.listAllRows(agentId, conversationId);
    let remainingDemo = 0;
    let remainingSession = 0;
    for (const row of after) {
      const env = parseDemoEnvelope(row.data ?? row.memory ?? row.text);
      if (!env) continue;
      remainingDemo += 1;
      if (sessionId !== null && env.demo_session === sessionId) remainingSession += 1;
    }
    return { deleted, remaining_demo_records: remainingDemo, remaining_session_records: remainingSession };
  }
}
