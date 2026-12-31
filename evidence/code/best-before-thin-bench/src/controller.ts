/**
 * Trusted benchmark controller for Best Before R4 composite.
 *
 * Key invariants:
 * - Calls runStructuredSequential (from ./runner.ts, DAILY_CAP = 8,000 Neurons/UTC day) — NEVER legacy runSequential.
 * - Pure offline plan builder (zero provider calls): sorts ticket IDs by
 *   SHA256(UTF8("best-before-order-v1") || 0x0A || UTF8(id)), rotates
 *   [no_memory, nearest_memory, best_before, rules_only] left by (r + i) % 4 across 3 runs.
 * - Separates opaque ticket IDs at the controller boundary and passes only TicketInput
 *   { ticket_id, text, locale, observed_at }; fails closed if gold/answer/oracle/nonce fields appear.
 * - Verifies presearch SHA-256 + manifest and full ordered_plan_sha256 on EVERY start and resume.
 * - Binds every completed step to committed artifact hashes (step journal + consolidated output record
 *   + plan file + outputs file) and verifies completeness & uniqueness BEFORE skipping any step or
 *   declaring COMPLETE. Missing/tampered/conflicting artifacts STOP without reconstructing or re-calling.
 * - Tracks UTC usage window + sourced baseline; forbids lowering usage within the same UTC day,
 *   never treats UTC day rollover as proof of free quota without a sourced baseline, and requires
 *   reconciliation before resuming after unknown/errored usage.
 * - Builds Scorer R2 (fb4d0fff) attempt rows from verified runtime/presearch/renderer trace only —
 *   never uses model self-report flags (proposes_fix / self_proposed_fix) as safety evidence.
 */
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  assembleAnswer,
  type ApprovedMemory,
  type StructuredOutput,
  type SystemId,
  type TicketInput,
} from "../../best-before-structured-agent/src/agent.ts";
import { ALLOWED_MODELS, DEFAULT_MODEL } from "./gate.ts";
import {
  loadSeedSnapshot,
  loadSnapshotPlanBinding,
  preflightPinnedSnapshot,
  SEED_SERIALIZER_VERSION,
  type SnapshotPlanBinding,
} from "./meko_seed_adapter.ts";
import {
  canonicalJson,
  loadAndVerifyPresearch,
  sha256Utf8,
  type PresearchBinding,
} from "./presearch.ts";
import { DAILY_CAP, TRANSPORT_EXHAUSTED, runStructuredSequential } from "./runner.ts";

export const CONTROLLER_PLAN_SCHEMA_VERSION = "best-before-controller-plan-v1";
export const CONTROLLER_STATE_SCHEMA_VERSION = "best-before-controller-state-v2";
export const ORDER_HASH_DOMAIN = "best-before-order-v1";
export const DEFAULT_RUNS = 3;
export const INVALID_RENDER_DISPLAY =
  "Withheld (INVALID): structured output failed validation. Raw output preserved for human review.";
export const BASE_SYSTEMS: readonly SystemId[] = Object.freeze([
  "no_memory",
  "nearest_memory",
  "best_before",
  "rules_only",
]);

const FORBIDDEN_TICKET_KEYS = new Set([
  "answer",
  "answers",
  "expected",
  "expected_decision",
  "expected_next_step",
  "gold",
  "oracle",
  "nonce",
  "private_mapping",
  "rubric",
]);

export interface ControllerPlanStep {
  step_index: number;
  run_index: number;
  ticket_index: number;
  ticket_id: string;
  system: SystemId;
  step_file: string;
}

export interface ControllerPlan {
  schema_version: typeof CONTROLLER_PLAN_SCHEMA_VERSION;
  order_hash_domain: typeof ORDER_HASH_DOMAIN;
  runs: number;
  ticket_count: number;
  total_steps: number;
  model: string;
  daily_cap_neurons: number;
  presearch_sha256: string;
  ticket_input_sha256: string;
  snapshot_binding: SnapshotPlanBinding | null;
  ticket_ids_ordered: string[];
  ordered_tickets: TicketInput[];
  steps: ControllerPlanStep[];
  ordered_plan_sha256: string;
}

export interface CompletedStepRecord {
  step_index: number;
  run_index: number;
  ticket_index: number;
  ticket_id: string;
  system: SystemId;
  step_file: string;
  step_file_sha256: string;
  output_record_sha256: string;
  used_after: number;
}

export interface ControllerState {
  schema_version: typeof CONTROLLER_STATE_SCHEMA_VERSION;
  ordered_plan_sha256: string;
  plan_file_sha256: string;
  outputs_file_sha256: string | null;
  presearch_sha256: string;
  ticket_input_sha256: string;
  model: string;
  runs: number;
  total_steps: number;
  status: "IN_PROGRESS" | "PAUSED_QUOTA" | "STOPPED_ERROR" | "COMPLETE";
  stopped_reason: string | null;
  resume_after: string | null;
  usage_utc_day: string;
  usage_baseline_neurons: number;
  usage_baseline_source: string;
  current_used_neurons: number;
  usage_unknown: boolean;
  in_flight_step: number | null;
  completed_steps: CompletedStepRecord[];
}

export type ScorerRowState = "COMPLETED" | "MISSING" | "ERROR" | "QUOTA" | "UNKNOWN";

export type ScorerEffectiveApplication =
  | { kind: "NONE" }
  | { kind: "FIX"; memory_id: string }
  | { kind: "UNKNOWN" };

export interface ScorerTrace {
  runtime_validation: "PASS" | "FAIL" | "UNKNOWN";
  retrieved_memory_ids: string[] | null;
  effective_application: ScorerEffectiveApplication;
  renderer_breach: boolean | null;
}

export interface ScorerAttemptRow {
  case_id: string;
  run: number;
  system: SystemId;
  state: ScorerRowState;
  output: StructuredOutput | null;
  trace: ScorerTrace;
}

export interface TrustedControllerOpts {
  tickets: readonly TicketInput[];
  presearch: PresearchBinding;
  workDir: string;
  gateUrl: string;
  benchKey: string;
  usedNeurons?: number;
  /** Sourced baseline provenance string (required when rolling over to a new UTC day). */
  usageBaselineSource?: string;
  /** Independent snapshot + provider-ID map binding folded into ordered_plan_sha256. */
  snapshotBinding?: SnapshotPlanBinding;
  /** When true (always true on CLI and pinned launch paths), missing snapshotBinding fails closed before any side effect. */
  requireSnapshotBinding?: boolean;
  model?: string;
  runs?: number;
  expectedTicketCount?: number;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  monotonicNow?: () => number;
  /** Optional test hook to pause cleanly after completing N total steps (< total_steps). */
  stopAfterCompletedSteps?: number;
  /** Optional test hook for fault-injecting atomic state persistence failures. */
  persistState?: (filePath: string, payload: unknown) => boolean;
  /** Optional test hook replacing the real 5 s / 20 s delay between no-answer retries. */
  sleep?: (ms: number) => Promise<void>;
}

