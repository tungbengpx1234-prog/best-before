/** Stateless /bench gate. Not wired, uploaded, or deployed. No D1, lock, or cleanup. */
export const LIVE_DATAPACK_ID = "e117e5a5-403a-4012-befc-bfcefda3764c";
export const PRIMARY_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const BACKUP_MODEL = "@cf/zai-org/glm-4.7-flash";
export const ALLOWED_MODELS = new Set([PRIMARY_MODEL, BACKUP_MODEL]);
export const DEFAULT_MODEL = PRIMARY_MODEL;
export const KEY_HEADER = "x-bench-key";
export const MAX_INPUT_CHARS = 16_000;
export const MAX_OUTPUT_TOKENS = 768; // round 3 (Claude 8145372975): longest old-40 answer reached 492 tokens
export const MAX_OUTPUT_CHARS = 4_096;
export const MAX_BODY_BYTES = 16_000; // fits rewritten prompts + response_format JSON schema for dev 32 and old 40 tickets
export const GATE_FETCH_TIMEOUT_MS = 30_000;

export interface GateEnv {
  BENCH_KEY?: string; BENCH_MODEL?: string; BENCH_MEKO_DATAPACK_ID?: string;
  MEKO_API_KEY?: string; MEKO_MCP_URL?: string; CF_ACCOUNT_ID?: string; CF_API_TOKEN?: string;
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });

async function keyMatches(provided: string, expected: string): Promise<boolean> {
  const digest = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([digest(provided), digest(expected)]);
  let diff = 0; for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/** One count that may have two names. When both are there they must be equal; undefined means absent or contradictory. */
function tokenCount(usage: Record<string, unknown>, names: readonly [string, string]): number | undefined {
  const values = names.map((name) => usage[name]).filter((value) => value !== undefined);
  const first = values[0];
  return typeof first === "number" && Number.isSafeInteger(first) && first >= 0 && values.every((value) => value === first) ? first : undefined;
}

/** Null when a count is absent, is not a whole number, differs between its two names, or does not add up to total_tokens. */
export function normalizeUsage(usage: unknown): { input_tokens: number; output_tokens: number } | null {
  if (!usage || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  const input_tokens = tokenCount(u, ["input_tokens", "prompt_tokens"]), output_tokens = tokenCount(u, ["output_tokens", "completion_tokens"]);
  if (input_tokens === undefined || output_tokens === undefined) return null;
  if (u.total_tokens !== undefined && u.total_tokens !== input_tokens + output_tokens) return null;
  return { input_tokens, output_tokens };
}

export function isValidUsage(usage: unknown): boolean {
  return normalizeUsage(usage) !== null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

async function readBodyLimited(request: Request, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false }> {
  const declared = request.headers.get("content-length");
  if (declared) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) return { ok: false };
  }
  if (!request.body) return { ok: true, text: "" };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* ignore cancel errors */ }
      return { ok: false };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(bytes) };
}

async function fetchJsonWithDeadline(
  fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number,
): Promise<{ res: Response; payload: unknown }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const aborted = new Promise<never>((_, reject) => {
    const fail = () => reject(ac.signal.reason ?? new Error("deadline_exceeded"));
    if (ac.signal.aborted) fail();
    else ac.signal.addEventListener("abort", fail, { once: true });
  });
  try {
    const res = await Promise.race([
      fetchImpl(url, { ...init, signal: ac.signal }),
      aborted,
    ]);
    const payload = await Promise.race([
      res.json().then((value) => value, () => {
        if (ac.signal.aborted) throw ac.signal.reason ?? new Error("deadline_exceeded");
        return null;
      }),
      aborted,
    ]);
    return { res, payload };
  } finally {
    clearTimeout(timer);
  }
}

/** An error page made by a proxy in front of the service: an HTML document, or Cloudflare's plain "error code: N". XML is not one. */
export function isEdgeErrorPage(body: string): boolean {
  return /^\s*(<!doctype html[\s>]|<html[\s>]|error code: \d+\s*$)/i.test(body);
}

