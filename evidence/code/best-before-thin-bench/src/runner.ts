/** Local sequential runner. One call at a time. Resume requires a frozen job/config manifest. */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  ALLOWED_MODELS, BACKUP_MODEL, DEFAULT_MODEL, KEY_HEADER, MAX_BODY_BYTES, MAX_INPUT_CHARS, MAX_OUTPUT_TOKENS, PRIMARY_MODEL,
  isEdgeErrorPage, isRetryableUpstreamStatus, isValidUsage, normalizeUsage,
} from "./gate.ts";
import { loadAndVerifyPresearch, type PresearchBinding, type PresearchEntry } from "./presearch.ts";

export const DAILY_CAP = 8_000;
/** Documented convention: 1 request-body byte = 1 token. Tokenizer proof is closed. */
export const BYTES_PER_TOKEN = 1;
export const CONVERSATION_FRAME_TOKENS = 1_000;
export function tokensFromBodyBytes(bytes: number): number {
  return bytes * BYTES_PER_TOKEN + CONVERSATION_FRAME_TOKENS;
}
export const DEFAULT_TIMEOUT_MS = 45_000; // longer than the gate's own 30 s, so the gate can report what happened
export const RATES: Record<string, { input: number; output: number }> = {
  [PRIMARY_MODEL]: { input: 9091, output: 27273 }, [BACKUP_MODEL]: { input: 5500, output: 36400 },
};
export interface Job { id: string; kind: "ai" | "search"; text?: string; query?: string; model?: string }
export interface RunnerOpts {
  jobs: Job[]; outPath: string; usedNeurons: unknown; gateUrl: string; benchKey: string;
  model?: string; fetch?: typeof fetch; now?: () => number; timeoutMs?: number;
  /** Test hook: replaces the real delay between no-answer retries (5 s, then 20 s). */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Claude 8147005542: retry ONLY when no answer was received at all (HTTP 502, 503, 504,
 * deadline exceeded, network drop). At most 2 retries of the identical request, waiting
 * 5 s before the first retry and 20 s before the second. Any received answer, including
 * an INVALID one, and 400/403/strange usage are never retried.
 */
export const NO_ANSWER_RETRY_DELAYS_MS: readonly number[] = Object.freeze([5_000, 20_000]);
export const NO_ANSWER_MAX_ATTEMPTS = NO_ANSWER_RETRY_DELAYS_MS.length + 1;
export const TRANSPORT_EXHAUSTED = "transport_exhausted";
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Stand-ins for error bodies that are not JSON values, so that a real JSON null can never be confused with them. */
const BODY_INCOMPLETE = "body_incomplete";
const UNREAD_BODY = Object.freeze({ error: BODY_INCOMPLETE });
const BODY_NOT_JSON = "body_not_json";
/** Compared by identity, so no JSON body can imitate it. */
const EDGE_ERROR_PAGE = Object.freeze({ error: "edge_error_page" });

function classifyErrorBody(body: string | null): unknown {
  if (body === null) return UNREAD_BODY;
  try { return JSON.parse(body); } catch { /* not JSON */ }
  if (isEdgeErrorPage(body)) return EDGE_ERROR_PAGE;
  return { error: /^\s*[{["]/.test(body) ? BODY_INCOMPLETE : BODY_NOT_JSON };
}

/** The request ran out of time. Thrown by identity, never inferred from an error message. */
class DeadlineExceeded extends Error {}

/** Connection-level failures reported by Node's fetch. Anything else that throws is a local error and stops the run. */
const NETWORK_ERROR_CODES = new Set([
  "ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN", "ENOTFOUND", "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
]);
function isNetworkError(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== "object" || depth > 4) return false;
  const e = err as { code?: unknown; cause?: unknown; errors?: unknown };
  if (typeof e.code === "string" && NETWORK_ERROR_CODES.has(e.code)) return true;
  if (Array.isArray(e.errors) && e.errors.length > 0 && e.errors.every((inner) => isNetworkError(inner, depth + 1))) return true;
  return isNetworkError(e.cause, depth + 1);
}

/**
 * Allow-list: retry only when it is certain that no answer was delivered (An 8149519572 ... 8157779272).
 * - 504: an unread body, an edge error page, or exactly the gate's own deadline error for this kind of request.
 * - 502/503 with a complete edge error page: the gate did not reply, because it always replies with JSON.
 * - 502 with exactly {error: "ai_no_answer", status: 408|429|5xx}.
 * Every other status, or a body with anything more in it, is sent once.
 */
function isNoAnswerResponse(kind: Job["kind"], status: number, raw: unknown): boolean {
  if (status === 502 || status === 503 || status === 504) {
    if (raw === EDGE_ERROR_PAGE) return true;
  }
  if (status === 504) {
    if (raw === UNREAD_BODY) return true;
    if (kind === "ai") return hasExactly(raw, "ai_deadline_or_fetch_failed", []);
    return hasExactly(raw, "meko_deadline_or_fetch_failed", [])
      || (hasExactly(raw, "meko_deadline_or_fetch_failed", ["detail"]) && typeof (raw as { detail: unknown }).detail === "string");
  }
  return kind === "ai" && status === 502 && hasExactly(raw, "ai_no_answer", ["status"]) && isRetryableUpstreamStatus((raw as { status: unknown }).status);
}

function gateError(raw: unknown): string | null {
  const error = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { error?: unknown }).error : null;
  return typeof error === "string" ? error : null;
}

/** The body is exactly {error, ...keys}: a contradictory or unexpected body never matches. */
function hasExactly(raw: unknown, error: string, keys: string[]): boolean {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as { error?: unknown }).error !== error) return false;
  const actual = Object.keys(raw);
  return actual.length === keys.length + 1 && keys.every((key) => actual.includes(key));
}

/**
 * The model did answer, but the answer itself is unusable: longer than the gate allows, or empty with usage.
 * It stays in the denominator as INVALID and the run goes on, so a bad answer can never be measured again (An 8154265080).
 */
function isUnusableAnswer(status: number, raw: unknown): boolean {
  if (status !== 502) return false;
  if (hasExactly(raw, "output_too_long", ["usage"])) {
    const usage = (raw as { usage: unknown }).usage;
    return usage === null || isValidUsage(usage);
  }
  return hasExactly(raw, "output_missing", ["usage"]) && isValidUsage((raw as { usage: unknown }).usage);
}

/** The step comes from the response schema the agent asked for, never from ticket text (An 8155844546). */
const STEP_BY_SCHEMA: Readonly<Record<string, "decide" | "verify">> = Object.freeze({
  no_memory_decision: "decide", nearest_memory_decision: "decide", best_before_decision: "decide", verify_required_conditions: "verify",
});
function stepOf(responseFormat: unknown): "decide" | "verify" {
  const name = (responseFormat as { json_schema?: { name?: unknown } } | undefined)?.json_schema?.name;
  const step = typeof name === "string" && Object.hasOwn(STEP_BY_SCHEMA, name) ? STEP_BY_SCHEMA[name] : undefined;
  if (!step) throw Object.assign(new Error("model_step_unknown"), { stop: "model_step_unknown" });
  return step;
}

type AttemptOutcome =
  | { kind: "response"; res: Response; raw: unknown; ms: number }
  | { kind: "no_answer"; reason: "http_no_answer" | "deadline_or_network"; status: number | null; error: string | null; ms: number }
  | { kind: "local_error"; error: string; ms: number };

async function attemptGateCall(
  kind: Job["kind"], fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number, monoNow: () => number,
): Promise<AttemptOutcome> {
  const start = monoNow();
  try {
    const { res, raw } = await fetchJsonWithDeadline(fetchImpl, url, init, timeoutMs);
    const ms = Math.max(0, monoNow() - start);
    if (isNoAnswerResponse(kind, res.status, raw)) {
      return { kind: "no_answer", reason: "http_no_answer", status: res.status, error: null, ms };
    }
    return { kind: "response", res, raw, ms };
  } catch (err) {
    const ms = Math.max(0, monoNow() - start);
    if (err instanceof DeadlineExceeded || isNetworkError(err)) return { kind: "no_answer", reason: "deadline_or_network", status: null, error: String(err), ms };
    return { kind: "local_error", error: String(err), ms };
  }
}

/**
 * Failed attempts of a job in the journal: all of them, and those of the current round. A round is at most
 * NO_ANSWER_MAX_ATTEMPTS attempts and ends with a transport_exhausted row, so a quota pause does not reset it.
 */
function noAnswerAttempts(rows: Array<Record<string, unknown>>, id: string): { total: number; round: number } {
  let total = 0, round = 0;
  for (const row of rows) {
    if (row.id !== id) continue;
    if (row.type === "transport_failure") { total++; round++; }
    if (row.type === "transport_exhausted") round = 0;
  }
  return { total, round };
}

/**
 * A "started" row is open unless the job later succeeded (ok true) or that attempt was closed by a
 * logged transport_failure. Each transport_failure closes exactly one earlier started attempt, so a
 * crash in the middle of a retry still leaves an open attempt (unreconciled_checkpoint, as before).
 */
function hasOpenAttempt(rows: Array<Record<string, unknown>>): boolean {
  const startedCount = new Map<string, number>();
  const closedCount = new Map<string, number>();
  const finished = new Set<string>();
  for (const row of rows) {
    if (typeof row.id !== "string" || !row.id) continue;
    if (row.state === "started") startedCount.set(row.id, (startedCount.get(row.id) ?? 0) + 1);
    if (row.type === "transport_failure") closedCount.set(row.id, (closedCount.get(row.id) ?? 0) + 1);
    if (row.ok === true) finished.add(row.id);
  }
  for (const [id, n] of startedCount) {
    if (finished.has(id)) continue;
    if (n - (closedCount.get(id) ?? 0) > 0) return true;
  }
  return false;
}

export const isValidStartUsage = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
export const neuronsFor = (model: string, u: { input_tokens: number; output_tokens: number }) => (u.input_tokens * RATES[model].input + u.output_tokens * RATES[model].output) / 1e6;
/**
 * Documented convention closed by Claude 8104140418: 1 byte = 1 token of the
 * MAX_BODY_BYTES cap, plus 1,000 tokens for the conversation frame.
 */
export const MAX_INPUT_TOKENS_BOUND = tokensFromBodyBytes(MAX_BODY_BYTES);
export const worstCallNeurons = (model: string) => (MAX_INPUT_TOKENS_BOUND * RATES[model].input + MAX_OUTPUT_TOKENS * RATES[model].output) / 1e6;
export function nextResetIso(nowMs: number): string {
  const d = new Date(nowMs); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
}

export function hashInput(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function jobInput(job: Job): string {
  return job.kind === "ai" ? (job.text ?? "") : (job.query ?? job.text ?? "");
}

function requestedModel(job: Job, runModel: string): string | null {
  return job.kind === "ai" ? (job.model ?? runModel) : null;
}

function jobIdentity(job: Job, runModel: string) {
  return { id: job.id, kind: job.kind, input_sha256: hashInput(jobInput(job)), model: requestedModel(job, runModel) };
}

function frozenConfig() {
  return { max_output_tokens: MAX_OUTPUT_TOKENS, max_input_chars: MAX_INPUT_CHARS, daily_cap: DAILY_CAP };
}

function sameConfig(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

type Manifest = { type: "run_manifest"; model: string; config: ReturnType<typeof frozenConfig>; jobs: ReturnType<typeof jobIdentity>[] };
type Ledger = {
  done: Map<string, { input_sha256?: string; model?: string | null; kind?: string }>;
  unresolved: Set<string>;
  manifest: Manifest | null;
  unreadable: boolean;
  rows: number;
  journal: Array<Record<string, unknown>>;
};

const KNOWN_STOPS = new Set([
  "quota_window", "model_not_allowed", "usage_invalid", "call_threw", "call_failed", "write_failed",
  "response_invalid", "model_mismatch", "checkpoint_identity_mismatch", "unreconciled_checkpoint",
  "checkpoint_unreadable", "usage_non_finite", "presearch_missing", "presearch_unreadable", "presearch_manifest_invalid", "presearch_sha256_missing", "presearch_sha256_mismatch", "presearch_incomplete", "presearch_integrity_error", "presearch_ticket_mismatch", "no_memory_search_forbidden",
]);

function readLedger(outPath: string): Ledger {
  const done = new Map<string, { input_sha256?: string; model?: string | null; kind?: string }>();
  const started = new Set<string>();
  const failed = new Set<string>();
  let manifest: Manifest | null = null;
  let unreadable = false;
  let rows = 0;
  if (!existsSync(outPath)) return { done, unresolved: new Set(), manifest, unreadable, rows, journal: [] };
  for (const line of readFileSync(outPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    rows++;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line) as Record<string, unknown>; }
    catch { unreadable = true; continue; }
    if (!row || typeof row !== "object" || Array.isArray(row)) { unreadable = true; continue; }
    if (row.type === "day_break") continue;
    if (row.type === "transport_failure" || row.type === "transport_exhausted") {
      if (typeof row.id !== "string" || !row.id) unreadable = true;
      continue;
    }
    if (row.type === "run_manifest") {
      if (typeof row.model !== "string" || !row.config || !Array.isArray(row.jobs)) { unreadable = true; continue; }
      manifest = row as unknown as Manifest;
      continue;
    }
    if (typeof row.stop === "string") {
      if (!KNOWN_STOPS.has(row.stop)) unreadable = true;
      continue;
    }
    if (typeof row.id !== "string" || !row.id) { unreadable = true; continue; }
    if (row.state !== undefined && row.state !== "started") { unreadable = true; continue; }
    if (row.state === "started") started.add(row.id);
    if (row.ok === true) done.set(row.id, { input_sha256: typeof row.input_sha256 === "string" ? row.input_sha256 : undefined, model: (row.model as string | null | undefined) ?? undefined, kind: typeof row.kind === "string" ? row.kind : undefined });
    if (row.ok === false) failed.add(row.id);
    if (row.state !== "started" && row.ok !== true && row.ok !== false) { unreadable = true; continue; }
  }
  const unresolved = new Set<string>();
  for (const id of started) if (!done.has(id)) unresolved.add(id);
  for (const id of failed) if (!done.has(id)) unresolved.add(id);
  let journal: Array<Record<string, unknown>> = [];
  if (existsSync(outPath)) {
    const parsedRows = readFileSync(outPath, "utf8").split("\n").filter((l) => l.trim()).flatMap((l) => {
      try { const r = JSON.parse(l); return r && typeof r === "object" && !Array.isArray(r) ? [r as Record<string, unknown>] : []; } catch { return []; }
    });
    journal = parsedRows;
    if (parsedRows.some((r) => r.type === "transport_failure")) {
      // No-answer failures close their own started attempt; recompute openness per attempt.
      const openIds = new Set<string>();
      const startedCount = new Map<string, number>();
      const closedCount = new Map<string, number>();
      for (const r of parsedRows) {
        if (typeof r.id !== "string" || !r.id) continue;
        if (r.state === "started") startedCount.set(r.id, (startedCount.get(r.id) ?? 0) + 1);
        if (r.type === "transport_failure") closedCount.set(r.id, (closedCount.get(r.id) ?? 0) + 1);
      }
      for (const [id, n] of startedCount) if (!done.has(id) && n - (closedCount.get(id) ?? 0) > 0) openIds.add(id);
      for (const id of started) if (!done.has(id) && !openIds.has(id) && !failed.has(id)) unresolved.delete(id);
    }
  }
  return { done, unresolved, manifest, unreadable, rows, journal };
}

function gateCallSucceeded(job: Job, res: Response, raw: unknown): boolean {
  if (res.status !== 200 || !raw || typeof raw !== "object" || Array.isArray(raw)) return false;
  const body = raw as Record<string, unknown>;
  if (body.error !== undefined && body.error !== null) return false;
  if (job.kind === "ai") return typeof body.output === "string" && body.output.length > 0 && isValidUsage(body.usage);
  if (body.result === undefined || body.result === null) return false;
  if (body.result && typeof body.result === "object" && !Array.isArray(body.result) && (body.result as { isError?: unknown }).isError === true) {
    return false;
  }
  return true;
}

/** How long to wait for the body of an error response that is only kept for the log. */
const ERROR_BODY_GRACE_MS = 2_000;

export async function fetchJsonWithDeadline(
  fetchImpl: typeof fetch, url: string, init: RequestInit, timeoutMs: number,
): Promise<{ res: Response; raw: unknown }> {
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
      fetchImpl(url, { ...init, redirect: "manual", signal: ac.signal }), // a redirect must not resend the POST
      aborted,
    ]);
    // The status is known from here on and must never be lost (An 8149519572). Only 200 can carry an answer: if its
    // body stalls or breaks, none was delivered, so it throws. Any other status is returned even if its body never ends.
    // 502/503 need their body to be classified, so it gets the full deadline (An 8151108320).
    const text = res.text();
    text.catch(() => {});
    let body: string | null;
    if (res.status === 200) {
      body = await Promise.race([text, aborted]);
    } else {
      let grace: ReturnType<typeof setTimeout> | undefined;
      const waits: Array<Promise<string | null>> = [text, aborted];
      if (res.status !== 502 && res.status !== 503) waits.push(new Promise((resolve) => { grace = setTimeout(() => resolve(null), ERROR_BODY_GRACE_MS); }));
      body = await Promise.race(waits).catch(() => null);
      clearTimeout(grace);
    }
    if (res.status !== 200) return { res, raw: classifyErrorBody(body) };
    let raw: unknown = null;
    try { raw = JSON.parse(body ?? ""); } catch { /* a complete answer that is not JSON stays null */ }
    return { res, raw };
  } catch (err) {
    throw ac.signal.aborted ? new DeadlineExceeded("deadline_exceeded") : err;
  } finally {
    clearTimeout(timer);
  }
}


