/**
 * Standalone one-pass pre-search script & library for Best Before benchmark.
 * Runs right after locking/opening the 40 tickets, before any model benchmark run:
 * 1. Searches each ticket sequentially, writing ONE JSON file with ticket, query,
 *    raw response, normalized candidates, and search duration.
 * 2. Only when all expected tickets succeed (e.g. 40/40) does it compute the SHA-256
 *    of the entire JSON file, write the manifest, and mark the JSON file read-only.
 * 3. Resuming after interruption only searches missing tickets; completed tickets are
 *    never searched again. Any unclear/failed outcome stops immediately and records it
 *    without auto-retrying.
 */
import { chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { ApprovedMemory } from "../../best-before-structured-agent/src/agent.ts";
import { KEY_HEADER } from "./gate.ts";

export const PRESEARCH_SCHEMA_VERSION = "best-before-presearch-v1";
export const PRESEARCH_MANIFEST_SCHEMA_VERSION = "best-before-presearch-manifest-v1";
export const PRESEARCH_SEED_SCHEMA_VERSION = "best-before-seed-v1" as const;

export interface PresearchSnapshotBinding {
  readonly seed_schema_version: typeof PRESEARCH_SEED_SCHEMA_VERSION;
  readonly expected_snapshot_sha256: string;
  readonly expected_provider_id_map_sha256: string;
  readonly memory_count: number;
}
export const DEFAULT_PRESEARCH_LIMIT = 5;
export const DEFAULT_PRESEARCH_TIMEOUT_MS = 30_000;

export interface PresearchTicket {
  ticket_id: string;
  text: string;
}

export interface SearchParameters {
  limit: number;
  [key: string]: unknown;
}

export interface PresearchEntry {
  ticket_id: string;
  query: string;
  query_sha256: string;
  http_status: number;
  raw_body: string;
  raw_sha256: string;
  normalized: ApprovedMemory[];
  normalized_sha256: string;
  search_ms: number;
  started_at: string;
  ended_at: string;
}

export interface InFlightRecord {
  ticket_id: string;
  query: string;
  query_sha256: string;
  started_at: string;
}

export interface UncertainRecord {
  ticket_id: string;
  query: string;
  query_sha256: string;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  error_kind: string;
  detail: string;
  http_status?: number;
  raw_body?: string;
}

export interface PresearchDocument {
  schema_version: typeof PRESEARCH_SCHEMA_VERSION;
  datapack_id: string;
  search_parameters: SearchParameters;
  expected_count: number;
  status: "IN_PROGRESS" | "STOPPED_UNCERTAIN" | "COMPLETE";
  stopped_reason: string | null;
  in_flight: InFlightRecord | null;
  uncertain_ticket_id: string | null;
  uncertain_record: UncertainRecord | null;
  total_search_ms: number;
  snapshot_binding?: PresearchSnapshotBinding | null;
  entries: PresearchEntry[];
}

export interface PresearchManifest {
  schema_version: typeof PRESEARCH_MANIFEST_SCHEMA_VERSION;
  presearch_file: string;
  presearch_sha256: string;
  ticket_count: number;
  ticket_ids: string[];
  datapack_id: string;
  search_parameters: SearchParameters;
  total_search_ms: number;
  locked_at: string;
  read_only: true;
  snapshot_binding?: PresearchSnapshotBinding | null;
}

export interface PresearchBinding {
  filePath: string;
  expectedSha256?: string;
  manifestPath?: string;
  expectedSnapshotBinding?: PresearchSnapshotBinding;
  requireSnapshotBinding?: boolean;
}

export interface SearchProviderRequest {
  ticket_id: string;
  query: string;
  requestBody: string;
  limit: number;
}

export interface SearchProviderResponse {
  httpStatus: number;
  rawBody: string;
}

export type SearchProvider = (req: SearchProviderRequest) => Promise<SearchProviderResponse>;

export interface FsErrorDetail {
  stage: "write_tmp" | "rename" | "chmod" | "stat";
  target_path: string;
  tmp_path: string | null;
  code: string | null;
  errno: number | null;
  syscall: string | null;
  message: string;
}

export interface PresearchFsOps {
  writeFileSync?: typeof writeFileSync;
  renameSync?: typeof renameSync;
  chmodSync?: typeof chmodSync;
  statSync?: typeof statSync;
}

export interface PresearchOpts {
  tickets: readonly PresearchTicket[];
  outPath: string;
  manifestPath: string;
  datapackId: string;
  searchParameters?: SearchParameters;
  provider?: SearchProvider;
  gateUrl?: string;
  benchKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  monotonicNow?: () => number;
  /** Optional test hook to stop cleanly after N completed entries (< tickets.length) to simulate mid-run interruption. */
  stopAfterCompletedCount?: number;
  /** Optional filesystem hook for bounded fault-injection tests (defaults to node:fs). */
  fsOps?: PresearchFsOps;
  /** Independently approved snapshot + provider-ID-map binding persisted in collection and manifest. */
  snapshotBinding?: PresearchSnapshotBinding;
  /** When true (always true on CLI and pinned launch paths), missing snapshotBinding fails closed before any side effect. */
  requireSnapshotBinding?: boolean;
}

export interface PresearchRunResult {
  complete: boolean;
  stopped: string | null;
  fileSha256: string | null;
  manifest: PresearchManifest | null;
  completedCount: number;
  expectedCount: number;
  newSearchCalls: number;
  totalSearchMs: number;
  /** Structured OS/filesystem error captured when stopped is write_failed or chmod_failed; null otherwise. */
  writeError?: FsErrorDetail | null;
}

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function sha256Utf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Canonical JSON with sorted object keys and preserved array order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map((item) => canonicalJson(item)).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}