/** No complete response before the deadline, or the connection was lost. Every other exception is a local error. */
class UpstreamUnavailable extends Error {}

/** The one message the Workers runtime uses for a dropped connection. */
function isLostConnection(err: unknown): boolean {
  return err instanceof Error && /^Network connection lost\.?$/.test(err.message);
}

async function fetchTextWithDeadline(
  fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number,
): Promise<{ res: Response; text: string | null }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const aborted = new Promise<never>((_, reject) => {
    const fail = () => reject(ac.signal.reason ?? new Error("deadline_exceeded"));
    if (ac.signal.aborted) fail();
    else ac.signal.addEventListener("abort", fail, { once: true });
  });
  aborted.catch(() => {});
  try {
    const res = await Promise.race([
      fetchImpl(url, { ...init, redirect: "manual", signal: ac.signal }),
      aborted,
    ]).catch((err: unknown) => {
      if (ac.signal.aborted || isLostConnection(err)) throw new UpstreamUnavailable(String(err));
      throw err;
    });
    const reading = res.text();
    reading.catch(() => {});
    // The status is known now and must not be lost. A 200 that stalls or breaks before it is fully read delivered
    // no answer, so it throws. Any other status is returned with text null, which is never classified as "no answer".
    const text = await Promise.race([reading, aborted]).catch((err: unknown) => {
      if (res.status === 200) throw new UpstreamUnavailable(String(err));
      return null;
    });
    return { res, text };
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try { return JSON.parse(text); } catch { return null; }
}

const isAbsent = (value: unknown) => value === undefined || value === null;
const isText = (value: unknown) => typeof value === "string";
/** Every field an error object may have, with its type. Any other field, or another type, makes the reply ambiguous. */
const ERROR_FIELDS: Readonly<Record<string, (value: unknown) => boolean>> = Object.freeze({
  internalCode: Number.isInteger, httpCode: Number.isInteger, code: Number.isInteger,
  name: isText, description: isText, message: isText, documentation_url: isText, requestId: isText,
});
/**
 * Every code in Cloudflare's Workers AI error table, by HTTP status. The table has no 5xx row, so a 5xx may only
 * carry a code that is not in it: a listed code around a 5xx is a contradiction.
 */
const CODES_BY_STATUS: Readonly<Record<number, readonly number[]>> = Object.freeze({
  400: [3003, 3039, 5004, 5007], 403: [3023, 3041, 5016, 5018, 5035], 404: [3042], 405: [5005, 5019],
  408: [3007, 3008], 410: [5028], 413: [3006], 429: [3036, 3040],
});
const LISTED_CODES = new Set(Object.values(CODES_BY_STATUS).flat());
function codeAgrees(status: number, code: number): boolean {
  return Object.hasOwn(CODES_BY_STATUS, status) ? CODES_BY_STATUS[status].includes(code) : !LISTED_CODES.has(code);
}

/** An error object with only known fields of the right type, whose code agrees with the HTTP status. */
function isPlainError(value: unknown, codeKey: "internalCode" | "code", status: number): boolean {
  const row = asRecord(value);
  if (!row || !Object.entries(row).every(([key, field]) => Object.hasOwn(ERROR_FIELDS, key) && ERROR_FIELDS[key](field))) return false;
  if (row.httpCode !== undefined && row.httpCode !== status) return false;
  const codes = [row.internalCode, row.code].filter((code) => code !== undefined);
  if (row[codeKey] === undefined || codes.some((code) => code !== codes[0])) return false;
  const code = codes[0] as number;
  return codeAgrees(status, code);
}

export function isRetryableUpstreamStatus(status: unknown): status is number {
  return typeof status === "number" && Number.isInteger(status) && (status === 408 || status === 429 || (status >= 500 && status <= 599));
}