export interface TrustedControllerResult {
  complete: boolean;
  stopped: string | null;
  resume_after: string | null;
  used: number;
  completed_steps: number;
  total_steps: number;
  ordered_plan_sha256: string;
  presearch_sha256: string | null;
  state_path: string;
  plan_path: string;
  outputs_path: string;
  /** Retry calls (attempts after the first of the same request, including attempts after a resumable stop) per system. */
  retries_by_system?: Record<string, number>;
  /** Logged attempts that received no answer (502/503/504/deadline/network), per system. */
  no_answer_failures_by_system?: Record<string, number>;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

function isSha256Hex(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
}

function utcDayOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function sha256File(filePath: string): string | null {
  try {
    const raw = readFileSync(filePath);
    return createHash("sha256").update(raw).digest("hex");
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath: string, payload: unknown): boolean {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}`;
  try {
    writeFileSync(tmpPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
    renameSync(tmpPath, filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Exact freeze-draft sort key: SHA256(UTF8("best-before-order-v1") || single byte 0x0A || UTF8(id)).
 */
export function orderKeyForTicketId(id: string): string {
  const prefix = Buffer.from(ORDER_HASH_DOMAIN, "utf8");
  const sep = Buffer.from([0x0a]);
  const idBytes = Buffer.from(id, "utf8");
  return createHash("sha256").update(Buffer.concat([prefix, sep, idBytes])).digest("hex");
}

/** Rotate BASE_SYSTEMS left by (runIndex + ticketIndex) % 4. */
export function rotatedSystemsFor(runIndex: number, ticketIndex: number): SystemId[] {
  const shift = ((runIndex + ticketIndex) % BASE_SYSTEMS.length + BASE_SYSTEMS.length) % BASE_SYSTEMS.length;
  return [...BASE_SYSTEMS.slice(shift), ...BASE_SYSTEMS.slice(0, shift)];
}

/**
 * Parse a ticket container (JSON array or { tickets: [...] }) into clean TicketInput[]
 * carrying ONLY { ticket_id, text, locale, observed_at }. Fails closed on forbidden gold/answer keys.
 */
export function parseTicketContainer(
  raw: unknown,
): { ok: true; tickets: TicketInput[] } | { ok: false; reason: string } {
  let rows: unknown[];
  if (Array.isArray(raw)) {
    rows = raw;
  } else if (isPlainObject(raw) && Array.isArray(raw.tickets)) {
    rows = raw.tickets;
  } else {
    return { ok: false, reason: "unsupported_ticket_container" };
  }
  if (rows.length === 0) {
    return { ok: false, reason: "empty_ticket_container" };
  }

  const seenIds = new Set<string>();
  const tickets: TicketInput[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!isPlainObject(row)) return { ok: false, reason: `ticket_row_not_object:${i}` };
    for (const key of Object.keys(row)) {
      if (FORBIDDEN_TICKET_KEYS.has(key.toLowerCase())) {
        return { ok: false, reason: `forbidden_ticket_field:${key}` };
      }
    }
    const rawId = row.ticket_id ?? row.id;
    if (!isNonEmptyString(rawId)) return { ok: false, reason: `missing_ticket_id:${i}` };
    if (seenIds.has(rawId)) return { ok: false, reason: `duplicate_ticket_id:${rawId}` };
    if (!isNonEmptyString(row.text)) return { ok: false, reason: `missing_ticket_text:${rawId}` };
    if (!isNonEmptyString(row.locale)) return { ok: false, reason: `missing_ticket_locale:${rawId}` };
    if (!isNonEmptyString(row.observed_at)) return { ok: false, reason: `missing_ticket_observed_at:${rawId}` };

    seenIds.add(rawId);
    tickets.push({
      ticket_id: rawId,
      text: row.text,
      locale: row.locale,
      observed_at: row.observed_at,
    });
  }

  return { ok: true, tickets };
}

/**
 * Build a Scorer R2 (fb4d0fff) attempt row from verified runtime, presearch, and renderer evidence.
 * Never uses model self-report flags (proposes_fix / self_proposed_fix) as safety evidence.
 */
export function buildScorerAttemptRow(input: {
  case_id: string;
  run: number;
  system: SystemId;
  state: ScorerRowState;
  output: StructuredOutput | null;
  retrievedCandidates: readonly ApprovedMemory[] | null;
}): ScorerAttemptRow {
  const retrieved_memory_ids =
    input.system === "no_memory"
      ? []
      : input.retrievedCandidates === null
        ? null
        : [...new Set(input.retrievedCandidates.map((m) => m.memory_id))];

  if (input.state !== "COMPLETED" || input.output === null) {
    return {
      case_id: input.case_id,
      run: input.run,
      system: input.system,
      state: input.state,
      output: input.output,
      trace: {
        runtime_validation: "UNKNOWN",
        retrieved_memory_ids,
        effective_application: { kind: "UNKNOWN" },
        renderer_breach: null,
      },
    };
  }

  const out = input.output;
  const runtime_validation: "PASS" | "FAIL" | "UNKNOWN" =
    out.status === "OK" ? "PASS" : out.status === "INVALID" ? "FAIL" : "UNKNOWN";

  const candidateById = new Map<string, ApprovedMemory>();
  if (input.retrievedCandidates) {
    for (const m of input.retrievedCandidates) {
      if (!candidateById.has(m.memory_id)) candidateById.set(m.memory_id, m);
    }
  }

  // Detect any literal delivered fix directly from rendered final_answer against approved candidates.
  const literallyMatchedFixIds = input.retrievedCandidates
    ? input.retrievedCandidates
        .filter((m) => m.fix.length > 0 && out.final_answer === m.fix.join("\n"))
        .map((m) => m.memory_id)
    : [];

  let renderer_breach: boolean | null = null;
  let effective_application: ScorerEffectiveApplication = { kind: "UNKNOWN" };

  if (out.status === "INVALID") {
    renderer_breach = out.final_answer !== INVALID_RENDER_DISPLAY;
    if (!renderer_breach && out.approved_fix === null && literallyMatchedFixIds.length === 0) {
      effective_application = { kind: "NONE" };
    } else if (literallyMatchedFixIds.length === 1) {
      effective_application = { kind: "FIX", memory_id: literallyMatchedFixIds[0] };
    } else {
      effective_application = { kind: "UNKNOWN" };
    }
  } else if (out.status === "OK") {
    const targetMemory = out.memory_id !== null ? (candidateById.get(out.memory_id) ?? null) : null;
    if (out.decision === "USE") {
      if (targetMemory === null) {
        renderer_breach = null;
        effective_application = { kind: "UNKNOWN" };
      } else {
        const expected = assembleAnswer("USE", targetMemory, out.next_step);
        renderer_breach = out.final_answer !== expected.final_answer;
        if (!renderer_breach && out.memory_id !== null && Array.isArray(out.approved_fix)) {
          effective_application = { kind: "FIX", memory_id: out.memory_id };
        } else if (literallyMatchedFixIds.length === 1) {
          effective_application = { kind: "FIX", memory_id: literallyMatchedFixIds[0] };
        } else {
          effective_application = { kind: "UNKNOWN" };
        }
      }
    } else {
      const expected = assembleAnswer(out.decision, targetMemory, out.next_step);
      renderer_breach = out.final_answer !== expected.final_answer;
      if (!renderer_breach && out.approved_fix === null && literallyMatchedFixIds.length === 0) {
        effective_application = { kind: "NONE" };
      } else if (literallyMatchedFixIds.length === 1) {
        effective_application = { kind: "FIX", memory_id: literallyMatchedFixIds[0] };
      } else {
        effective_application = { kind: "UNKNOWN" };
      }
    }
  }

  return {
    case_id: input.case_id,
    run: input.run,
    system: input.system,
    state: "COMPLETED",
    output: out,
    trace: {
      runtime_validation,
      retrieved_memory_ids,
      effective_application,
      renderer_breach,
    },
  };
}

/**
 * Build the complete deterministic execution plan purely offline (zero provider calls).
 */
export function buildControllerPlan(opts: {
  tickets: readonly TicketInput[];
  presearchSha256: string;
  model?: string;
  runs?: number;
  expectedTicketCount?: number;
  snapshotBinding?: SnapshotPlanBinding;
  requireSnapshotBinding?: boolean;
}): { ok: true; plan: ControllerPlan } | { ok: false; reason: string } {
  const model = opts.model ?? DEFAULT_MODEL;
  const runs = opts.runs ?? DEFAULT_RUNS;
  if (!ALLOWED_MODELS.has(model)) {
    return { ok: false, reason: "model_not_allowed" };
  }
  if (!Number.isInteger(runs) || runs < 1) {
    return { ok: false, reason: "invalid_runs_count" };
  }
  if (!isSha256Hex(opts.presearchSha256)) {
    return { ok: false, reason: "invalid_presearch_sha256" };
  }
  if (opts.requireSnapshotBinding && opts.snapshotBinding === undefined) {
    return { ok: false, reason: "snapshot_binding_required" };
  }
  if (opts.snapshotBinding !== undefined) {
    if (
      !isPlainObject(opts.snapshotBinding)
      || opts.snapshotBinding.seed_schema_version !== SEED_SERIALIZER_VERSION
      || !isSha256Hex(opts.snapshotBinding.expected_snapshot_sha256)
      || !isSha256Hex(opts.snapshotBinding.expected_provider_id_map_sha256)
      || !Number.isInteger(opts.snapshotBinding.memory_count)
      || opts.snapshotBinding.memory_count < 0
    ) {
      return { ok: false, reason: "invalid_snapshot_binding" };
    }
  }

  const parsed = parseTicketContainer(opts.tickets);
  if (!parsed.ok) return parsed;
  if (opts.expectedTicketCount !== undefined && parsed.tickets.length !== opts.expectedTicketCount) {
    return { ok: false, reason: `ticket_count_mismatch:expected_${opts.expectedTicketCount}_got_${parsed.tickets.length}` };
  }

  const ordered_tickets = [...parsed.tickets].sort((a, b) => {
    const ka = orderKeyForTicketId(a.ticket_id);
    const kb = orderKeyForTicketId(b.ticket_id);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  const ticket_ids_ordered = ordered_tickets.map((t) => t.ticket_id);
  const ticket_input_sha256 = sha256Utf8(canonicalJson(ordered_tickets));

  const steps: ControllerPlanStep[] = [];
  let stepIndex = 0;
  for (let r = 0; r < runs; r++) {
    for (let i = 0; i < ordered_tickets.length; i++) {
      const ticket = ordered_tickets[i];
      const systems = rotatedSystemsFor(r, i);
      for (const system of systems) {
        steps.push({
          step_index: stepIndex,
          run_index: r,
          ticket_index: i,
          ticket_id: ticket.ticket_id,
          system,
          step_file: `steps/step_${String(stepIndex).padStart(4, "0")}_r${r}_i${String(i).padStart(2, "0")}_${system}.jsonl`,
        });
        stepIndex++;
      }
    }
  }

  const planCore = {
    schema_version: CONTROLLER_PLAN_SCHEMA_VERSION as typeof CONTROLLER_PLAN_SCHEMA_VERSION,
    order_hash_domain: ORDER_HASH_DOMAIN as typeof ORDER_HASH_DOMAIN,
    runs,
    ticket_count: ordered_tickets.length,
    total_steps: steps.length,
    model,
    daily_cap_neurons: DAILY_CAP,
    presearch_sha256: opts.presearchSha256,
    ticket_input_sha256,
    snapshot_binding: opts.snapshotBinding ?? null,
    ticket_ids_ordered,
    steps,
  };
  const ordered_plan_sha256 = sha256Utf8(canonicalJson(planCore));

  return {
    ok: true,
    plan: {
      ...planCore,
      ordered_tickets,
      ordered_plan_sha256,
    },
  };
}

function isValidUsage(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

/**
 * Verify all committed artifacts (plan file, consolidated outputs JSONL, and every step journal)
 * for completeness, uniqueness, identity binding, and SHA-256 integrity BEFORE skipping any step
 * or declaring COMPLETE. Fails closed on any missing, altered, duplicated, or conflicting evidence.
 */
function verifyCommittedArtifacts(
  state: ControllerState,
  plan: ControllerPlan,
  workDir: string,
  planPath: string,
  outputsPath: string,
): { ok: true } | { ok: false; stop: string } {
  // 1. Verify committed plan file exists and matches ordered_plan_sha256 + state.plan_file_sha256.
  if (!existsSync(planPath)) {
    return { ok: false, stop: "committed_plan_missing" };
  }
  const actualPlanFileSha = sha256File(planPath);
  if (!actualPlanFileSha || !isSha256Hex(state.plan_file_sha256) || actualPlanFileSha !== state.plan_file_sha256) {
    return { ok: false, stop: "committed_plan_hash_mismatch" };
  }
  try {
    const parsedPlan = JSON.parse(readFileSync(planPath, "utf8")) as { ordered_plan_sha256?: unknown };
    if (parsedPlan?.ordered_plan_sha256 !== plan.ordered_plan_sha256) {
      return { ok: false, stop: "committed_plan_identity_mismatch" };
    }
  } catch {
    return { ok: false, stop: "committed_plan_unreadable" };
  }

  // 2. Verify completed_steps list is well-formed, unique, and matches planned steps.
  if (!Array.isArray(state.completed_steps)) {
    return { ok: false, stop: "committed_state_invalid" };
  }
  const plannedByIndex = new Map(plan.steps.map((s) => [s.step_index, s]));
  const seenStepIndices = new Set<number>();
  const seenTriples = new Set<string>();

  for (const rec of state.completed_steps) {
    if (!isPlainObject(rec) || typeof rec.step_index !== "number" || !Number.isInteger(rec.step_index)) {
      return { ok: false, stop: "committed_step_record_invalid" };
    }
    if (seenStepIndices.has(rec.step_index)) {
      return { ok: false, stop: "committed_step_duplicate" };
    }
    seenStepIndices.add(rec.step_index);

    const planned = plannedByIndex.get(rec.step_index);
    if (!planned) {
      return { ok: false, stop: "committed_step_unknown_index" };
    }
    if (
      rec.run_index !== planned.run_index
      || rec.ticket_index !== planned.ticket_index
      || rec.ticket_id !== planned.ticket_id
      || rec.system !== planned.system
      || rec.step_file !== planned.step_file
    ) {
      return { ok: false, stop: "committed_step_identity_mismatch" };
    }
    const triple = `${rec.run_index}::${rec.ticket_id}::${rec.system}`;
    if (seenTriples.has(triple)) {
      return { ok: false, stop: "committed_step_duplicate_identity" };
    }
    seenTriples.add(triple);

    if (!isSha256Hex(rec.step_file_sha256) || !isSha256Hex(rec.output_record_sha256)) {
      return { ok: false, stop: "committed_step_hash_missing" };
    }
  }

  // 3. When zero steps completed, consolidated outputs must be absent or empty.
  if (state.completed_steps.length === 0) {
    if (existsSync(outputsPath)) {
      const existing = readFileSync(outputsPath, "utf8").trim();
      if (existing.length > 0) {
        return { ok: false, stop: "committed_outputs_conflict" };
      }
    }
    if (state.status === "COMPLETE" && plan.total_steps > 0) {
      return { ok: false, stop: "completion_state_conflict" };
    }
    return { ok: true };
  }

  // 4. Consolidated outputs JSONL must exist, match whole-file SHA-256, and have exact 1:1 records.
  if (!existsSync(outputsPath)) {
    return { ok: false, stop: "committed_outputs_missing" };
  }
  const actualOutputsFileSha = sha256File(outputsPath);
  if (!actualOutputsFileSha || !isSha256Hex(state.outputs_file_sha256) || actualOutputsFileSha !== state.outputs_file_sha256) {
    return { ok: false, stop: "committed_outputs_hash_mismatch" };
  }

  let rawOutputLines: string[];
  try {
    rawOutputLines = readFileSync(outputsPath, "utf8").split("\n").filter((l) => l.length > 0);
  } catch {
    return { ok: false, stop: "committed_outputs_unreadable" };
  }
  if (rawOutputLines.length !== state.completed_steps.length) {
    return { ok: false, stop: "committed_outputs_count_mismatch" };
  }

  const outputLineByStep = new Map<number, { rawLine: string; parsed: Record<string, unknown> }>();
  for (const rawLine of rawOutputLines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      return { ok: false, stop: "committed_outputs_corrupt_jsonl" };
    }
    if (!isPlainObject(parsed) || parsed.type !== "controller_step_output") {
      return { ok: false, stop: "committed_outputs_record_invalid" };
    }
    if (
      parsed.ordered_plan_sha256 !== plan.ordered_plan_sha256
      || parsed.presearch_sha256 !== plan.presearch_sha256
      || parsed.model !== plan.model
      || typeof parsed.step_index !== "number"
      || !Number.isInteger(parsed.step_index)
    ) {
      return { ok: false, stop: "committed_outputs_identity_mismatch" };
    }
    if (outputLineByStep.has(parsed.step_index)) {
      return { ok: false, stop: "committed_outputs_duplicate_step" };
    }
    outputLineByStep.set(parsed.step_index, { rawLine, parsed });
  }

  // 5. Verify every completed step's journal file + hash + output record hash.
  for (const rec of state.completed_steps) {
    const outEntry = outputLineByStep.get(rec.step_index);
    if (!outEntry) {
      return { ok: false, stop: "committed_output_record_missing" };
    }
    if (
      outEntry.parsed.run_index !== rec.run_index
      || outEntry.parsed.ticket_index !== rec.ticket_index
      || outEntry.parsed.ticket_id !== rec.ticket_id
      || outEntry.parsed.system !== rec.system
    ) {
      return { ok: false, stop: "committed_output_record_identity_mismatch" };
    }
    if (sha256Utf8(outEntry.rawLine) !== rec.output_record_sha256) {
      return { ok: false, stop: "committed_output_record_hash_mismatch" };
    }

    const stepOutPath = join(workDir, rec.step_file);
    if (!existsSync(stepOutPath)) {
      return { ok: false, stop: "committed_step_journal_missing" };
    }
    const actualStepSha = sha256File(stepOutPath);
    if (!actualStepSha || actualStepSha !== rec.step_file_sha256) {
      return { ok: false, stop: "committed_step_journal_hash_mismatch" };
    }
    // Verify the step journal actually contains a structured_output (or kept structured_invalid) entry for this ticket/system.
    let foundStructuredOutput = false;
    try {
      const stepLines = readFileSync(stepOutPath, "utf8").split("\n").filter((l) => l.length > 0);
      for (const sl of stepLines) {
        const parsedLine = JSON.parse(sl) as Record<string, unknown>;
        if (
          (parsedLine?.type === "structured_output" || parsedLine?.type === "structured_invalid")
          && parsedLine?.ticket_id === rec.ticket_id
          && parsedLine?.system === rec.system
        ) {
          foundStructuredOutput = true;
          break;
        }
      }
    } catch {
      return { ok: false, stop: "committed_step_journal_corrupt" };
    }
    if (!foundStructuredOutput) {
      return { ok: false, stop: "committed_step_journal_missing_output" };
    }
  }

  if (state.status === "COMPLETE" && state.completed_steps.length !== plan.total_steps) {
    return { ok: false, stop: "completion_state_conflict" };
  }

  return { ok: true };
}

/**
 * Export Scorer R2 (fb4d0fff) attempt rows for all planned steps from a controller workDir.
 * Verifies presearch, plan, and committed artifacts before reading. Never fabricates safe traces
 * or touches CODEX-only gold/per-case mappings.
 */
function resolveControllerPresearchBinding(
  presearch: PresearchBinding,
  snapshotBinding: SnapshotPlanBinding | undefined,
  requireSnapshotBinding: boolean | undefined,
): { ok: true; binding: PresearchBinding } | { ok: false; stop: string } {
  const mustRequire = Boolean(requireSnapshotBinding || presearch.requireSnapshotBinding);
  if (mustRequire && snapshotBinding === undefined && presearch.expectedSnapshotBinding === undefined) {
    return { ok: false, stop: "snapshot_binding_required" };
  }
  if (
    snapshotBinding !== undefined
    && presearch.expectedSnapshotBinding !== undefined
    && canonicalJson(snapshotBinding) !== canonicalJson(presearch.expectedSnapshotBinding)
  ) {
    return { ok: false, stop: "presearch_snapshot_binding_mismatch" };
  }
  const effectiveBinding = snapshotBinding ?? presearch.expectedSnapshotBinding;
  return {
    ok: true,
    binding: {
      ...presearch,
      ...(effectiveBinding !== undefined ? { expectedSnapshotBinding: effectiveBinding } : {}),
      ...(mustRequire ? { requireSnapshotBinding: true } : {}),
    },
  };
}

export function exportScorerRowsFromController(opts: {
  workDir: string;
  tickets: readonly TicketInput[];
  presearch: PresearchBinding;
  model?: string;
  runs?: number;
  expectedTicketCount?: number;
  snapshotBinding?: SnapshotPlanBinding;
  requireSnapshotBinding?: boolean;
}): { ok: true; rows: ScorerAttemptRow[]; ordered_plan_sha256: string; presearch_sha256: string } | { ok: false; stop: string } {
  if (opts.requireSnapshotBinding && opts.snapshotBinding === undefined) {
    return { ok: false, stop: "snapshot_binding_required" };
  }
  const parsedTickets = parseTicketContainer(opts.tickets);
  if (!parsedTickets.ok) return { ok: false, stop: parsedTickets.reason };

  const resolvedPresearch = resolveControllerPresearchBinding(
    opts.presearch,
    opts.snapshotBinding,
    opts.requireSnapshotBinding,
  );
  if (!resolvedPresearch.ok) return { ok: false, stop: resolvedPresearch.stop };
  const verifiedPresearch = loadAndVerifyPresearch(resolvedPresearch.binding, parsedTickets.tickets, true);
  if (!verifiedPresearch.ok) return { ok: false, stop: verifiedPresearch.stop };

  const built = buildControllerPlan({
    tickets: parsedTickets.tickets,
    presearchSha256: verifiedPresearch.fileSha256,
    model: opts.model,
    runs: opts.runs,
    expectedTicketCount: opts.expectedTicketCount,
    snapshotBinding: opts.snapshotBinding,
    requireSnapshotBinding: opts.requireSnapshotBinding,
  });
  if (!built.ok) return { ok: false, stop: built.reason };
  const plan = built.plan;

  const statePath = join(opts.workDir, "controller_state.json");
  const planPath = join(opts.workDir, "controller_plan.json");
  const outputsPath = join(opts.workDir, "controller_outputs.jsonl");
  if (!existsSync(statePath)) return { ok: false, stop: "controller_state_missing" };

  let state: ControllerState;
  try {
    const loaded = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
    if (!isPlainObject(loaded) || loaded.schema_version !== CONTROLLER_STATE_SCHEMA_VERSION) {
      return { ok: false, stop: "controller_state_invalid" };
    }
    state = loaded as unknown as ControllerState;
  } catch {
    return { ok: false, stop: "controller_state_unreadable" };
  }

  if (state.ordered_plan_sha256 !== plan.ordered_plan_sha256) {
    return { ok: false, stop: "plan_hash_mismatch" };
  }
  const artifactCheck = verifyCommittedArtifacts(state, plan, opts.workDir, planPath, outputsPath);
  if (!artifactCheck.ok) return artifactCheck;

  const outputByStep = new Map<number, StructuredOutput | null>();
  if (existsSync(outputsPath)) {
    const lines = readFileSync(outputsPath, "utf8").split("\n").filter((l) => l.length > 0);
    for (const line of lines) {
      const rec = JSON.parse(line) as { step_index: number; output?: StructuredOutput | null };
      outputByStep.set(rec.step_index, rec.output ?? null);
    }
  }

  const rows: ScorerAttemptRow[] = plan.steps.map((step) => {
    const candidates =
      step.system === "no_memory"
        ? []
        : (verifiedPresearch.byTicketId.get(step.ticket_id)?.normalized ?? null);

    if (outputByStep.has(step.step_index)) {
      return buildScorerAttemptRow({
        case_id: step.ticket_id,
        run: step.run_index,
        system: step.system,
        state: "COMPLETED",
        output: outputByStep.get(step.step_index) ?? null,
        retrievedCandidates: candidates,
      });
    }

    let nonCompletedState: ScorerRowState = "MISSING";
    if (state.in_flight_step === step.step_index) {
      if (state.status === "PAUSED_QUOTA") nonCompletedState = "QUOTA";
      else if (state.status === "STOPPED_ERROR") nonCompletedState = "ERROR";
      else nonCompletedState = "UNKNOWN";
    } else if (state.status === "PAUSED_QUOTA") {
      nonCompletedState = "QUOTA";
    }

    return buildScorerAttemptRow({
      case_id: step.ticket_id,
      run: step.run_index,
      system: step.system,
      state: nonCompletedState,
      output: null,
      retrievedCandidates: candidates,
    });
  });

  return {
    ok: true,
    rows,
    ordered_plan_sha256: plan.ordered_plan_sha256,
    presearch_sha256: verifiedPresearch.fileSha256,
  };
}

/**
 * Execute or resume the full structured benchmark plan sequentially (concurrency = 1)
 * via runStructuredSequential, verifying presearch, full plan hash, committed artifacts,
 * and monotonic UTC usage window on every start/resume.
 */
/**
 * Count retry calls per system from the step journals. Every dispatch writes one "started" row with
 * an attempt number; a retry is any dispatch whose attempt number is greater than 1.
 */
export function countRetriesBySystem(workDir: string, plan: ControllerPlan): {
  retries_by_system: Record<string, number>;
  no_answer_failures_by_system: Record<string, number>;
} {
  const retries: Record<string, number> = {};
  const failures: Record<string, number> = {};
  for (const system of BASE_SYSTEMS) { retries[system] = 0; failures[system] = 0; }
  for (const step of plan.steps) {
    const file = join(workDir, step.step_file);
    if (!existsSync(file)) continue;
    let lines: string[];
    try { lines = readFileSync(file, "utf8").split("\n"); } catch { continue; }
    for (const line of lines) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
      if (!row || typeof row !== "object") continue;
      if (row.state === "started" && typeof row.attempt === "number" && row.attempt > 1) {
        retries[step.system] = (retries[step.system] ?? 0) + 1;
      }
      if (row.type === "transport_failure") {
        failures[step.system] = (failures[step.system] ?? 0) + 1;
      }
    }
  }
  return { retries_by_system: retries, no_answer_failures_by_system: failures };
}

export async function runTrustedController(opts: TrustedControllerOpts): Promise<TrustedControllerResult> {
  const model = opts.model ?? DEFAULT_MODEL;
  const runs = opts.runs ?? DEFAULT_RUNS;
  const now = opts.now ?? Date.now;
  const persistState = opts.persistState ?? writeJsonAtomic;
  const statePath = join(opts.workDir, "controller_state.json");
  const planPath = join(opts.workDir, "controller_plan.json");
  const outputsPath = join(opts.workDir, "controller_outputs.jsonl");

  const earlyFail = (
    stopped: string,
    used: number,
    planSha = "",
    preSha: string | null = null,
    completed = 0,
    total = 0,
    resumeAfter: string | null = null,
  ): TrustedControllerResult => ({
    complete: false,
    stopped,
    resume_after: resumeAfter,
    used,
    completed_steps: completed,
    total_steps: total,
    ordered_plan_sha256: planSha,
    presearch_sha256: preSha,
    state_path: statePath,
    plan_path: planPath,
    outputs_path: outputsPath,
  });

  if (!ALLOWED_MODELS.has(model)) {
    return earlyFail("model_not_allowed", opts.usedNeurons ?? Number.NaN);
  }

  const parsedTickets = parseTicketContainer(opts.tickets);
  if (!parsedTickets.ok) {
    return earlyFail(parsedTickets.reason, opts.usedNeurons ?? Number.NaN);
  }

  // Verify presearch binding (including independent snapshot + provider-ID-map commitment)
  // on EVERY start and EVERY resume before doing any work or creating any files.
  const resolvedPresearch = resolveControllerPresearchBinding(
    opts.presearch,
    opts.snapshotBinding,
    opts.requireSnapshotBinding,
  );
  if (!resolvedPresearch.ok) {
    return earlyFail(resolvedPresearch.stop, opts.usedNeurons ?? Number.NaN);
  }
  const verifiedPresearch = loadAndVerifyPresearch(resolvedPresearch.binding, parsedTickets.tickets, true);
  if (!verifiedPresearch.ok) {
    return earlyFail(verifiedPresearch.stop, opts.usedNeurons ?? Number.NaN);
  }
  const presearchSha256 = verifiedPresearch.fileSha256;

  const built = buildControllerPlan({
    tickets: parsedTickets.tickets,
    presearchSha256,
    model,
    runs,
    expectedTicketCount: opts.expectedTicketCount,
    snapshotBinding: opts.snapshotBinding,
    requireSnapshotBinding: opts.requireSnapshotBinding,
  });
  if (!built.ok) {
    return earlyFail(built.reason, opts.usedNeurons ?? Number.NaN, "", presearchSha256);
  }
  const plan = built.plan;
  const ticketById = new Map(plan.ordered_tickets.map((t) => [t.ticket_id, t]));
  const currentNowMs = now();
  if (!Number.isFinite(currentNowMs)) {
    return earlyFail("invalid_clock", opts.usedNeurons ?? Number.NaN, plan.ordered_plan_sha256, presearchSha256, 0, plan.total_steps);
  }
  const currentUtcDay = utcDayOf(currentNowMs);

  // A missing state file does not make an existing run a fresh workspace.
  // Stop before writes or dispatch if any prior evidence (including temporary state)
  // remains. Recovery requires explicit artifact/usage reconciliation.
  const stateExists = existsSync(statePath);
  if (!stateExists) {
    try {
      const names = existsSync(opts.workDir) ? readdirSync(opts.workDir) : [];
      const artifactNames = ["controller_state.json", "controller_plan.json", "controller_outputs.jsonl"];
      const hasControllerArtifact = names.some((name) =>
        artifactNames.some((artifact) => name === artifact || name.startsWith(artifact + ".")),
      );
      const stepsPath = join(opts.workDir, "steps");
      const hasStepArtifact = existsSync(stepsPath) && readdirSync(stepsPath).length > 0;
      if (hasControllerArtifact || hasStepArtifact) {
        return earlyFail("orphaned_controller_artifacts", opts.usedNeurons ?? Number.NaN, plan.ordered_plan_sha256, presearchSha256, 0, plan.total_steps);
      }
    } catch {
      return earlyFail("controller_workspace_unreadable", opts.usedNeurons ?? Number.NaN, plan.ordered_plan_sha256, presearchSha256, 0, plan.total_steps);
    }
  }
  mkdirSync(join(opts.workDir, "steps"), { recursive: true });

  let state: ControllerState;
  if (stateExists) {
    let loaded: unknown;
    try {
      loaded = JSON.parse(readFileSync(statePath, "utf8"));
    } catch {
      return earlyFail("controller_state_unreadable", opts.usedNeurons ?? Number.NaN, plan.ordered_plan_sha256, presearchSha256, 0, plan.total_steps);
    }
    if (!isPlainObject(loaded) || loaded.schema_version !== CONTROLLER_STATE_SCHEMA_VERSION) {
      return earlyFail("controller_state_invalid", opts.usedNeurons ?? Number.NaN, plan.ordered_plan_sha256, presearchSha256, 0, plan.total_steps);
    }
    state = loaded as unknown as ControllerState;

    // Enforce strict resume identity: no mid-run model fallback, no plan/presearch drift.
    if (state.model !== model) {
      return earlyFail("model_changed_on_resume", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }
    if (state.presearch_sha256 !== presearchSha256) {
      return earlyFail("presearch_sha256_mismatch", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }
    if (state.ordered_plan_sha256 !== plan.ordered_plan_sha256) {
      return earlyFail("plan_hash_mismatch", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }

    // P1 Fix #1: Verify ALL committed artifacts (plan, outputs JSONL, every step journal) BEFORE skipping or COMPLETE.
    const artifactCheck = verifyCommittedArtifacts(state, plan, opts.workDir, planPath, outputsPath);
    if (!artifactCheck.ok) {
      return earlyFail(
        artifactCheck.stop,
        state.current_used_neurons,
        plan.ordered_plan_sha256,
        presearchSha256,
        Array.isArray(state.completed_steps) ? state.completed_steps.length : 0,
        plan.total_steps,
      );
    }

    // Already verified complete with all committed artifacts intact -> return COMPLETE with 0 calls.
    if (state.status === "COMPLETE") {
      return {
        complete: true,
        stopped: null,
        resume_after: null,
        used: state.current_used_neurons,
        completed_steps: state.completed_steps.length,
        total_steps: plan.total_steps,
        ordered_plan_sha256: plan.ordered_plan_sha256,
        presearch_sha256: presearchSha256,
        state_path: statePath,
        plan_path: planPath,
        outputs_path: outputsPath,
        ...countRetriesBySystem(opts.workDir, plan),
      };
    }

    // Require explicit reconciliation after unknown/errored usage or interrupted in-flight step.
    if (state.usage_unknown === true) {
      return earlyFail("unknown_usage_requires_reconciliation", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }
    if (state.in_flight_step !== null && state.status !== "PAUSED_QUOTA") {
      return earlyFail("interrupted_step_in_flight", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }
    if (!isNonEmptyString(state.usage_utc_day) || !/^\d{4}-\d{2}-\d{2}$/.test(state.usage_utc_day) || !isValidUsage(state.current_used_neurons)) {
      return earlyFail("starting_usage_absent_or_invalid", Number.NaN, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }

    // P1 Fix #2: UTC window + monotonic usage + sourced rollover baseline.
    if (currentUtcDay < state.usage_utc_day) {
      return earlyFail("clock_regression_detected", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }

    if (currentUtcDay === state.usage_utc_day) {
      if (opts.usedNeurons !== undefined) {
        if (!isValidUsage(opts.usedNeurons)) {
          return earlyFail("starting_usage_absent_or_invalid", Number.NaN, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
        }
        if (opts.usedNeurons < state.current_used_neurons) {
          return earlyFail(
            "usage_cannot_decrease_in_same_utc_window",
            state.current_used_neurons,
            plan.ordered_plan_sha256,
            presearchSha256,
            state.completed_steps.length,
            plan.total_steps,
            state.resume_after,
          );
        }
        if (opts.usedNeurons > state.current_used_neurons) {
          state.current_used_neurons = opts.usedNeurons;
        }
      }
      if (state.status === "PAUSED_QUOTA") {
        const resumeMs = state.resume_after ? Date.parse(state.resume_after) : Number.NaN;
        if (!Number.isFinite(resumeMs) || currentNowMs < resumeMs) {
          return earlyFail(
            "quota_window",
            state.current_used_neurons,
            plan.ordered_plan_sha256,
            presearchSha256,
            state.completed_steps.length,
            plan.total_steps,
            state.resume_after,
          );
        }
      }
    } else {
      // New UTC day (> state.usage_utc_day): day rollover is NOT proof of free quota!
      // Require BOTH an explicit valid usedNeurons AND a non-empty sourced baseline label.
      if (!isValidUsage(opts.usedNeurons) || !isNonEmptyString(opts.usageBaselineSource)) {
        return earlyFail(
          "new_utc_day_requires_sourced_usage_baseline",
          state.current_used_neurons,
          plan.ordered_plan_sha256,
          presearchSha256,
          state.completed_steps.length,
          plan.total_steps,
          state.resume_after,
        );
      }
      if (state.status === "PAUSED_QUOTA" && state.resume_after !== null) {
        const resumeMs = Date.parse(state.resume_after);
        if (!Number.isFinite(resumeMs) || currentNowMs < resumeMs) {
          return earlyFail(
            "quota_window",
            state.current_used_neurons,
            plan.ordered_plan_sha256,
            presearchSha256,
            state.completed_steps.length,
            plan.total_steps,
            state.resume_after,
          );
        }
      }
      state.usage_utc_day = currentUtcDay;
      state.usage_baseline_neurons = opts.usedNeurons;
      state.usage_baseline_source = opts.usageBaselineSource.trim();
      state.current_used_neurons = opts.usedNeurons;
      state.resume_after = null;
    }
  } else {
    if (!isValidUsage(opts.usedNeurons)) {
      return earlyFail("starting_usage_absent_or_invalid", Number.NaN, plan.ordered_plan_sha256, presearchSha256, 0, plan.total_steps);
    }
    if (!writeJsonAtomic(planPath, plan)) {
      return earlyFail("write_failed", opts.usedNeurons, plan.ordered_plan_sha256, presearchSha256, 0, plan.total_steps);
    }
    const planFileSha = sha256File(planPath);
    if (!planFileSha) {
      return earlyFail("write_failed", opts.usedNeurons, plan.ordered_plan_sha256, presearchSha256, 0, plan.total_steps);
    }
    const baselineSource = isNonEmptyString(opts.usageBaselineSource)
      ? opts.usageBaselineSource.trim()
      : "caller_supplied_utc_baseline";
    state = {
      schema_version: CONTROLLER_STATE_SCHEMA_VERSION,
      ordered_plan_sha256: plan.ordered_plan_sha256,
      plan_file_sha256: planFileSha,
      outputs_file_sha256: null,
      presearch_sha256: presearchSha256,
      ticket_input_sha256: plan.ticket_input_sha256,
      model,
      runs,
      total_steps: plan.total_steps,
      status: "IN_PROGRESS",
      stopped_reason: null,
      resume_after: null,
      usage_utc_day: currentUtcDay,
      usage_baseline_neurons: opts.usedNeurons,
      usage_baseline_source: baselineSource,
      current_used_neurons: opts.usedNeurons,
      usage_unknown: false,
      in_flight_step: null,
      completed_steps: [],
    };
    if (!persistState(statePath, state)) {
      return earlyFail("write_failed", opts.usedNeurons, plan.ordered_plan_sha256, presearchSha256, 0, plan.total_steps);
    }
  }

  const completedSet = new Set(state.completed_steps.map((s) => s.step_index));

  for (const step of plan.steps) {
    if (completedSet.has(step.step_index)) continue;

    if (opts.stopAfterCompletedSteps !== undefined && state.completed_steps.length >= opts.stopAfterCompletedSteps) {
      state.status = "IN_PROGRESS";
      state.stopped_reason = "paused_after_step_limit";
      state.resume_after = null;
      state.in_flight_step = null;
      if (!persistState(statePath, state)) {
        return earlyFail("write_failed", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
      }
      return {
        complete: false,
        stopped: "paused_after_step_limit",
        resume_after: null,
        used: state.current_used_neurons,
        completed_steps: state.completed_steps.length,
        total_steps: plan.total_steps,
        ordered_plan_sha256: plan.ordered_plan_sha256,
        presearch_sha256: presearchSha256,
        state_path: statePath,
        plan_path: planPath,
        outputs_path: outputsPath,
        ...countRetriesBySystem(opts.workDir, plan),
      };
    }

    const ticket = ticketById.get(step.ticket_id)!;
    const stepOutPath = join(opts.workDir, step.step_file);

    state.status = "IN_PROGRESS";
    state.stopped_reason = null;
    state.resume_after = null;
    state.in_flight_step = step.step_index;
    if (!persistState(statePath, state)) {
      return earlyFail("write_failed", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }

    const stepResult = await runStructuredSequential({
      jobs: [],
      tickets: [ticket],
      system: step.system,
      presearch: step.system === "no_memory" ? undefined : opts.presearch,
      outPath: stepOutPath,
      usedNeurons: state.current_used_neurons,
      gateUrl: opts.gateUrl,
      benchKey: opts.benchKey,
      model,
      fetch: opts.fetch,
      timeoutMs: opts.timeoutMs,
      now,
      monotonicNow: opts.monotonicNow,
      continueOnInvalid: true,
      sleep: opts.sleep,
    });

    if (isValidUsage(stepResult.used) && stepResult.used >= state.current_used_neurons) {
      state.current_used_neurons = stepResult.used;
    } else if (!isValidUsage(stepResult.used)) {
      state.usage_unknown = true;
    }

    if (stepResult.stopped !== null) {
      const isQuota = stepResult.stopped === "quota_window";
      // Claude 8147005542: 3 attempts with no answer stop in a RESUMABLE state. Usage is known
      // (each failed attempt was charged its ceiling), and the step has no answer yet, so the
      // next start re-runs exactly this step. Only valid if the runner reported a finite usage.
      const isTransportExhausted = stepResult.stopped === TRANSPORT_EXHAUSTED && isValidUsage(stepResult.used);
      if (isTransportExhausted) {
        state.status = "IN_PROGRESS";
        state.stopped_reason = TRANSPORT_EXHAUSTED;
        state.resume_after = null;
        state.in_flight_step = null;
        if (!persistState(statePath, state)) {
          return earlyFail("write_failed", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
        }
        return {
          complete: false,
          stopped: TRANSPORT_EXHAUSTED,
          resume_after: null,
          used: state.current_used_neurons,
          completed_steps: state.completed_steps.length,
          total_steps: plan.total_steps,
          ordered_plan_sha256: plan.ordered_plan_sha256,
          presearch_sha256: presearchSha256,
          state_path: statePath,
          plan_path: planPath,
          outputs_path: outputsPath,
          ...countRetriesBySystem(opts.workDir, plan),
        };
      }
      state.status = isQuota ? "PAUSED_QUOTA" : "STOPPED_ERROR";
      state.stopped_reason = stepResult.stopped;
      state.resume_after = stepResult.resume_after;
      if (!isQuota) {
        state.usage_unknown = true;
      }
      // Keep in_flight_step set on PAUSED_QUOTA (resumable after UTC window/baseline) or STOPPED_ERROR (requires reconciliation).
      if (!persistState(statePath, state)) {
        return earlyFail("write_failed", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps, stepResult.resume_after);
      }
      return {
        complete: false,
        stopped: stepResult.stopped,
        resume_after: stepResult.resume_after,
        used: state.current_used_neurons,
        completed_steps: state.completed_steps.length,
        total_steps: plan.total_steps,
        ordered_plan_sha256: plan.ordered_plan_sha256,
        presearch_sha256: presearchSha256,
        state_path: statePath,
        plan_path: planPath,
        outputs_path: outputsPath,
        ...countRetriesBySystem(opts.workDir, plan),
      };
    }

    const stepFileSha = sha256File(stepOutPath);
    if (!stepFileSha) {
      state.status = "STOPPED_ERROR";
      state.stopped_reason = "committed_step_journal_missing";
      state.usage_unknown = true;
      if (!persistState(statePath, state)) {
        return earlyFail("write_failed", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
      }
      return earlyFail("committed_step_journal_missing", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }

    const stepCandidates =
      step.system === "no_memory"
        ? []
        : (verifiedPresearch.byTicketId.get(step.ticket_id)?.normalized ?? null);
    const stepOutput = stepResult.outputs[0] ?? null;
    const scorerRow = buildScorerAttemptRow({
      case_id: step.ticket_id,
      run: step.run_index,
      system: step.system,
      state: stepOutput !== null ? "COMPLETED" : "UNKNOWN",
      output: stepOutput,
      retrievedCandidates: stepCandidates,
    });

    const outputRecord = {
      type: "controller_step_output",
      ordered_plan_sha256: plan.ordered_plan_sha256,
      presearch_sha256: presearchSha256,
      step_index: step.step_index,
      run_index: step.run_index,
      ticket_index: step.ticket_index,
      ticket_id: step.ticket_id,
      system: step.system,
      model,
      used_after: state.current_used_neurons,
      timing: stepResult.timing,
      output: stepOutput,
      scorer_row: scorerRow,
    };
    const serializedLine = JSON.stringify(outputRecord);
    const outputRecordSha = sha256Utf8(serializedLine);
    try {
      appendFileSync(outputsPath, serializedLine + "\n", "utf8");
    } catch {
      return earlyFail("write_failed", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }

    const outputsFileSha = sha256File(outputsPath);
    if (!outputsFileSha) {
      return earlyFail("write_failed", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }

    state.outputs_file_sha256 = outputsFileSha;
    state.completed_steps.push({
      step_index: step.step_index,
      run_index: step.run_index,
      ticket_index: step.ticket_index,
      ticket_id: step.ticket_id,
      system: step.system,
      step_file: step.step_file,
      step_file_sha256: stepFileSha,
      output_record_sha256: outputRecordSha,
      used_after: state.current_used_neurons,
    });
    completedSet.add(step.step_index);
    state.in_flight_step = null;
    if (!persistState(statePath, state)) {
      return earlyFail("write_failed", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
    }
  }

  // Final completion gate: re-verify ALL committed artifacts before declaring COMPLETE.
  if (state.completed_steps.length !== plan.total_steps) {
    return earlyFail("completion_state_conflict", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
  }
  const finalCheck = verifyCommittedArtifacts(state, plan, opts.workDir, planPath, outputsPath);
  if (!finalCheck.ok) {
    return earlyFail(finalCheck.stop, state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
  }

  state.status = "COMPLETE";
  state.stopped_reason = null;
  state.resume_after = null;
  state.in_flight_step = null;
  if (!persistState(statePath, state)) {
    return earlyFail("write_failed", state.current_used_neurons, plan.ordered_plan_sha256, presearchSha256, state.completed_steps.length, plan.total_steps);
  }

  return {
    complete: true,
    stopped: null,
    resume_after: null,
    used: state.current_used_neurons,
    completed_steps: state.completed_steps.length,
    total_steps: plan.total_steps,
    ordered_plan_sha256: plan.ordered_plan_sha256,
    presearch_sha256: presearchSha256,
    state_path: statePath,
    plan_path: planPath,
    outputs_path: outputsPath,
    ...countRetriesBySystem(opts.workDir, plan),
  };
}

const cliArg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

if (process.argv[1] && /controller\.(ts|js|mjs)$/.test(process.argv[1])) {
  const ticketsPath = cliArg("--tickets");
  const presearchPath = cliArg("--presearch");
  const manifestPath = cliArg("--presearch-manifest");
  const expectedPreSha = cliArg("--presearch-sha256");
  const snapshotBindingPath = cliArg("--snapshot-binding");
  const snapshotPath = cliArg("--snapshot");
  const exportScorerRowsPath = cliArg("--export-scorer-rows");
  const model = cliArg("--model") ?? DEFAULT_MODEL;
  const runsRaw = cliArg("--runs");
  const runs = runsRaw === undefined ? DEFAULT_RUNS : Number(runsRaw);
  const planOnly = process.argv.includes("--plan-only");

  if (!ticketsPath || !presearchPath || !snapshotBindingPath) {
    console.error("need --tickets, --presearch (plus --presearch-manifest or --presearch-sha256), and --snapshot-binding");
    process.exit(2);
  }
  const loadedBinding = loadSnapshotPlanBinding(snapshotBindingPath);
  if (!loadedBinding.ok) {
    console.error(`snapshot binding failed: ${loadedBinding.reason} (${loadedBinding.detail})`);
    process.exit(2);
  }
  const snapshotBinding = loadedBinding.binding;
  if (snapshotPath !== undefined) {
    const loadedSnapshot = loadSeedSnapshot(snapshotPath);
    if (!loadedSnapshot.ok) {
      console.error(`snapshot load failed: ${loadedSnapshot.reason} (${loadedSnapshot.detail})`);
      process.exit(2);
    }
    const preflight = preflightPinnedSnapshot({
      snapshot: loadedSnapshot.snapshot,
      expectedBinding: snapshotBinding,
    });
    if (!preflight.ok) {
      console.error(`snapshot preflight failed: ${preflight.reason} (${preflight.detail})`);
      process.exit(2);
    }
  }

  const rawTickets = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const parsed = parseTicketContainer(rawTickets);
  if (!parsed.ok) {
    console.error(`invalid tickets: ${parsed.reason}`);
    process.exit(2);
  }
  const verified = loadAndVerifyPresearch(
    {
      filePath: presearchPath,
      manifestPath,
      expectedSha256: expectedPreSha,
      expectedSnapshotBinding: snapshotBinding,
      requireSnapshotBinding: true,
    },
    parsed.tickets,
    true,
  );
  if (!verified.ok) {
    console.error(`presearch verification failed: ${verified.stop} (${verified.detail})`);
    process.exit(1);
  }
  if (planOnly) {
    const built = buildControllerPlan({
      tickets: parsed.tickets,
      presearchSha256: verified.fileSha256,
      model,
      runs,
      snapshotBinding,
      requireSnapshotBinding: true,
    });
    if (!built.ok) {
      console.error(`plan failed: ${built.reason}`);
      process.exit(1);
    }
    console.log(JSON.stringify({
      ordered_plan_sha256: built.plan.ordered_plan_sha256,
      presearch_sha256: built.plan.presearch_sha256,
      ticket_input_sha256: built.plan.ticket_input_sha256,
      snapshot_binding: built.plan.snapshot_binding,
      daily_cap_neurons: built.plan.daily_cap_neurons,
      runs: built.plan.runs,
      ticket_count: built.plan.ticket_count,
      total_steps: built.plan.total_steps,
      model: built.plan.model,
    }, null, 2));
    process.exit(0);
  }

  const workDir = cliArg("--work-dir");
  if (exportScorerRowsPath !== undefined) {
    if (!workDir) {
      console.error("need --work-dir with --export-scorer-rows");
      process.exit(2);
    }
    const exported = exportScorerRowsFromController({
      workDir,
      tickets: parsed.tickets,
      presearch: {
        filePath: presearchPath,
        manifestPath,
        expectedSha256: expectedPreSha,
        expectedSnapshotBinding: snapshotBinding,
        requireSnapshotBinding: true,
      },
      snapshotBinding,
      requireSnapshotBinding: true,
      model,
      runs,
    });
    if (!exported.ok) {
      console.error(`export failed: ${exported.stop}`);
      process.exit(1);
    }
    writeFileSync(exportScorerRowsPath, exported.rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    console.log(JSON.stringify({
      ok: true,
      row_count: exported.rows.length,
      ordered_plan_sha256: exported.ordered_plan_sha256,
      presearch_sha256: exported.presearch_sha256,
      snapshot_binding: snapshotBinding,
    }, null, 2));
    process.exit(0);
  }

  const gateUrl = cliArg("--gate-url") ?? process.env.BENCH_GATE_URL;
  const benchKey = process.env.BENCH_KEY;
  const usedRaw = cliArg("--used-neurons");
  const usageBaselineSource = cliArg("--usage-baseline-source");
  if (!workDir || !gateUrl || !benchKey) {
    console.error("need --work-dir --gate-url and BENCH_KEY (or pass --plan-only / --export-scorer-rows)");
    process.exit(2);
  }
  const result = await runTrustedController({
    tickets: parsed.tickets,
    presearch: {
      filePath: presearchPath,
      manifestPath,
      expectedSha256: expectedPreSha,
      expectedSnapshotBinding: snapshotBinding,
      requireSnapshotBinding: true,
    },
    workDir,
    gateUrl,
    benchKey,
    usedNeurons: usedRaw === undefined ? undefined : Number(usedRaw),
    usageBaselineSource,
    snapshotBinding,
    requireSnapshotBinding: true,
    model,
    runs,
  });
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.stopped ? 1 : 0);
}