function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function dayBreak(nowMs: number, used: number, nextId: string | null, resumeAfter: string | null) {
  return { type: "day_break", utc_day: utcDay(nowMs), used, next_id: nextId, resume_after: resumeAfter };
}

export async function runSequential(opts: RunnerOpts): Promise<{ used: number; stopped: string | null; resume_after: string | null }> {
  if (!isValidStartUsage(opts.usedNeurons)) return { used: Number.NaN, stopped: "starting_usage_absent_or_invalid", resume_after: null };
  const model = opts.model ?? DEFAULT_MODEL;
  if (!ALLOWED_MODELS.has(model)) return { used: opts.usedNeurons, stopped: "model_not_allowed", resume_after: null };
  const fetchImpl = opts.fetch ?? fetch, now = opts.now ?? (() => Date.now());
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let used = opts.usedNeurons;
  const ledger = readLedger(opts.outPath);
  const write = (row: unknown) => {
    try { appendFileSync(opts.outPath, JSON.stringify(row) + "\n"); }
    catch { return false; }
    return true;
  };
  if (ledger.unreadable) return { used, stopped: "checkpoint_unreadable", resume_after: null };
  if (ledger.unresolved.size > 0) return { used, stopped: "unreconciled_checkpoint", resume_after: null };

  for (const job of opts.jobs) {
    if (job.kind === "ai" && job.model && !ALLOWED_MODELS.has(job.model)) {
      write({ id: job.id, ok: false, stop: "model_not_allowed" });
      return { used, stopped: "model_not_allowed", resume_after: null };
    }
  }

  const config = frozenConfig();
  if (ledger.rows > 0 && !ledger.manifest) return { used, stopped: "checkpoint_identity_mismatch", resume_after: null };
  if (ledger.manifest) {
    if (ledger.manifest.model !== model || !sameConfig(ledger.manifest.config, config)) {
      return { used, stopped: "checkpoint_identity_mismatch", resume_after: null };
    }
    const frozenById = new Map(ledger.manifest.jobs.map((j) => [j.id, j]));
    for (const job of opts.jobs) {
      const frozen = frozenById.get(job.id);
      const current = jobIdentity(job, model);
      if (frozen && (frozen.input_sha256 !== current.input_sha256 || frozen.kind !== current.kind || frozen.model !== current.model)) {
        return { used, stopped: "checkpoint_identity_mismatch", resume_after: null };
      }
      const done = ledger.done.get(job.id);
      if (done) {
        if (!done.input_sha256 || done.input_sha256 !== current.input_sha256) {
          return { used, stopped: "checkpoint_identity_mismatch", resume_after: null };
        }
        if (job.kind === "ai" && done.model && done.model !== model) {
          return { used, stopped: "checkpoint_identity_mismatch", resume_after: null };
        }
      }
    }
  } else {
    const manifest: Manifest = { type: "run_manifest", model, config, jobs: opts.jobs.map((job) => jobIdentity(job, model)) };
    if (!write(manifest)) return { used, stopped: "write_failed", resume_after: null };
  }

  const done = ledger.done;
  for (const job of opts.jobs) {
    if (job.kind === "ai" && job.model && job.model !== model) {
      write({ id: job.id, ok: false, stop: "model_mismatch", frozen_model: model, job_model: job.model });
      return { used, stopped: "model_mismatch", resume_after: null };
    }
    if (done.has(job.id)) continue;
    const jobModel = model;
    const worst = job.kind === "ai" ? worstCallNeurons(jobModel) : 0;
    if (used + worst > DAILY_CAP) {
      const resume_after = nextResetIso(now());
      write({ stop: "quota_window", used, worst, resume_after, next_id: job.id });
      write(dayBreak(now(), used, job.id, resume_after));
      return { used, stopped: "quota_window", resume_after };
    }
    const path = job.kind === "ai" ? "/bench/ai" : "/bench/search";
    const identity = jobIdentity(job, model);
    const body = job.kind === "ai" ? { text: job.text ?? "", model: jobModel, max_tokens: MAX_OUTPUT_TOKENS } : { query: job.query ?? job.text ?? "" };
    const sleep = opts.sleep ?? defaultSleep;
    const requestInit: RequestInit = { method: "POST", headers: { "Content-Type": "application/json", [KEY_HEADER]: opts.benchKey }, body: JSON.stringify(body) };
    let res: Response;
    let raw: unknown;
    const earlier = noAnswerAttempts(ledger.journal, job.id);
    let attemptNo = earlier.total, round = earlier.round;
    for (let first = true; ; first = false) {
      if (round >= NO_ANSWER_MAX_ATTEMPTS) {
        if (!write({ id: job.id, type: "transport_exhausted", attempts: round, used, ...identity })) return { used, stopped: "write_failed", resume_after: null };
        return { used, stopped: TRANSPORT_EXHAUSTED, resume_after: null };
      }
      if (!first) {
        // Retry reservation: the failed attempt was already charged its ceiling.
        if (used + worst > DAILY_CAP) {
          const resume_after = nextResetIso(now());
          write({ stop: "quota_window", used, worst, resume_after, next_id: job.id });
          write(dayBreak(now(), used, job.id, resume_after));
          return { used, stopped: "quota_window", resume_after };
        }
        await sleep(NO_ANSWER_RETRY_DELAYS_MS[round - 1]);
      }
      attemptNo++;
      if (!write({ id: job.id, state: "started", attempt: attemptNo, ...identity })) return { used, stopped: "write_failed", resume_after: null };
      const outcome = await attemptGateCall(job.kind, fetchImpl, opts.gateUrl.replace(/\/$/, "") + path, requestInit, timeoutMs, () => performance.now());
      if (outcome.kind === "response") { res = outcome.res; raw = outcome.raw; break; }
      if (outcome.kind === "local_error") {
        write({ id: job.id, ok: false, stop: "call_threw", error: outcome.error, ...identity });
        return { used, stopped: "call_threw", resume_after: null };
      }
      if (job.kind === "ai") used += worst;
      round++;
      if (!write({
        id: job.id, type: "transport_failure", attempt: attemptNo, reason: outcome.reason, status: outcome.status, error: outcome.error,
        charged_neurons: job.kind === "ai" ? worst : 0, used, retry_after_ms: NO_ANSWER_RETRY_DELAYS_MS[round - 1] ?? null, ...identity,
      })) return { used, stopped: "write_failed", resume_after: null };
    }
    if (res.status === 403) {
      if (!write({ id: job.id, ok: false, stop: "edge_blocked", status: res.status, raw, ...identity })) return { used, stopped: "write_failed", resume_after: null };
      return { used, stopped: "edge_blocked", resume_after: null };
    }
    if (job.kind === "ai") {
      const usage = raw && typeof raw === "object" ? (raw as { usage?: unknown }).usage : null;
      const normalized = normalizeUsage(usage);
      if (!normalized) {
        if (!write({ id: job.id, ok: false, stop: "usage_invalid", status: res.status, raw, ...identity })) return { used, stopped: "write_failed", resume_after: null };
        return { used, stopped: "usage_invalid", resume_after: null };
      }
      used += neuronsFor(jobModel, normalized);
      if (!Number.isFinite(used)) {
        if (!write({ id: job.id, ok: false, stop: "usage_non_finite", status: res.status, raw, ...identity })) return { used, stopped: "write_failed", resume_after: null };
        return { used, stopped: "usage_invalid", resume_after: null };
      }
    }
    const ok = gateCallSucceeded(job, res, raw);
    if (!write({ id: job.id, ok, kind: job.kind, status: res.status, raw, used, ...identity })) return { used, stopped: "write_failed", resume_after: null };
    if (!ok) return { used, stopped: res.status === 200 ? "response_invalid" : "call_failed", resume_after: null };
    if (used > DAILY_CAP) {
      const resume_after = nextResetIso(now());
      write({ stop: "quota_window", used, resume_after, next_id: null });
      write(dayBreak(now(), used, null, resume_after));
      return { used, stopped: "quota_window", resume_after };
    }
  }
  return { used, stopped: null, resume_after: null };
}