/**
 * True only when Workers AI provably returned no answer: 408, 429 or 5xx, a complete body, and that body is
 * - an edge error page, or
 * - the binding error {internalCode, name, description}, or
 * - the API error envelope {success: false, errors: [plain errors], messages: [], result: null}.
 * Any other key, type or nesting is ambiguous and is not matched.
 */
export function isUpstreamNoAnswer(status: number, text: string | null, payload: unknown): boolean {
  if (!isRetryableUpstreamStatus(status) || text === null) return false;
  if (isEdgeErrorPage(text)) return true;
  if (isPlainError(payload, "internalCode", status)) return true;
  const root = asRecord(payload);
  if (!root || !Object.keys(root).every((key) => key === "success" || key === "errors" || key === "messages" || key === "result")) return false;
  return root.success === false && isAbsent(root.result)
    && (root.messages === undefined || (Array.isArray(root.messages) && root.messages.length === 0))
    && Array.isArray(root.errors) && root.errors.length > 0 && root.errors.every((row) => isPlainError(row, "code", status))
    && new Set(root.errors.map((row) => (row as { code: number }).code)).size === 1;
}

const NOT_TEXT = Object.freeze({});
/** Other names under which a reply could carry text. The gate does not read them, so a value there makes the reply unclear. */
const ANSWER_FIELDS = ["response", "text", "content", "output", "output_text", "generated_text", "delta", "refusal", "function_call", "audio"] as const;
/** True when a row carries a value under any answer name other than the ones the gate reads from it, or calls a tool (none is ever offered). */
function hasUnreadAnswer(row: Record<string, unknown>, read: readonly string[]): boolean {
  return ANSWER_FIELDS.some((key) => !read.includes(key) && !isAbsent(row[key]))
    || !(isAbsent(row.tool_calls) || (Array.isArray(row.tool_calls) && row.tool_calls.length === 0));
}

/** Every answer value in one layer, raw. NOT_TEXT stands for a structure that does not hold exactly one finished answer. */
function answerValues(layer: Record<string, unknown>): unknown[] {
  const values: unknown[] = [];
  if (layer.response !== undefined) values.push(layer.response);
  if (hasUnreadAnswer(layer, ["response"])) values.push(NOT_TEXT);
  if (layer.choices === undefined) return values;
  const only = Array.isArray(layer.choices) && layer.choices.length === 1 ? asRecord(layer.choices[0]) : null;
  if (!only || hasUnreadAnswer(only, ["text"]) || !(isAbsent(only.finish_reason) || only.finish_reason === "stop" || only.finish_reason === "length")) return [...values, NOT_TEXT];
  if (only.message === undefined && only.text === undefined) return [...values, NOT_TEXT];
  if (only.message !== undefined) {
    const message = asRecord(only.message);
    values.push(message && message.content !== undefined && !hasUnreadAnswer(message, ["content"]) ? message.content : NOT_TEXT); // a missing content is not an empty one
  }
  if (only.text !== undefined) values.push(only.text);
  return values;
}

/**
 * Accepts a reply only when everything in it that could be an answer or a usage says the same thing.
 * output_missing means the model finished and its answer is empty (an empty string or null).
 * output_invalid_type means an answer field is absent, repeated or not text, so what happened is unknown.
 */
export function extractAiOutput(payload: unknown): { output: string; usage: unknown; error: string | null } {
  const root = asRecord(payload);
  if (!root) return { output: "", usage: null, error: "schema_invalid" };
  // The answer may be at the top or inside "result". Both layers are checked before anything is read from either.
  const inner = asRecord(root.result);
  if ((root.result !== undefined && !inner) || (inner && !isAbsent(inner.result))) return { output: "", usage: root.usage ?? null, error: "schema_invalid" };
  const layers = inner ? [inner, root] : [root];
  const usages = layers.map((layer) => layer.usage).filter((usage) => !isAbsent(usage));
  const usage = usages[0] ?? null;
  if (layers.some(reportsFailure)) return { output: "", usage, error: "ai_application_error" };
  const counts = usages.map(normalizeUsage);
  if (counts.includes(null)) return { output: "", usage: null, error: "usage_invalid" };
  if (new Set(counts.map((count) => JSON.stringify(count))).size > 1) return { output: "", usage: null, error: "usage_conflict" };
  const values = layers.flatMap(answerValues);
  if (values.length === 0 || values.some((value) => value !== null && typeof value !== "string")) return { output: "", usage, error: "output_invalid_type" };
  const texts = new Set(values.map((value) => value ?? "")); // null and "" are both empty; empty next to text is a contradiction
  if (texts.size > 1) return { output: "", usage, error: "output_conflict" };
  const output = [...texts][0] as string;
  return output === "" ? { output, usage, error: "output_missing" } : { output, usage, error: null };
}