/** Exact JSON request body for /bench/search without altering query UTF-8 bytes. */
export function serializeSearchRequestBody(query: string): string {
  return JSON.stringify({ query });
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isSha256Hex(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
}

function isApprovedMemory(item: unknown): item is ApprovedMemory {
  if (!isPlainObject(item)) return false;
  if (typeof item.memory_id !== "string" || item.memory_id.length === 0) return false;
  if (!Array.isArray(item.fix) || !item.fix.every((step) => typeof step === "string")) return false;
  return true;
}

/**
 * Strict raw search response decoder.
 * Valid empty hit list stays distinct from malformed, error, or datapack-mismatched responses.
 */
export function decodeSearchRawBytes(
  rawBody: string,
  httpStatus: number,
  expectedDatapackId: string,
): { ok: true; rows: unknown[] } | { ok: false; reason: string } {
  if (httpStatus === 403) {
    return { ok: false, reason: "edge_blocked" };
  }
  if (!Number.isInteger(httpStatus) || httpStatus < 200 || httpStatus >= 300) {
    return { ok: false, reason: "http_error" };
  }
  if (typeof rawBody !== "string" || rawBody.length === 0) {
    return { ok: false, reason: "empty_raw_body" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, reason: "response_not_object" };
  }
  if (parsed.error !== undefined && parsed.error !== null) {
    return { ok: false, reason: "provider_error" };
  }
  if (parsed.datapack_id !== undefined && parsed.datapack_id !== expectedDatapackId) {
    return { ok: false, reason: "datapack_mismatch" };
  }
  if (!("result" in parsed) || parsed.result === undefined || parsed.result === null) {
    return { ok: false, reason: "result_missing" };
  }
  const result = parsed.result;
  if (Array.isArray(result)) {
    return { ok: true, rows: result };
  }
  if (isPlainObject(result)) {
    if (result.isError === true) return { ok: false, reason: "tool_is_error" };
    if (Array.isArray(result.hits)) return { ok: true, rows: result.hits };
    if (Array.isArray(result.candidates)) return { ok: true, rows: result.candidates };
  }
  return { ok: false, reason: "unsupported_result_shape" };
}

/**
 * Candidate normalizer preserving provider rank up to limit.
 * Malformed rows cause rejection rather than silent dropping into [].
 */
export function normalizeCandidates(
  rows: unknown[],
  limit: number = DEFAULT_PRESEARCH_LIMIT,
): { ok: true; candidates: ApprovedMemory[] } | { ok: false; reason: string } {
  if (!Array.isArray(rows)) return { ok: false, reason: "rows_not_array" };
  if (!Number.isInteger(limit) || limit < 1) return { ok: false, reason: "invalid_limit" };
  const bounded = rows.slice(0, limit);
  const candidates: ApprovedMemory[] = [];
  for (const row of bounded) {
    if (!isPlainObject(row)) return { ok: false, reason: "malformed_candidate_row" };
    const candidate = "memory" in row && row.memory !== undefined ? row.memory : row;
    if (!isApprovedMemory(candidate)) return { ok: false, reason: "malformed_candidate_memory" };
    candidates.push(structuredClone(candidate));
  }
  return { ok: true, candidates };
}

/**
 * Make the completed data file read-only and confirm it: chmod must succeed AND the file
 * must no longer carry any write bit. Returns false if protection could not be established,
 * so no finalize path reports read_only success without having achieved it.
 */
let atomicWriteSeq = 0;

function formatFsError(
  stage: FsErrorDetail["stage"],
  targetPath: string,
  tmpPath: string | null,
  err: unknown,
): FsErrorDetail {
  const e = err as { code?: unknown; errno?: unknown; syscall?: unknown; message?: unknown } | null;
  return {
    stage,
    target_path: targetPath,
    tmp_path: tmpPath,
    code: typeof e?.code === "string" ? e.code : null,
    errno: typeof e?.errno === "number" ? e.errno : null,
    syscall: typeof e?.syscall === "string" ? e.syscall : null,
    message: typeof e?.message === "string" ? e.message : String(err),
  };
}

function protectReadOnly(
  filePath: string,
  fsOps?: PresearchFsOps,
): { ok: true } | { ok: false; error: FsErrorDetail } {
  const doChmod = fsOps?.chmodSync ?? chmodSync;
  const doStat = fsOps?.statSync ?? statSync;
  try {
    doChmod(filePath, 0o444);
  } catch (err) {
    return { ok: false, error: formatFsError("chmod", filePath, null, err) };
  }
  try {
    const mode = doStat(filePath).mode;
    if ((mode & 0o222) === 0) return { ok: true };
    return {
      ok: false,
      error: {
        stage: "stat",
        target_path: filePath,
        tmp_path: null,
        code: "MODE_STILL_WRITABLE",
        errno: null,
        syscall: "stat",
        message: `file mode 0o${(mode & 0o777).toString(8)} still has write bits set`,
      },
    };
  } catch (err) {
    return { ok: false, error: formatFsError("stat", filePath, null, err) };
  }
}

function writeJsonAtomic(
  filePath: string,
  payload: unknown,
  fsOps?: PresearchFsOps,
): { ok: true } | { ok: false; error: FsErrorDetail } {
  const doWrite = fsOps?.writeFileSync ?? writeFileSync;
  const doRename = fsOps?.renameSync ?? renameSync;
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${++atomicWriteSeq}`;
  try {
    doWrite(tmpPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  } catch (err) {
    return { ok: false, error: formatFsError("write_tmp", filePath, tmpPath, err) };
  }
  try {
    doRename(tmpPath, filePath);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: formatFsError("rename", filePath, tmpPath, err) };
  }
}

function validateEntry(entry: unknown): entry is PresearchEntry {
  if (!isPlainObject(entry)) return false;
  if (typeof entry.ticket_id !== "string" || !entry.ticket_id) return false;
  if (typeof entry.query !== "string") return false;
  if (entry.query_sha256 !== sha256Utf8(entry.query)) return false;
  if (!Number.isInteger(entry.http_status)) return false;
  if (typeof entry.raw_body !== "string") return false;
  if (entry.raw_sha256 !== sha256Utf8(entry.raw_body)) return false;
  if (!Array.isArray(entry.normalized)) return false;
  if (!entry.normalized.every((m) => isApprovedMemory(m))) return false;
  if (entry.normalized_sha256 !== sha256Utf8(canonicalJson(entry.normalized))) return false;
  if (typeof entry.search_ms !== "number" || !Number.isFinite(entry.search_ms) || entry.search_ms < 0) return false;
  if (typeof entry.started_at !== "string" || typeof entry.ended_at !== "string") return false;
  return true;
}

function createGateSearchProvider(
  gateUrl: string,
  benchKey: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): SearchProvider {
  const endpoint = gateUrl.replace(/\/$/, "") + "/bench/search";
  return async (req) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const aborted = new Promise<never>((_, reject) => {
      const fail = () => reject(ac.signal.reason ?? new Error("deadline_exceeded"));
      if (ac.signal.aborted) fail();
      else ac.signal.addEventListener("abort", fail, { once: true });
    });
    try {
      const res = await Promise.race([
        fetchImpl(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", [KEY_HEADER]: benchKey },
          body: req.requestBody,
          signal: ac.signal,
        }),
        aborted,
      ]);
      const rawBody = await Promise.race([res.text(), aborted]);
      return { httpStatus: res.status, rawBody };
    } finally {
      clearTimeout(timer);
    }
  };
}

export function validatePresearchSnapshotBinding(
  binding: unknown,
): { ok: true; binding: PresearchSnapshotBinding } | { ok: false; stop: string; detail: string } {
  if (binding === undefined || binding === null) {
    return {
      ok: false,
      stop: "snapshot_binding_required",
      detail: "independent approved snapshotBinding is required",
    };
  }
  if (
    !isPlainObject(binding)
    || binding.seed_schema_version !== PRESEARCH_SEED_SCHEMA_VERSION
    || !isSha256Hex(binding.expected_snapshot_sha256)
    || !isSha256Hex(binding.expected_provider_id_map_sha256)
    || !Number.isInteger(binding.memory_count)
    || (binding.memory_count as number) < 0
  ) {
    return {
      ok: false,
      stop: "invalid_snapshot_binding",
      detail: "snapshot_binding must contain valid seed_schema_version, expected_snapshot_sha256, expected_provider_id_map_sha256, and non-negative integer memory_count",
    };
  }
  return {
    ok: true,
    binding: Object.freeze({
      seed_schema_version: PRESEARCH_SEED_SCHEMA_VERSION,
      expected_snapshot_sha256: binding.expected_snapshot_sha256,
      expected_provider_id_map_sha256: binding.expected_provider_id_map_sha256,
      memory_count: binding.memory_count as number,
    }),
  };
}

export function compareSnapshotBindings(
  actual: unknown,
  expected: PresearchSnapshotBinding,
  prefix: "presearch" | "presearch_manifest",
): { ok: true; binding: PresearchSnapshotBinding } | { ok: false; stop: string; detail: string } {
  if (actual === undefined || actual === null) {
    return {
      ok: false,
      stop: `${prefix}_snapshot_binding_missing`,
      detail: `${prefix} lacks independent snapshot_binding commitment`,
    };
  }
  const checked = validatePresearchSnapshotBinding(actual);
  if (!checked.ok) {
    return {
      ok: false,
      stop: `${prefix}_snapshot_binding_invalid`,
      detail: `${prefix} snapshot_binding invalid: ${checked.detail}`,
    };
  }
  const got = checked.binding;
  const snapshotMatches =
    got.seed_schema_version === expected.seed_schema_version
    && got.expected_snapshot_sha256 === expected.expected_snapshot_sha256
    && got.memory_count === expected.memory_count;
  const providerMapMatches = got.expected_provider_id_map_sha256 === expected.expected_provider_id_map_sha256;

  if (snapshotMatches && !providerMapMatches) {
    return {
      ok: false,
      stop: `${prefix}_provider_id_map_mismatch`,
      detail: `${prefix} provider_id_map_sha256 mismatch: expected ${expected.expected_provider_id_map_sha256}, got ${got.expected_provider_id_map_sha256}`,
    };
  }
  if (!snapshotMatches || !providerMapMatches) {
    return {
      ok: false,
      stop: `${prefix}_snapshot_binding_mismatch`,
      detail: `${prefix} snapshot_binding mismatch: expected snapshot=${expected.expected_snapshot_sha256} map=${expected.expected_provider_id_map_sha256}, got snapshot=${got.expected_snapshot_sha256} map=${got.expected_provider_id_map_sha256}`,
    };
  }
  return { ok: true, binding: got };
}

export function verifyAdaptedEntrySnapshotBinding(
  entry: PresearchEntry,
  expected: PresearchSnapshotBinding,
): { ok: true } | { ok: false; stop: string; detail: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(entry.raw_body);
  } catch {
    return {
      ok: false,
      stop: "presearch_entry_snapshot_binding_missing",
      detail: `entry ${entry.ticket_id} raw_body is not valid JSON`,
    };
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.provenance) || parsed.provenance.adapted_envelope !== true) {
    return {
      ok: false,
      stop: "presearch_entry_snapshot_binding_missing",
      detail: `entry ${entry.ticket_id} is not a pinned adapted envelope`,
    };
  }
  const prov = parsed.provenance;
  if (
    prov.seed_schema_version === undefined
    || prov.seed_snapshot_sha256 === undefined
    || prov.provider_id_map_sha256 === undefined
    || prov.snapshot_memory_count === undefined
    || prov.seed_schema_version === null
    || prov.seed_snapshot_sha256 === null
    || prov.provider_id_map_sha256 === null
    || prov.snapshot_memory_count === null
  ) {
    return {
      ok: false,
      stop: "presearch_entry_snapshot_binding_missing",
      detail: `entry ${entry.ticket_id} adapted provenance lacks snapshot or provider_id_map binding fields`,
    };
  }
  if (
    prov.seed_schema_version !== PRESEARCH_SEED_SCHEMA_VERSION
    || !isSha256Hex(prov.seed_snapshot_sha256)
    || !isSha256Hex(prov.provider_id_map_sha256)
    || !Number.isInteger(prov.snapshot_memory_count)
    || (prov.snapshot_memory_count as number) < 0
  ) {
    return {
      ok: false,
      stop: "presearch_entry_snapshot_binding_invalid",
      detail: `entry ${entry.ticket_id} adapted provenance has invalid snapshot binding fields`,
    };
  }
  const snapshotMatches =
    prov.seed_schema_version === expected.seed_schema_version
    && prov.seed_snapshot_sha256 === expected.expected_snapshot_sha256
    && prov.snapshot_memory_count === expected.memory_count;
  const providerMapMatches = prov.provider_id_map_sha256 === expected.expected_provider_id_map_sha256;

  if (snapshotMatches && !providerMapMatches) {
    return {
      ok: false,
      stop: "presearch_entry_provider_id_map_mismatch",
      detail: `entry ${entry.ticket_id} provider_id_map_sha256 mismatch: expected ${expected.expected_provider_id_map_sha256}, got ${prov.provider_id_map_sha256}`,
    };
  }
  if (!snapshotMatches || !providerMapMatches) {
    return {
      ok: false,
      stop: "presearch_entry_snapshot_binding_mismatch",
      detail: `entry ${entry.ticket_id} snapshot binding mismatch: expected snapshot=${expected.expected_snapshot_sha256} map=${expected.expected_provider_id_map_sha256}, got snapshot=${prov.seed_snapshot_sha256} map=${prov.provider_id_map_sha256}`,
    };
  }
  return { ok: true };
}

/**
 * Runs one-pass sequential pre-search over tickets, writing one JSON file and locking
 * it with a SHA-256 manifest + read-only mode only once all expected tickets succeed.
 */
export async function runPresearch(opts: PresearchOpts): Promise<PresearchRunResult> {
  const tickets = opts.tickets;
  if (!Array.isArray(tickets) || tickets.length === 0) {
    return {
      complete: false, stopped: "invalid_ticket_list", fileSha256: null, manifest: null,
      completedCount: 0, expectedCount: 0, newSearchCalls: 0, totalSearchMs: 0,
    };
  }
  const ticketMap = new Map<string, PresearchTicket>();
  for (const t of tickets) {
    if (!t || typeof t.ticket_id !== "string" || !t.ticket_id || typeof t.text !== "string" || ticketMap.has(t.ticket_id)) {
      return {
        complete: false, stopped: "invalid_ticket_list", fileSha256: null, manifest: null,
        completedCount: 0, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: 0,
      };
    }
    ticketMap.set(t.ticket_id, t);
  }

  const searchParameters: SearchParameters = { limit: DEFAULT_PRESEARCH_LIMIT, ...(opts.searchParameters ?? {}) };
  const limit = searchParameters.limit;
  if (!Number.isInteger(limit) || limit < 1) {
    return {
      complete: false, stopped: "invalid_search_parameters", fileSha256: null, manifest: null,
      completedCount: 0, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: 0,
    };
  }

  let expectedSnapshotBinding: PresearchSnapshotBinding | null = null;
  if (opts.requireSnapshotBinding && opts.snapshotBinding === undefined) {
    return {
      complete: false, stopped: "snapshot_binding_required", fileSha256: null, manifest: null,
      completedCount: 0, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: 0,
    };
  }
  if (opts.snapshotBinding !== undefined) {
    const checkedBinding = validatePresearchSnapshotBinding(opts.snapshotBinding);
    if (!checkedBinding.ok) {
      return {
        complete: false, stopped: checkedBinding.stop, fileSha256: null, manifest: null,
        completedCount: 0, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: 0,
      };
    }
    expectedSnapshotBinding = checkedBinding.binding;
  }

  const now = opts.now ?? (() => Date.now());
  const monoNow = opts.monotonicNow ?? (() => performance.now());
  const timeoutMs = opts.timeoutMs ?? DEFAULT_PRESEARCH_TIMEOUT_MS;

  let doc: PresearchDocument;
  if (existsSync(opts.outPath)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(opts.outPath, "utf8"));
    } catch {
      return {
        complete: false, stopped: "presearch_file_unreadable", fileSha256: null, manifest: null,
        completedCount: 0, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: 0,
      };
    }
    if (!isPlainObject(parsed) || parsed.schema_version !== PRESEARCH_SCHEMA_VERSION || !Array.isArray(parsed.entries)) {
      return {
        complete: false, stopped: "presearch_file_unreadable", fileSha256: null, manifest: null,
        completedCount: 0, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: 0,
      };
    }
    doc = parsed as unknown as PresearchDocument;

    if (
      doc.datapack_id !== opts.datapackId
      || doc.expected_count !== tickets.length
      || canonicalJson(doc.search_parameters) !== canonicalJson(searchParameters)
    ) {
      return {
        complete: false, stopped: "presearch_identity_mismatch", fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms ?? 0,
      };
    }

    if (doc.status === "STOPPED_UNCERTAIN" || doc.uncertain_record !== null || doc.in_flight !== null) {
      return {
        complete: false, stopped: "uncertain_previous_outcome", fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms ?? 0,
      };
    }

    const seen = new Set<string>();
    for (const entry of doc.entries) {
      if (!validateEntry(entry) || seen.has(entry.ticket_id)) {
        return {
          complete: false, stopped: "presearch_integrity_error", fileSha256: null, manifest: null,
          completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms ?? 0,
        };
      }
      const expectedTicket = ticketMap.get(entry.ticket_id);
      if (!expectedTicket || expectedTicket.text !== entry.query) {
        return {
          complete: false, stopped: "presearch_identity_mismatch", fileSha256: null, manifest: null,
          completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms ?? 0,
        };
      }
      seen.add(entry.ticket_id);
    }

    let docVerifiedBinding: PresearchSnapshotBinding | null = null;
    if (expectedSnapshotBinding !== null) {
      const docCmp = compareSnapshotBindings(doc.snapshot_binding, expectedSnapshotBinding, "presearch");
      if (!docCmp.ok) {
        return {
          complete: false, stopped: docCmp.stop, fileSha256: null, manifest: null,
          completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms ?? 0,
        };
      }
      docVerifiedBinding = docCmp.binding;
      for (const entry of doc.entries) {
        const entryCheck = verifyAdaptedEntrySnapshotBinding(entry, expectedSnapshotBinding);
        if (!entryCheck.ok) {
          return {
            complete: false, stopped: entryCheck.stop, fileSha256: null, manifest: null,
            completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms ?? 0,
          };
        }
      }
    } else if (doc.snapshot_binding !== undefined && doc.snapshot_binding !== null) {
      const checkedDocBinding = validatePresearchSnapshotBinding(doc.snapshot_binding);
      if (!checkedDocBinding.ok) {
        return {
          complete: false, stopped: "presearch_snapshot_binding_invalid", fileSha256: null, manifest: null,
          completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms ?? 0,
        };
      }
      docVerifiedBinding = checkedDocBinding.binding;
      for (const entry of doc.entries) {
        const entryCheck = verifyAdaptedEntrySnapshotBinding(entry, docVerifiedBinding);
        if (!entryCheck.ok) {
          return {
            complete: false, stopped: entryCheck.stop, fileSha256: null, manifest: null,
            completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms ?? 0,
          };
        }
      }
    }

    if (doc.status === "COMPLETE" && doc.entries.length === tickets.length) {
      const fileSha256 = sha256Bytes(readFileSync(opts.outPath));
      if (existsSync(opts.manifestPath)) {
        let existingManifest: unknown;
        try { existingManifest = JSON.parse(readFileSync(opts.manifestPath, "utf8")); }
        catch {
          return {
            complete: false, stopped: "presearch_manifest_invalid", fileSha256: null, manifest: null,
            completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms,
          };
        }
        if (!isPlainObject(existingManifest) || existingManifest.presearch_sha256 !== fileSha256) {
          return {
            complete: false, stopped: "presearch_manifest_mismatch", fileSha256: null, manifest: null,
            completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms,
          };
        }
        const manifestExpectedBinding = expectedSnapshotBinding ?? docVerifiedBinding;
        if (manifestExpectedBinding !== null) {
          const manCmp = compareSnapshotBindings(existingManifest.snapshot_binding, manifestExpectedBinding, "presearch_manifest");
          if (!manCmp.ok) {
            return {
              complete: false, stopped: manCmp.stop, fileSha256: null, manifest: null,
              completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms,
            };
          }
        }
        return {
          complete: true, stopped: null, fileSha256, manifest: existingManifest as unknown as PresearchManifest,
          completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms,
        };
      }
      const roRes = protectReadOnly(opts.outPath, opts.fsOps);
      if (!roRes.ok) {
        return {
          complete: false, stopped: "chmod_failed", fileSha256: null, manifest: null,
          completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms,
          writeError: roRes.error,
        };
      }
      const effectiveBinding = expectedSnapshotBinding ?? docVerifiedBinding;
      const manifest: PresearchManifest = {
        schema_version: PRESEARCH_MANIFEST_SCHEMA_VERSION,
        presearch_file: basename(opts.outPath),
        presearch_sha256: fileSha256,
        ticket_count: tickets.length,
        ticket_ids: tickets.map((t) => t.ticket_id),
        datapack_id: opts.datapackId,
        search_parameters: searchParameters,
        total_search_ms: doc.total_search_ms,
        locked_at: new Date(now()).toISOString(),
        read_only: true,
        ...(effectiveBinding ? { snapshot_binding: effectiveBinding } : {}),
      };
      const manifestWrite = writeJsonAtomic(opts.manifestPath, manifest, opts.fsOps);
      if (!manifestWrite.ok) {
        return {
          complete: false, stopped: "write_failed", fileSha256: null, manifest: null,
          completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms,
          writeError: manifestWrite.error,
        };
      }
      return {
        complete: true, stopped: null, fileSha256, manifest,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms,
      };
    }

    // The manifest is written only after the data file is COMPLETE. A manifest beside an unfinished
    // data file therefore belongs to another collection (or data was replaced): stop before any
    // search or write and leave both files untouched.
    if (existsSync(opts.manifestPath)) {
      return {
        complete: false, stopped: "presearch_manifest_conflict", fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: doc.total_search_ms ?? 0,
      };
    }
  } else {
    // No data file. A surviving manifest is evidence of an earlier completed run whose data
    // was lost: stop before any search and keep that manifest untouched. A new collection
    // must use an explicitly new outPath/manifestPath.
    if (existsSync(opts.manifestPath)) {
      return {
        complete: false, stopped: "presearch_data_missing", fileSha256: null, manifest: null,
        completedCount: 0, expectedCount: tickets.length, newSearchCalls: 0, totalSearchMs: 0,
      };
    }
    doc = {
      schema_version: PRESEARCH_SCHEMA_VERSION,
      datapack_id: opts.datapackId,
      search_parameters: searchParameters,
      expected_count: tickets.length,
      status: "IN_PROGRESS",
      stopped_reason: null,
      in_flight: null,
      uncertain_ticket_id: null,
      uncertain_record: null,
      total_search_ms: 0,
      ...(expectedSnapshotBinding ? { snapshot_binding: expectedSnapshotBinding } : {}),
      entries: [],
    };
  }

  const provider: SearchProvider | null = opts.provider
    ?? (opts.gateUrl && opts.benchKey
      ? createGateSearchProvider(opts.gateUrl, opts.benchKey, opts.fetch ?? fetch, timeoutMs)
      : null);

  const completedIds = new Set(doc.entries.map((e) => e.ticket_id));
  let newSearchCalls = 0;

  for (const ticket of tickets) {
    if (completedIds.has(ticket.ticket_id)) continue;
    if (!provider) {
      return {
        complete: false, stopped: "search_provider_missing", fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
      };
    }

    const query = ticket.text;
    const querySha = sha256Utf8(query);
    const requestBody = serializeSearchRequestBody(query);
    const startedAt = new Date(now()).toISOString();

    doc.status = "IN_PROGRESS";
    doc.in_flight = { ticket_id: ticket.ticket_id, query, query_sha256: querySha, started_at: startedAt };
    const inFlightWrite = writeJsonAtomic(opts.outPath, doc, opts.fsOps);
    if (!inFlightWrite.ok) {
      return {
        complete: false, stopped: "write_failed", fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
        writeError: inFlightWrite.error,
      };
    }

    const t0 = monoNow();
    newSearchCalls++;
    let resp: SearchProviderResponse;
    try {
      resp = await provider({ ticket_id: ticket.ticket_id, query, requestBody, limit });
    } catch (err) {
      const durationMs = Math.max(0, monoNow() - t0);
      doc.status = "STOPPED_UNCERTAIN";
      doc.stopped_reason = "search_call_threw";
      doc.in_flight = null;
      doc.uncertain_ticket_id = ticket.ticket_id;
      doc.uncertain_record = {
        ticket_id: ticket.ticket_id,
        query,
        query_sha256: querySha,
        started_at: startedAt,
        ended_at: new Date(now()).toISOString(),
        duration_ms: durationMs,
        error_kind: "search_call_threw",
        detail: String(err),
      };
      writeJsonAtomic(opts.outPath, doc, opts.fsOps);
      return {
        complete: false, stopped: "search_call_threw", fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
      };
    }

    const searchMs = Math.max(0, monoNow() - t0);
    const endedAt = new Date(now()).toISOString();

    const decoded = decodeSearchRawBytes(resp.rawBody, resp.httpStatus, opts.datapackId);
    if (!decoded.ok) {
      doc.status = "STOPPED_UNCERTAIN";
      doc.stopped_reason = decoded.reason;
      doc.in_flight = null;
      doc.uncertain_ticket_id = ticket.ticket_id;
      doc.uncertain_record = {
        ticket_id: ticket.ticket_id,
        query,
        query_sha256: querySha,
        started_at: startedAt,
        ended_at: endedAt,
        duration_ms: searchMs,
        http_status: resp.httpStatus,
        raw_body: resp.rawBody,
        error_kind: decoded.reason,
        detail: decoded.reason,
      };
      writeJsonAtomic(opts.outPath, doc, opts.fsOps);
      return {
        complete: false, stopped: decoded.reason, fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
      };
    }

    const normalized = normalizeCandidates(decoded.rows, limit);
    if (!normalized.ok) {
      doc.status = "STOPPED_UNCERTAIN";
      doc.stopped_reason = normalized.reason;
      doc.in_flight = null;
      doc.uncertain_ticket_id = ticket.ticket_id;
      doc.uncertain_record = {
        ticket_id: ticket.ticket_id,
        query,
        query_sha256: querySha,
        started_at: startedAt,
        ended_at: endedAt,
        duration_ms: searchMs,
        http_status: resp.httpStatus,
        raw_body: resp.rawBody,
        error_kind: normalized.reason,
        detail: normalized.reason,
      };
      writeJsonAtomic(opts.outPath, doc, opts.fsOps);
      return {
        complete: false, stopped: normalized.reason, fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
      };
    }

    const entry: PresearchEntry = {
      ticket_id: ticket.ticket_id,
      query,
      query_sha256: querySha,
      http_status: resp.httpStatus,
      raw_body: resp.rawBody,
      raw_sha256: sha256Utf8(resp.rawBody),
      normalized: normalized.candidates,
      normalized_sha256: sha256Utf8(canonicalJson(normalized.candidates)),
      search_ms: searchMs,
      started_at: startedAt,
      ended_at: endedAt,
    };
    if (expectedSnapshotBinding !== null) {
      const entryBindingCheck = verifyAdaptedEntrySnapshotBinding(entry, expectedSnapshotBinding);
      if (!entryBindingCheck.ok) {
        doc.status = "STOPPED_UNCERTAIN";
        doc.stopped_reason = entryBindingCheck.stop;
        doc.in_flight = null;
        doc.uncertain_ticket_id = ticket.ticket_id;
        doc.uncertain_record = {
          ticket_id: ticket.ticket_id,
          query,
          query_sha256: querySha,
          started_at: startedAt,
          ended_at: endedAt,
          duration_ms: searchMs,
          http_status: resp.httpStatus,
          raw_body: resp.rawBody,
          error_kind: entryBindingCheck.stop,
          detail: entryBindingCheck.detail,
        };
        writeJsonAtomic(opts.outPath, doc, opts.fsOps);
        return {
          complete: false, stopped: entryBindingCheck.stop, fileSha256: null, manifest: null,
          completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
        };
      }
    }
    doc.entries.push(entry);
    doc.in_flight = null;
    doc.total_search_ms = doc.entries.reduce((sum, e) => sum + e.search_ms, 0);
    completedIds.add(ticket.ticket_id);

    const entryWrite = writeJsonAtomic(opts.outPath, doc, opts.fsOps);
    if (!entryWrite.ok) {
      return {
        complete: false, stopped: "write_failed", fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
        writeError: entryWrite.error,
      };
    }

    if (
      opts.stopAfterCompletedCount !== undefined
      && doc.entries.length >= opts.stopAfterCompletedCount
      && doc.entries.length < tickets.length
    ) {
      return {
        complete: false, stopped: "interrupted_partial", fileSha256: null, manifest: null,
        completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
      };
    }
  }

  // Finalize only when all expected tickets are complete.
  if (doc.entries.length !== tickets.length) {
    return {
      complete: false, stopped: "presearch_incomplete", fileSha256: null, manifest: null,
      completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
    };
  }

  const byId = new Map(doc.entries.map((e) => [e.ticket_id, e]));
  doc.entries = tickets.map((t) => byId.get(t.ticket_id)!);
  doc.status = "COMPLETE";
  doc.stopped_reason = null;
  doc.in_flight = null;
  doc.uncertain_ticket_id = null;
  doc.uncertain_record = null;
  doc.total_search_ms = doc.entries.reduce((sum, e) => sum + e.search_ms, 0);

  const completeWrite = writeJsonAtomic(opts.outPath, doc, opts.fsOps);
  if (!completeWrite.ok) {
    return {
      complete: false, stopped: "write_failed", fileSha256: null, manifest: null,
      completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
      writeError: completeWrite.error,
    };
  }

  const fileSha256 = sha256Bytes(readFileSync(opts.outPath));
  const finalRo = protectReadOnly(opts.outPath, opts.fsOps);
  if (!finalRo.ok) {
    return {
      complete: false, stopped: "chmod_failed", fileSha256: null, manifest: null,
      completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
      writeError: finalRo.error,
    };
  }

  const finalBinding = expectedSnapshotBinding ?? doc.snapshot_binding ?? null;
  const manifest: PresearchManifest = {
    schema_version: PRESEARCH_MANIFEST_SCHEMA_VERSION,
    presearch_file: basename(opts.outPath),
    presearch_sha256: fileSha256,
    ticket_count: tickets.length,
    ticket_ids: tickets.map((t) => t.ticket_id),
    datapack_id: opts.datapackId,
    search_parameters: searchParameters,
    total_search_ms: doc.total_search_ms,
    locked_at: new Date(now()).toISOString(),
    read_only: true,
    ...(finalBinding ? { snapshot_binding: finalBinding } : {}),
  };

  const finalManifestWrite = writeJsonAtomic(opts.manifestPath, manifest, opts.fsOps);
  if (!finalManifestWrite.ok) {
    return {
      complete: false, stopped: "write_failed", fileSha256: null, manifest: null,
      completedCount: doc.entries.length, expectedCount: tickets.length, newSearchCalls, totalSearchMs: doc.total_search_ms,
      writeError: finalManifestWrite.error,
    };
  }

  return {
    complete: true,
    stopped: null,
    fileSha256,
    manifest,
    completedCount: doc.entries.length,
    expectedCount: tickets.length,
    newSearchCalls,
    totalSearchMs: doc.total_search_ms,
    writeError: null,
  };
}

export type VerifyPresearchResult =
  | {
    ok: true;
    fileSha256: string;
    doc: PresearchDocument;
    byTicketId: Map<string, PresearchEntry>;
    totalSearchMs: number;
  }
  | {
    ok: false;
    stop: string;
    detail: string;
  };

/**
 * Recomputes SHA-256 of the entire pre-search JSON file and verifies completeness,
 * internal entry hashes, and ticket coverage. Called by the runner on every start and resume.
 */
export function loadAndVerifyPresearch(
  binding: PresearchBinding,
  tickets: readonly PresearchTicket[],
  requireTickets: boolean,
): VerifyPresearchResult {
  if (!binding || typeof binding.filePath !== "string" || !binding.filePath) {
    return { ok: false, stop: "presearch_missing", detail: "presearch filePath missing" };
  }
  let expectedSnapshotBinding: PresearchSnapshotBinding | null = null;
  if (binding.requireSnapshotBinding && binding.expectedSnapshotBinding === undefined) {
    return {
      ok: false,
      stop: "snapshot_binding_required",
      detail: "independent approved expectedSnapshotBinding is required",
    };
  }
  if (binding.expectedSnapshotBinding !== undefined) {
    const checkedBinding = validatePresearchSnapshotBinding(binding.expectedSnapshotBinding);
    if (!checkedBinding.ok) {
      return { ok: false, stop: checkedBinding.stop, detail: checkedBinding.detail };
    }
    expectedSnapshotBinding = checkedBinding.binding;
  }
  if (!existsSync(binding.filePath)) {
    return { ok: false, stop: "presearch_missing", detail: "presearch file does not exist" };
  }

  let expectedSha = binding.expectedSha256;
  let loadedManifest: Record<string, unknown> | null = null;
  if (binding.manifestPath !== undefined) {
    if (!existsSync(binding.manifestPath)) {
      return { ok: false, stop: "presearch_manifest_invalid", detail: "manifest file does not exist" };
    }
    let manifestObj: unknown;
    try {
      manifestObj = JSON.parse(readFileSync(binding.manifestPath, "utf8"));
    } catch {
      return { ok: false, stop: "presearch_manifest_invalid", detail: "manifest JSON unreadable" };
    }
    if (
      !isPlainObject(manifestObj)
      || manifestObj.schema_version !== PRESEARCH_MANIFEST_SCHEMA_VERSION
      || !isSha256Hex(manifestObj.presearch_sha256)
    ) {
      return { ok: false, stop: "presearch_manifest_invalid", detail: "manifest missing valid presearch_sha256" };
    }
    if (expectedSha !== undefined && expectedSha !== manifestObj.presearch_sha256) {
      return { ok: false, stop: "presearch_sha256_mismatch", detail: "expectedSha256 disagrees with manifest" };
    }
    if (expectedSnapshotBinding !== null) {
      const manCmp = compareSnapshotBindings(manifestObj.snapshot_binding, expectedSnapshotBinding, "presearch_manifest");
      if (!manCmp.ok) {
        return { ok: false, stop: manCmp.stop, detail: manCmp.detail };
      }
    }
    loadedManifest = manifestObj;
    expectedSha = manifestObj.presearch_sha256;
  }

  if (!isSha256Hex(expectedSha)) {
    return { ok: false, stop: "presearch_sha256_missing", detail: "no valid expected SHA-256 provided" };
  }

  let rawBytes: Uint8Array;
  try {
    rawBytes = readFileSync(binding.filePath);
  } catch {
    return { ok: false, stop: "presearch_unreadable", detail: "failed to read presearch file" };
  }

  const actualSha = sha256Bytes(rawBytes);
  if (actualSha !== expectedSha) {
    return { ok: false, stop: "presearch_sha256_mismatch", detail: `expected ${expectedSha}, got ${actualSha}` };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBytes));
  } catch {
    return { ok: false, stop: "presearch_unreadable", detail: "presearch file is not valid UTF-8 JSON" };
  }

  if (!isPlainObject(parsed) || parsed.schema_version !== PRESEARCH_SCHEMA_VERSION || !Array.isArray(parsed.entries)) {
    return { ok: false, stop: "presearch_unreadable", detail: "presearch schema invalid" };
  }

  const doc = parsed as unknown as PresearchDocument;
  if (
    doc.status !== "COMPLETE"
    || doc.in_flight !== null
    || doc.uncertain_record !== null
    || !Number.isInteger(doc.expected_count)
    || doc.expected_count < 1
    || doc.entries.length !== doc.expected_count
  ) {
    return { ok: false, stop: "presearch_incomplete", detail: "presearch document is not COMPLETE with all expected entries" };
  }

  const byTicketId = new Map<string, PresearchEntry>();
  for (const entry of doc.entries) {
    if (!validateEntry(entry) || byTicketId.has(entry.ticket_id)) {
      return { ok: false, stop: "presearch_integrity_error", detail: "invalid or duplicate presearch entry" };
    }
    byTicketId.set(entry.ticket_id, entry);
  }

  if (requireTickets) {
    for (const ticket of tickets) {
      const entry = byTicketId.get(ticket.ticket_id);
      if (!entry || entry.query !== ticket.text) {
        return { ok: false, stop: "presearch_ticket_mismatch", detail: `missing or mismatched presearch entry for ${ticket.ticket_id}` };
      }
    }
  }

  if (expectedSnapshotBinding !== null) {
    const docCmp = compareSnapshotBindings(doc.snapshot_binding, expectedSnapshotBinding, "presearch");
    if (!docCmp.ok) {
      return { ok: false, stop: docCmp.stop, detail: docCmp.detail };
    }
    for (const entry of doc.entries) {
      const entryCmp = verifyAdaptedEntrySnapshotBinding(entry, expectedSnapshotBinding);
      if (!entryCmp.ok) {
        return { ok: false, stop: entryCmp.stop, detail: entryCmp.detail };
      }
    }
  } else if (doc.snapshot_binding !== undefined && doc.snapshot_binding !== null) {
    const checkedDocBinding = validatePresearchSnapshotBinding(doc.snapshot_binding);
    if (!checkedDocBinding.ok) {
      return { ok: false, stop: "presearch_snapshot_binding_invalid", detail: checkedDocBinding.detail };
    }
    if (loadedManifest !== null) {
      const manCmp = compareSnapshotBindings(loadedManifest.snapshot_binding, checkedDocBinding.binding, "presearch_manifest");
      if (!manCmp.ok) {
        return { ok: false, stop: manCmp.stop, detail: manCmp.detail };
      }
    }
    for (const entry of doc.entries) {
      const entryCmp = verifyAdaptedEntrySnapshotBinding(entry, checkedDocBinding.binding);
      if (!entryCmp.ok) {
        return { ok: false, stop: entryCmp.stop, detail: entryCmp.detail };
      }
    }
  }

  return {
    ok: true,
    fileSha256: actualSha,
    doc,
    byTicketId,
    totalSearchMs: doc.total_search_ms,
  };
}

const cliArg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

if (process.argv[1] && /presearch\.(ts|js|mjs)$/.test(process.argv[1])) {
  void Promise.resolve().then(async () => {
  const ticketsPath = cliArg("--tickets");
  const outPath = cliArg("--out");
  const manifestPath = cliArg("--manifest");
  const datapackId = cliArg("--datapack-id");
  const snapshotPath = cliArg("--snapshot");
  const snapshotBindingPath = cliArg("--snapshot-binding");
  const provenancePath = cliArg("--provenance");
  const gateUrl = cliArg("--gate-url") ?? process.env.BENCH_GATE_URL;
  const benchKey = process.env.BENCH_KEY;
  if (
    !ticketsPath
    || !outPath
    || !manifestPath
    || !datapackId
    || !snapshotPath
    || !snapshotBindingPath
    || !provenancePath
    || !gateUrl
    || !benchKey
  ) {
    console.error(
      "need --tickets --out --manifest --datapack-id --snapshot --snapshot-binding --provenance --gate-url and BENCH_KEY",
    );
    process.exit(2);
  }
  const adapter = await import("./meko_seed_adapter.ts");
  const loadedBinding = adapter.loadSnapshotPlanBinding(snapshotBindingPath);
  if (!loadedBinding.ok) {
    console.error(`snapshot binding failed: ${loadedBinding.reason} (${loadedBinding.detail})`);
    process.exit(2);
  }
  const loadedSnapshot = adapter.loadSeedSnapshot(snapshotPath);
  if (!loadedSnapshot.ok) {
    console.error(`snapshot load failed: ${loadedSnapshot.reason} (${loadedSnapshot.detail})`);
    process.exit(2);
  }
  const preflight = adapter.preflightPinnedSnapshot({
    snapshot: loadedSnapshot.snapshot,
    expectedBinding: loadedBinding.binding,
  });
  if (!preflight.ok) {
    console.error(`snapshot preflight failed: ${preflight.reason} (${preflight.detail})`);
    process.exit(2);
  }
  const rawTickets = readFileSync(ticketsPath, "utf8").trim();
  const tickets: PresearchTicket[] = rawTickets.startsWith("[")
    ? JSON.parse(rawTickets) as PresearchTicket[]
    : rawTickets.split("\n").filter(Boolean).map((line) => JSON.parse(line) as PresearchTicket);
  const upstream = createGateSearchProvider(gateUrl, benchKey, fetch, DEFAULT_PRESEARCH_TIMEOUT_MS);
  const provider = adapter.createAdaptedPresearchProvider({
    upstream,
    expectedDatapackId: datapackId,
    snapshot: loadedSnapshot.snapshot,
    expectedBinding: preflight.binding,
    provenancePath,
  });
  const result = await runPresearch({
    tickets,
    outPath,
    manifestPath,
    datapackId,
    provider,
    snapshotBinding: preflight.binding,
    requireSnapshotBinding: true,
  });
  console.log(JSON.stringify(result));
  process.exit(result.complete ? 0 : 1);
  }).catch((err) => {
    console.error(String(err));
    process.exit(1);
  });
}