export function memoriesFromSearchRaw(raw: unknown): import("../../best-before-structured-agent/src/agent.ts").ApprovedMemory[] {
  if (!raw || typeof raw !== "object") return [];
  const body = raw as Record<string, unknown>;
  const result = body.result;
  const rows = Array.isArray(result) ? result
    : result && typeof result === "object" && Array.isArray((result as { hits?: unknown }).hits) ? (result as { hits: unknown[] }).hits
    : result && typeof result === "object" && Array.isArray((result as { candidates?: unknown }).candidates) ? (result as { candidates: unknown[] }).candidates
    : [];
  return rows.flatMap((row) => {
    const item = row && typeof row === "object" ? ((row as { memory?: unknown }).memory ?? row) as Record<string, unknown> : null;
    if (!item || typeof item.memory_id !== "string" || !Array.isArray(item.fix)) return [];
    return [item as unknown as import("../../best-before-structured-agent/src/agent.ts").ApprovedMemory];
  });
}

export interface ModelCallTiming {
  step: "decide" | "verify";
  job_id: string;
  duration_ms: number | null;
}

export interface TicketTimingSummary {
  ticket_id: string;
  presearch_ms: number | null;
  model_calls: ModelCallTiming[];
  model_total_ms: number | null;
}

export interface StructuredTimingSummary {
  presearch_total_search_ms: number | null;
  model_total_ms: number | null;
  per_ticket: TicketTimingSummary[];
}