/** A layer that says anything other than plain success. */
function reportsFailure(layer: Record<string, unknown>): boolean {
  return (layer.success !== undefined && layer.success !== true)
    || !isAbsent(layer.error)
    || !(isAbsent(layer.errors) || (Array.isArray(layer.errors) && layer.errors.length === 0));
}

export function extractMekoResult(payload: unknown): { result: unknown; error: string | null } {
  if (payload === null || payload === undefined) return { result: null, error: "meko_invalid_json" };
  const root = asRecord(payload);
  if (!root) return { result: null, error: "meko_schema_invalid" };
  if (root.error !== undefined && root.error !== null) return { result: null, error: "meko_jsonrpc_error" };
  if (!("result" in root) || root.result === null || root.result === undefined) return { result: null, error: "meko_result_missing" };
  const toolResult = asRecord(root.result);
  if (toolResult?.isError === true) return { result: null, error: "meko_tool_error" };
  return { result: root.result, error: null };
}

export async function handleBench(request: Request, env: GateEnv, deps: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== "/bench/ai" && path !== "/bench/search") return path === "/bench" || path.startsWith("/bench/") ? notFound() : null;
  if (!env.BENCH_KEY || !request.headers.get(KEY_HEADER) || !(await keyMatches(request.headers.get(KEY_HEADER)!, env.BENCH_KEY))) return notFound();
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const read = await readBodyLimited(request, MAX_BODY_BYTES);
  if (!read.ok) return json({ error: "body_too_large" }, 413);
  const raw = read.text;
  if (utf8Bytes(raw) > MAX_BODY_BYTES) return json({ error: "body_too_large" }, 413);
  let body: Record<string, unknown>;
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "invalid_body" }, 400);
    body = parsed as Record<string, unknown>;
  } catch { return json({ error: "invalid_json" }, 400); }
  const fetchImpl = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? GATE_FETCH_TIMEOUT_MS;
  return path === "/bench/ai" ? runAi(body, env, fetchImpl, timeoutMs) : runSearch(body, env, fetchImpl, timeoutMs);
}