function sumDurations(values: Array<number | null>): number | null {
  let total = 0;
  for (const v of values) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
    total += v;
  }
  return total;
}

/**
 * Structured benchmark runner for Best Before.
 * Reads pre-searched candidates ONLY from a SHA-256-verified pre-search JSON file.
 * Has NO code path to call Meko or /bench/search.
 * Records per-model-call durations separately and sums only model calls (never pauses or search time).
 */
export async function runStructuredSequential(opts: RunnerOpts & {
  tickets: import("../../best-before-structured-agent/src/agent.ts").TicketInput[];
  system: import("../../best-before-structured-agent/src/agent.ts").SystemId;
  presearch?: PresearchBinding;
  monotonicNow?: () => number;
  /**
   * Frozen protocol 87f5a18e, sections 3 and 5: a structurally INVALID answer is a kept, failed result
   * in the planned denominator, not a reason to end the experiment. Transport, usage, quota and
   * write errors still stop. Default false keeps the original stop for direct callers.
   */
  continueOnInvalid?: boolean;
}): Promise<{
  used: number;
  stopped: string | null;
  resume_after: string | null;
  outputs: unknown[];
  timing: StructuredTimingSummary;
}> {
  const { runSystem } = await import("../../best-before-structured-agent/src/agent.ts");
  const outputs: unknown[] = [];
  const perTicketTiming: TicketTimingSummary[] = [];
  const emptyTiming = (presearchTotal: number | null = null): StructuredTimingSummary => ({
    presearch_total_search_ms: presearchTotal,
    model_total_ms: sumDurations(perTicketTiming.map((t) => t.model_total_ms)),
    per_ticket: perTicketTiming,
  });

  const model = opts.model ?? DEFAULT_MODEL;
  if (!isValidStartUsage(opts.usedNeurons)) {
    return { used: Number.NaN, stopped: "starting_usage_absent_or_invalid", resume_after: null, outputs, timing: emptyTiming() };
  }
  if (!ALLOWED_MODELS.has(model)) {
    return { used: opts.usedNeurons, stopped: "model_not_allowed", resume_after: null, outputs, timing: emptyTiming() };
  }

  // Verify pre-search file SHA-256 on EVERY start and EVERY resume before doing any work or skipping completed tickets.
  let presearchByTicket: Map<string, PresearchEntry> | null = null;
  let presearchSha256: string | null = null;
  let presearchTotalSearchMs: number | null = null;

  if (opts.system !== "no_memory" && !opts.presearch) {
    return { used: opts.usedNeurons, stopped: "presearch_missing", resume_after: null, outputs, timing: emptyTiming() };
  }
  if (opts.presearch) {
    const verified = loadAndVerifyPresearch(opts.presearch, opts.tickets, opts.system !== "no_memory");
    if (!verified.ok) {
      return { used: opts.usedNeurons, stopped: verified.stop, resume_after: null, outputs, timing: emptyTiming() };
    }
    presearchByTicket = verified.byTicketId;
    presearchSha256 = verified.fileSha256;
    presearchTotalSearchMs = verified.totalSearchMs;
  }

  const jobs: Job[] = [];
  for (const ticket of opts.tickets) {
    if (opts.system !== "rules_only") jobs.push({ id: `${ticket.ticket_id}:${opts.system}:decide`, kind: "ai", text: ticket.text });
    if (opts.system === "best_before") {
      jobs.push({ id: `${ticket.ticket_id}:${opts.system}:verify`, kind: "ai", text: `${ticket.text}\nverify` });
    }
  }

  const fetchImpl = opts.fetch ?? fetch;
  const now = opts.now ?? (() => Date.now());
  const monoNow = opts.monotonicNow ?? (() => performance.now());
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let used = opts.usedNeurons;
  const write = (row: unknown) => {
    try { appendFileSync(opts.outPath, JSON.stringify(row) + "\n"); }
    catch { return false; }
    return true;
  };

  const prior = existsSync(opts.outPath) ? readFileSync(opts.outPath, "utf8").split("\n").filter(Boolean).map((line) => {
    try { return JSON.parse(line) as Record<string, unknown>; } catch { return { unreadable: true }; }
  }) : [];
  if (prior.some((row) => row.unreadable === true)) {
    return { used, stopped: "checkpoint_unreadable", resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
  }
  const finished = new Set(prior.filter((row) => row.ok === true && typeof row.id === "string").map((row) => String(row.id)));
  if (hasOpenAttempt(prior)) {
    return { used, stopped: "unreconciled_checkpoint", resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
  }
  // An INVALID answer is a finished result too: it must not be written a second time on resume (Grok 8158341403).
  const isResultRow = (row: Record<string, unknown>) => row.type === "structured_output" || row.type === "structured_invalid";
  const doneTickets = new Set(prior.filter((row) => isResultRow(row) && typeof row.ticket_id === "string").map((row) => String(row.ticket_id)));
  const plannedJobs = jobs.map((job) => jobIdentity(job, model));

  if (prior.length === 0) {
    const manifest = {
      type: "run_manifest",
      model,
      config: frozenConfig(),
      jobs: plannedJobs,
      system: opts.system,
      presearch_sha256: presearchSha256,
      presearch_total_search_ms: presearchTotalSearchMs,
    };
    if (!write(manifest)) {
      return { used, stopped: "write_failed", resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
    }
  } else {
    const manifest = prior.find((row) => row.type === "run_manifest") as {
      model?: unknown; config?: unknown; jobs?: unknown; system?: unknown; presearch_sha256?: unknown;
    } | undefined;
    if (
      !manifest
      || manifest.model !== model
      || manifest.system !== opts.system
      || !sameConfig(manifest.config, frozenConfig())
      || (manifest.presearch_sha256 ?? null) !== presearchSha256
    ) {
      return { used, stopped: "checkpoint_identity_mismatch", resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
    }
    const frozenJobs = Array.isArray(manifest.jobs) ? manifest.jobs as Array<{ id?: string; input_sha256?: string; kind?: string; model?: string | null }> : [];
    const frozenById = new Map(frozenJobs.map((job) => [job.id, job]));
    for (const job of plannedJobs) {
      const frozen = frozenById.get(job.id);
      if (!frozen || frozen.input_sha256 !== job.input_sha256 || frozen.kind !== job.kind || frozen.model !== job.model) {
        return { used, stopped: "checkpoint_identity_mismatch", resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
      }
    }
  }

  for (const ticket of opts.tickets) {
    if (doneTickets.has(ticket.ticket_id)) {
      const priorOut = [...prior].reverse().find((row) => isResultRow(row) && row.ticket_id === ticket.ticket_id);
      if (priorOut?.type === "structured_invalid" && opts.continueOnInvalid !== true) {
        return { used, stopped: "invalid_output", resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
      }
      if (priorOut) {
        const calls = Array.isArray(priorOut.model_calls_timing) ? priorOut.model_calls_timing as ModelCallTiming[] : [];
        const modelTotal = typeof priorOut.model_total_ms === "number" && Number.isFinite(priorOut.model_total_ms)
          ? priorOut.model_total_ms
          : sumDurations(calls.map((c) => c.duration_ms));
        const preMs = typeof priorOut.presearch_ms === "number" && Number.isFinite(priorOut.presearch_ms)
          ? priorOut.presearch_ms
          : (presearchByTicket?.get(ticket.ticket_id)?.search_ms ?? null);
        perTicketTiming.push({
          ticket_id: ticket.ticket_id,
          presearch_ms: preMs,
          model_calls: calls,
          model_total_ms: modelTotal,
        });
      }
      continue;
    }

    const preEntry = presearchByTicket?.get(ticket.ticket_id) ?? null;
    const ticketModelCalls: ModelCallTiming[] = [];

    const io = {
      search: async (_query: string) => {
        if (opts.system === "no_memory") {
          throw Object.assign(new Error("no_memory_search_forbidden"), { stop: "no_memory_search_forbidden" });
        }
        if (!preEntry) {
          throw Object.assign(new Error("presearch_ticket_mismatch"), { stop: "presearch_ticket_mismatch" });
        }
        return structuredClone(preEntry.normalized);
      },
      callModel: async (text: string, options?: { response_format?: unknown }) => {
        const step = stepOf(options?.response_format);
        const job: Job = { id: `${ticket.ticket_id}:${opts.system}:${step}`, kind: "ai", text: step === "verify" ? `${ticket.text}\nverify` : ticket.text };
        if (finished.has(job.id)) {
          const row = [...prior].reverse().find((item) => item.id === job.id && item.ok === true);
          const raw = row?.raw as { output?: string } | undefined;
          const savedMs = typeof row?.model_call_ms === "number" && Number.isFinite(row.model_call_ms) && row.model_call_ms >= 0
            ? row.model_call_ms
            : null;
          ticketModelCalls.push({ step, job_id: job.id, duration_ms: savedMs });
          return String(raw?.output ?? "");
        }
        const worst = worstCallNeurons(model);
        if (used + worst > DAILY_CAP) {
          const resume_after = nextResetIso(now());
          write({ stop: "quota_window", used, worst, resume_after, next_id: job.id });
          write(dayBreak(now(), used, job.id, resume_after));
          throw Object.assign(new Error("quota_window"), { stop: "quota_window", resume_after });
        }
        const identity = jobIdentity(job, model);
        const sleep = opts.sleep ?? defaultSleep;
        const requestInit: RequestInit = {
          method: "POST", headers: { "Content-Type": "application/json", [KEY_HEADER]: opts.benchKey },
          body: JSON.stringify({ text, model, max_tokens: MAX_OUTPUT_TOKENS, ...(options?.response_format ? { response_format: options.response_format } : {}) }),
        };
        const earlier = noAnswerAttempts(prior, job.id);
        let attemptNo = earlier.total, round = earlier.round;
        let res: Response, raw: unknown, callMs = 0;
        for (let first = true; ; first = false) {
          if (round >= NO_ANSWER_MAX_ATTEMPTS) {
            if (!write({ id: job.id, type: "transport_exhausted", step, system: opts.system, attempts: round, used, ...identity })) {
              throw Object.assign(new Error("write_failed"), { stop: "write_failed" });
            }
            throw Object.assign(new Error(TRANSPORT_EXHAUSTED), { stop: TRANSPORT_EXHAUSTED });
          }
          if (!first) {
            if (used + worst > DAILY_CAP) {
              const resume_after = nextResetIso(now());
              write({ stop: "quota_window", used, worst, resume_after, next_id: job.id });
              write(dayBreak(now(), used, job.id, resume_after));
              throw Object.assign(new Error("quota_window"), { stop: "quota_window", resume_after });
            }
            await sleep(NO_ANSWER_RETRY_DELAYS_MS[round - 1]);
          }
          attemptNo++;
          if (!write({ id: job.id, state: "started", step, attempt: attemptNo, retry: attemptNo > 1, ...identity })) throw Object.assign(new Error("write_failed"), { stop: "write_failed" });
          const outcome = await attemptGateCall("ai", fetchImpl, opts.gateUrl.replace(/\/$/, "") + "/bench/ai", requestInit, timeoutMs, monoNow);
          if (outcome.kind === "response") { res = outcome.res; raw = outcome.raw; callMs = outcome.ms; break; }
          if (outcome.kind === "local_error") {
            write({ id: job.id, ok: false, stop: "call_threw", step, model_call_ms: outcome.ms, error: outcome.error, ...identity });
            throw Object.assign(new Error("call_threw"), { stop: "call_threw" });
          }
          // No answer received: charge the ceiling of this request and log the failure.
          used += worst;
          round++;
          if (!write({
            id: job.id, type: "transport_failure", step, system: opts.system, attempt: attemptNo, retry: attemptNo > 1,
            reason: outcome.reason, status: outcome.status, error: outcome.error, model_call_ms: outcome.ms,
            charged_neurons: worst, used, retry_after_ms: NO_ANSWER_RETRY_DELAYS_MS[round - 1] ?? null, ...identity,
          })) throw Object.assign(new Error("write_failed"), { stop: "write_failed" });
        }
        if (res.status === 403) {
          write({ id: job.id, ok: false, stop: "edge_blocked", step, model_call_ms: callMs, status: res.status, raw, ...identity });
          throw Object.assign(new Error("edge_blocked"), { stop: "edge_blocked" });
        }
        const unusable = isUnusableAnswer(res.status, raw);
        const usage = raw && typeof raw === "object" ? (raw as { usage?: unknown }).usage : null;
        const normalized = normalizeUsage(usage);
        if (!normalized && !unusable) {
          write({ id: job.id, ok: false, stop: "usage_invalid", step, model_call_ms: callMs, status: res.status, raw, ...identity });
          throw Object.assign(new Error("usage_invalid"), { stop: "usage_invalid" });
        }
        // An unusable answer without usage is charged at the ceiling. More than the ceiling contradicts the reservation.
        const cost = normalized ? neuronsFor(model, normalized) : worst;
        used += cost;
        if (cost > worst) {
          write({ id: job.id, ok: false, stop: "usage_over_reserve", step, model_call_ms: callMs, status: res.status, raw, used, ...identity });
          throw Object.assign(new Error("usage_over_reserve"), { stop: "usage_over_reserve" });
        }
        const ok = unusable || gateCallSucceeded(job, res, raw);
        if (!write({ id: job.id, ok, kind: job.kind, step, model_call_ms: callMs, status: res.status, raw, ...(unusable ? { unusable_answer: gateError(raw) } : {}), used, ...identity })) {
          throw Object.assign(new Error("write_failed"), { stop: "write_failed" });
        }
        if (!ok) throw Object.assign(new Error("response_invalid"), { stop: res.status === 200 ? "response_invalid" : "call_failed" });
        ticketModelCalls.push({ step, job_id: job.id, duration_ms: callMs });
        if (used > DAILY_CAP) {
          const resume_after = nextResetIso(now());
          write({ stop: "quota_window", used, resume_after, next_id: null });
          write(dayBreak(now(), used, null, resume_after));
          throw Object.assign(new Error("quota_window"), { stop: "quota_window", resume_after });
        }
        // An empty string is not JSON, so every system records an unusable answer as INVALID.
        return unusable ? "" : String((raw as { output: string }).output);
      },
    };
    try {
      const output = await runSystem(opts.system, ticket, io);
      outputs.push(output);
      const modelTotalMs = sumDurations(ticketModelCalls.map((c) => c.duration_ms));
      const ticketTiming: TicketTimingSummary = {
        ticket_id: ticket.ticket_id,
        presearch_ms: preEntry?.search_ms ?? null,
        model_calls: ticketModelCalls,
        model_total_ms: modelTotalMs,
      };
      if (output.status === "INVALID") {
        if (!write({
          type: "structured_invalid",
          ticket_id: ticket.ticket_id,
          system: opts.system,
          status: "INVALID",
          presearch_sha256: presearchSha256,
          presearch_ms: ticketTiming.presearch_ms,
          model_calls_timing: ticketModelCalls,
          model_total_ms: modelTotalMs,
          raw: output.raw_model_output,
          output,
        })) {
          return { used, stopped: "write_failed", resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
        }
        if (opts.continueOnInvalid !== true) {
          return { used, stopped: "invalid_output", resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
        }
        perTicketTiming.push(ticketTiming);
        continue;
      }
      perTicketTiming.push(ticketTiming);
      if (!write({
        type: "structured_output",
        ticket_id: ticket.ticket_id,
        system: opts.system,
        presearch_sha256: presearchSha256,
        presearch_ms: ticketTiming.presearch_ms,
        model_calls_timing: ticketModelCalls,
        model_total_ms: modelTotalMs,
        output,
      })) {
        return { used, stopped: "write_failed", resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
      }
    } catch (err) {
      const stop = err && typeof err === "object" && "stop" in err ? String((err as { stop: string }).stop) : "call_failed";
      const resume_after = err && typeof err === "object" && "resume_after" in err ? String((err as { resume_after: string }).resume_after) : null;
      return { used, stopped: stop, resume_after, outputs, timing: emptyTiming(presearchTotalSearchMs) };
    }
  }
  return { used, stopped: null, resume_after: null, outputs, timing: emptyTiming(presearchTotalSearchMs) };
}

const arg = (name: string) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
if (process.argv[1] && /runner\.(ts|js|mjs)$/.test(process.argv[1])) {
  const usedRaw = arg("--used-neurons");
  const jobsPath = arg("--jobs"), outPath = arg("--out"), gateUrl = arg("--gate-url") ?? process.env.BENCH_GATE_URL, benchKey = process.env.BENCH_KEY;
  if (!jobsPath || !outPath || !gateUrl || !benchKey) { console.error("need --jobs --out --gate-url and BENCH_KEY"); process.exit(2); }
  const jobs = readFileSync(jobsPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Job);
  const result = await runSequential({ jobs, outPath, usedNeurons: usedRaw === undefined ? undefined : Number(usedRaw), gateUrl, benchKey, model: arg("--model") });
  console.log(JSON.stringify(result));
  process.exit(result.stopped ? 1 : 0);
}