async function runAi(body: Record<string, unknown>, env: GateEnv, fetchImpl: typeof fetch, timeoutMs: number): Promise<Response> {
  const model = typeof body.model === "string" ? body.model : (env.BENCH_MODEL || DEFAULT_MODEL);
  if (!ALLOWED_MODELS.has(model)) return json({ error: "model_not_allowed" }, 400);
  const text = typeof body.text === "string" ? body.text : "";
  if (!text || text.length > MAX_INPUT_CHARS) return json({ error: text ? "input_too_long" : "text_required" }, text ? 413 : 400);
  const requested = typeof body.max_tokens === "number" ? body.max_tokens : MAX_OUTPUT_TOKENS;
  if (!Number.isFinite(requested) || requested < 1) return json({ error: "invalid_max_tokens" }, 400);
  if (!env.CF_ACCOUNT_ID || !env.CF_API_TOKEN) return json({ error: "ai_not_configured" }, 503);
  const max_tokens = Math.min(Math.floor(requested), MAX_OUTPUT_TOKENS);
  let response_format: Record<string, unknown> | undefined;
  if (body.response_format !== undefined) {
    const rf = asRecord(body.response_format);
    const rfType = rf?.type;
    if (rfType === "json_object") {
      response_format = { type: "json_object" };
    } else if (rfType === "json_schema") {
      const js = asRecord(rf?.json_schema);
      if (!js || typeof js.name !== "string" || !js.name || !asRecord(js.schema)) {
        return json({ error: "invalid_response_format" }, 400);
      }
      response_format = {
        type: "json_schema",
        json_schema: {
          name: js.name,
          ...(typeof js.description === "string" ? { description: js.description } : {}),
          schema: js.schema,
          ...(typeof js.strict === "boolean" ? { strict: js.strict } : {}),
        },
      };
    } else {
      return json({ error: "invalid_response_format" }, 400);
    }
  }
  const aiPayload: Record<string, unknown> = {
    messages: [{ role: "user", content: text }],
    max_tokens,
    temperature: 0,
    ...(response_format ? { response_format } : {}),
  };
  let res: Response;
  let upstreamText: string | null;
  try {
    ({ res, text: upstreamText } = await fetchTextWithDeadline(fetchImpl, `https://api.cloudflare.com/client/v4/accounts/${env.CF_ACCOUNT_ID}/ai/run/${model}`, {
      method: "POST", headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(aiPayload),
    }, timeoutMs));
  } catch (err) {
    if (err instanceof UpstreamUnavailable) return json({ error: "ai_deadline_or_fetch_failed" }, 504);
    const detail = [env.CF_API_TOKEN, env.BENCH_KEY, env.MEKO_API_KEY].reduce<string>((text, secret) => secret ? text.replaceAll(secret, "[redacted]") : text, String(err));
    return json({ error: "ai_call_threw", detail: detail.slice(0, 200) }, 500);
  }
  const payload = parseJson(upstreamText);
  if (isUpstreamNoAnswer(res.status, upstreamText, payload)) return json({ error: "ai_no_answer", status: res.status }, 502);
  const extracted = extractAiOutput(payload);
  const usage = normalizeUsage(extracted.usage);
  if (res.status === 200 && extracted.error === null && extracted.output.length > MAX_OUTPUT_CHARS) return json({ error: "output_too_long", usage }, 502);
  if (!usage) return json({ error: "usage_invalid", output: extracted.output.slice(0, MAX_OUTPUT_CHARS), usage: extracted.usage }, 502);
  if (res.status !== 200) return json({ error: "ai_http_error", status: res.status, usage }, 502);
  if (extracted.error) return json({ error: extracted.error, usage }, 502);
  return json({ model, output: extracted.output, usage, max_tokens });
}

async function runSearch(body: Record<string, unknown>, env: GateEnv, fetchImpl: typeof fetch, timeoutMs: number): Promise<Response> {
  const datapack = env.BENCH_MEKO_DATAPACK_ID;
  if (!datapack || datapack === LIVE_DATAPACK_ID) return json({ error: datapack ? "live_datapack_blocked" : "benchmark_datapack_missing" }, 503);
  const query = typeof body.query === "string" ? body.query : "";
  if (!query || query.length > MAX_INPUT_CHARS) return json({ error: query ? "input_too_long" : "query_required" }, query ? 413 : 400);
  if (!env.MEKO_API_KEY) return json({ error: "meko_not_configured" }, 503);
  let res: Response;
  let payload: unknown;
  try {
    ({ res, payload } = await fetchJsonWithDeadline(fetchImpl, env.MEKO_MCP_URL || "https://mcp.mekodata.ai/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${env.MEKO_API_KEY}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "context_search", arguments: { query, datapack_id: datapack, limit: 5 } } }),
    }, timeoutMs));
  } catch {
    return json({ error: "meko_deadline_or_fetch_failed" }, 504);
  }
  if (!res.ok) return json({ error: "meko_http_error", status: res.status }, 502);
  const extracted = extractMekoResult(payload);
  if (extracted.error) return json({ error: extracted.error }, 502);
  return json({ datapack_id: datapack, result: extracted.result });
}
