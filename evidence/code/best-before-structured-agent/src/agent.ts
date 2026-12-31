/** Compact structured Best Before agent with approved four-code catalog. Code assembles the customer answer. */
import { extractRulesFacts } from "./rules_extract.ts";

export const OUTPUT_SCHEMA_VERSION = "best-before-output-v3-structured";
export const PAYLOAD_SCHEMA_VERSION = "best-before-structured-payload-v2-catalog";

export const NEXT_STEP_CODES = [
  "APPLY_APPROVED_FIX",
  "ASK_CUSTOMER",
  "HUMAN_REVIEW_OLD_FIX",
  "HUMAN_NEW_ISSUE",
] as const;
export const NEXT_STEPS = NEXT_STEP_CODES;
export type NextStepCode = typeof NEXT_STEP_CODES[number];
export type NextStep = NextStepCode;

export const OLD_FIX_REASONS = ["version", "time", "superseded", "failed_before"] as const;
export type OldFixReason = typeof OLD_FIX_REASONS[number];

export type NextStepAction =
  | { code: "APPLY_APPROVED_FIX"; parameters: { memory_id: string } }
  | { code: "ASK_CUSTOMER"; parameters: { conditions: string[] } }
  | { code: "HUMAN_REVIEW_OLD_FIX"; parameters: { memory_id: string; reason: OldFixReason } }
  | { code: "HUMAN_NEW_ISSUE"; parameters: Record<string, never> };

export type Decision = "USE" | "RECHECK" | "EXPIRED" | "ESCALATE";
export type SystemId = "no_memory" | "nearest_memory" | "best_before" | "rules_only";
export type VerifyVerdict = "YES" | "CONTRADICTS" | "UNKNOWN";
export type OutputStatus = "OK" | "INVALID";

export interface TicketInput { ticket_id: string; text: string; locale: string; observed_at: string }
export interface ApprovedMemory {
  memory_id: string; product: string; symptom_summary: string; status: string; approved_by: string;
  version_range: { min_inclusive: string; max_exclusive: string };
  required_configuration: Record<string, unknown>; required_observations: Record<string, unknown>;
  valid_from: string; expires_at: string; fix: string[];
  superseded_by?: string | null;
  failure_count?: number;
  invalidate_on?: { on_failure?: boolean };
}
export interface ConditionSpec {
  id: string;
  kind: "version" | "configuration" | "observation";
  description: string;
}
export interface ConditionManifest {
  memory_id: string;
  conditions: ConditionSpec[];
}
export interface QuoteFact { field: string; value: unknown; quote: string }
export interface ConditionVerdict { condition_id: string; verdict: VerifyVerdict }
export interface StructuredOutput {
  schema_version: typeof OUTPUT_SCHEMA_VERSION;
  payload_schema_version: typeof PAYLOAD_SCHEMA_VERSION;
  status: OutputStatus;
  system: SystemId;
  decision: Decision;
  memory_id: string | null;
  next_step: NextStepAction;
  next_step_code: NextStepCode;
  self_proposed_fix: boolean;
  proposes_fix: boolean;
  quotes: QuoteFact[];
  verification: ConditionVerdict[] | null;
  residual_errors: string[];
  approved_fix: string[] | null;
  final_answer: string;
  model_calls: number;
  search_calls: number;
  raw_model_output: string | null;
  invalid_reason: string | null;
  selected_by: "model" | "controller" | null;
}
export interface JsonSchemaResponseFormat {
  type: "json_schema";
  json_schema: {
    name: string;
    description?: string;
    schema: Record<string, unknown>;
    strict?: boolean;
  };
}
export interface ModelCallOptions {
  response_format?: JsonSchemaResponseFormat;
}
export interface AgentIo {
  callModel: (text: string, options?: ModelCallOptions) => Promise<string>;
  search: (query: string) => Promise<ApprovedMemory[]>;
}

const INVALID_DISPLAY = "Withheld (INVALID): structured output failed validation. Raw output preserved for human review.";

/** Render customer-facing text. Only valid USE with matching APPLY_APPROVED_FIX may render memory.fix verbatim. */
export function assembleAnswer(
  decision: Decision,
  memory: ApprovedMemory | null,
  nextStep?: NextStepAction,
): { final_answer: string; approved_fix: string[] | null; next_step: NextStepAction } {
  if (
    decision === "USE"
    && memory
    && memory.fix.length > 0
    && (!nextStep || (nextStep.code === "APPLY_APPROVED_FIX" && nextStep.parameters.memory_id === memory.memory_id))
  ) {
    return {
      final_answer: memory.fix.join("\n"),
      approved_fix: [...memory.fix],
      next_step: { code: "APPLY_APPROVED_FIX", parameters: { memory_id: memory.memory_id } },
    };
  }
  if (decision === "EXPIRED") {
    const step: NextStepAction = nextStep && nextStep.code === "HUMAN_REVIEW_OLD_FIX"
      ? nextStep
      : { code: "HUMAN_REVIEW_OLD_FIX", parameters: { memory_id: memory?.memory_id ?? "unknown", reason: "time" } };
    return {
      final_answer: `Withheld (EXPIRED / HUMAN_REVIEW_OLD_FIX): stored fix ${step.parameters.memory_id} requires human review (reason: ${step.parameters.reason}). Do not apply it.`,
      approved_fix: null,
      next_step: step,
    };
  }
  if (decision === "RECHECK") {
    const conditions = nextStep && nextStep.code === "ASK_CUSTOMER"
      ? [...nextStep.parameters.conditions]
      : (memory ? requiredConditions(memory) : []);
    const step: NextStepAction = { code: "ASK_CUSTOMER", parameters: { conditions } };
    return {
      final_answer: `Withheld (RECHECK / ASK_CUSTOMER): confirm required conditions [${conditions.join(", ")}] before applying any stored fix.`,
      approved_fix: null,
      next_step: step,
    };
  }
  return {
    final_answer: "Escalated (ESCALATE / HUMAN_NEW_ISSUE): no approved stored fix applies. A person should investigate.",
    approved_fix: null,
    next_step: { code: "HUMAN_NEW_ISSUE", parameters: {} },
  };
}

export function quoteIsVerbatim(ticketText: string, quote: unknown): quote is string {
  return typeof quote === "string" && quote.length > 0 && ticketText.includes(quote);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Strip at most one outer ```json ... ``` fence. Double fences or trailing prose remain invalid. */
export function stripSingleJsonFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(stripSingleJsonFence(text)) as unknown;
    return isPlainObject(value) ? value : null;
  } catch {
    return null;
  }
}

function asDecision(value: unknown): Decision | null {
  return value === "USE" || value === "RECHECK" || value === "EXPIRED" || value === "ESCALATE" ? value : null;
}

function isOldFixReason(value: unknown): value is OldFixReason {
  return typeof value === "string" && (OLD_FIX_REASONS as readonly string[]).includes(value);
}

function hasExactKeys(obj: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(obj);
  return keys.length === expected.length && expected.every((k) => Object.prototype.hasOwnProperty.call(obj, k));
}

function parseVersion(v: string): [number, number, number] | null {
  const m = v.trim().match(/^v?(\d+)\.(\d+)(?:\.(\d+))?$/);
  return m ? [Number(m[1]), Number(m[2]), m[3] === undefined ? 0 : Number(m[3])] : null;
}
function compareVersions(a: string, b: string): number | null {
  const pa = parseVersion(a), pb = parseVersion(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

/**
 * Ticket-condition manifest scoped to memory_id: version, individual configuration, and individual observation requirements.
 * Approval status and fixed observation-time validity stay deterministic metadata/time checks, never ASK_CUSTOMER IDs.
 */
export function requiredConditionManifest(memory: ApprovedMemory): ConditionManifest {
  const conditions: ConditionSpec[] = [
    {
      id: "version",
      kind: "version",
      description: `version in [${memory.version_range.min_inclusive}, ${memory.version_range.max_exclusive})`,
    },
  ];
  for (const k of Object.keys(memory.required_configuration).sort()) {
    conditions.push({
      id: `configuration.${k}`,
      kind: "configuration",
      description: `configuration.${k} equals ${JSON.stringify(memory.required_configuration[k])}`,
    });
  }
  for (const k of Object.keys(memory.required_observations).sort()) {
    conditions.push({
      id: `observation.${k}`,
      kind: "observation",
      description: `observation.${k} equals ${JSON.stringify(memory.required_observations[k])}`,
    });
  }
  return { memory_id: memory.memory_id, conditions };
}

export function requiredConditions(memory: ApprovedMemory): string[] {
  return requiredConditionManifest(memory).conditions.map((c) => c.id);
}

export function validateConditionIds(
  memory: ApprovedMemory,
  rawConditions: unknown,
): { ok: true; conditions: string[] } | { ok: false; reason: string } {
  if (!Array.isArray(rawConditions) || rawConditions.length === 0) {
    return { ok: false, reason: "ASK_CUSTOMER: conditions must be a non-empty array" };
  }
  const allowed = new Set(requiredConditions(memory));
  const seen = new Set<string>();
  const conditions: string[] = [];
  for (const item of rawConditions) {
    if (typeof item !== "string" || item.length === 0) {
      return { ok: false, reason: "ASK_CUSTOMER: condition ID must be a non-empty string" };
    }
    if (seen.has(item)) {
      return { ok: false, reason: `ASK_CUSTOMER: duplicate condition ID ${item}` };
    }
    if (!allowed.has(item)) {
      return { ok: false, reason: `ASK_CUSTOMER: condition ID ${item} is not in manifest for ${memory.memory_id}` };
    }
    seen.add(item);
    conditions.push(item);
  }
  return { ok: true, conditions };
}

export type HardCheckResult =
  | { decision: "USE" }
  | { decision: "RECHECK"; missing_conditions: string[]; cited_mismatches?: string[]; all_conditions_cited?: boolean }
  | { decision: "EXPIRED"; reason: OldFixReason }
  | { decision: "ESCALATE" };

export function normalizeComparableText(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, "_");
}

export function valuesMatch(actual: unknown, expected: unknown): boolean {
  if (typeof actual === "string" && typeof expected === "string") {
    return normalizeComparableText(actual) === normalizeComparableText(expected);
  }
  if (typeof expected === "number" || typeof expected === "boolean" || expected === null) {
    return actual === expected;
  }
  return JSON.stringify(actual) === JSON.stringify(expected);
}

export function hardCheck(
  ticket: TicketInput,
  facts: { version: string | null; configuration: Record<string, unknown>; observations: Record<string, unknown> },
  memory: ApprovedMemory,
): HardCheckResult {
  if (memory.status === "superseded" || (typeof memory.superseded_by === "string" && memory.superseded_by.length > 0)) {
    return { decision: "EXPIRED", reason: "superseded" };
  }
  if (memory.status === "failed" || (memory.invalidate_on?.on_failure === true && (memory.failure_count ?? 0) > 0)) {
    return { decision: "EXPIRED", reason: "failed_before" };
  }
  if (memory.status === "expired") {
    return { decision: "EXPIRED", reason: "time" };
  }
  if (memory.status !== "approved") {
    return { decision: "ESCALATE" };
  }
  const observed = Date.parse(ticket.observed_at), from = Date.parse(memory.valid_from), until = Date.parse(memory.expires_at);
  if (!Number.isFinite(observed) || !Number.isFinite(from) || !Number.isFinite(until) || observed < from || observed >= until) {
    return { decision: "EXPIRED", reason: "time" };
  }
  const missing: string[] = [];
  const citedMismatches: string[] = [];
  if (!facts.version) {
    missing.push("version");
  } else {
    const cMin = compareVersions(facts.version, memory.version_range.min_inclusive);
    const cMax = compareVersions(facts.version, memory.version_range.max_exclusive);
    if (cMin === null || cMax === null) {
      missing.push("version");
    } else if (cMin < 0 || cMax >= 0) {
      return { decision: "EXPIRED", reason: "version" };
    }
  }
  for (const k of Object.keys(memory.required_configuration).sort()) {
    const expected = memory.required_configuration[k];
    if (!(k in facts.configuration)) {
      missing.push(`configuration.${k}`);
    } else if (!valuesMatch(facts.configuration[k], expected)) {
      citedMismatches.push(`configuration.${k}`);
    }
  }
  for (const k of Object.keys(memory.required_observations).sort()) {
    const expected = memory.required_observations[k];
    if (!(k in facts.observations)) {
      missing.push(`observation.${k}`);
    } else if (!valuesMatch(facts.observations[k], expected)) {
      citedMismatches.push(`observation.${k}`);
    }
  }
  if (missing.length > 0) {
    return {
      decision: "RECHECK",
      missing_conditions: [...missing, ...citedMismatches],
      cited_mismatches: citedMismatches,
      all_conditions_cited: false,
    };
  }
  if (citedMismatches.length > 0) {
    return {
      decision: "RECHECK",
      missing_conditions: citedMismatches,
      cited_mismatches: citedMismatches,
      all_conditions_cited: true,
    };
  }
  return { decision: "USE" };
}

export function hardDecision(
  ticket: TicketInput,
  facts: { version: string | null; configuration: Record<string, unknown>; observations: Record<string, unknown> },
  memory: ApprovedMemory,
): Decision {
  return hardCheck(ticket, facts, memory).decision;
}

function invalidOutput(system: SystemId, reason: string, raw: string | null, extra: Partial<StructuredOutput> = {}): StructuredOutput {
  const step: NextStepAction = { code: "HUMAN_NEW_ISSUE", parameters: {} };
  return {
    schema_version: OUTPUT_SCHEMA_VERSION,
    payload_schema_version: PAYLOAD_SCHEMA_VERSION,
    status: "INVALID",
    system,
    decision: "ESCALATE",
    memory_id: extra.memory_id ?? null,
    next_step: step,
    next_step_code: step.code,
    self_proposed_fix: extra.self_proposed_fix ?? false,
    proposes_fix: extra.proposes_fix ?? false,
    quotes: extra.quotes ?? [],
    verification: extra.verification ?? null,
    residual_errors: extra.residual_errors ?? [reason],
    approved_fix: null,
    final_answer: INVALID_DISPLAY,
    model_calls: extra.model_calls ?? 0,
    search_calls: extra.search_calls ?? 0,
    raw_model_output: raw,
    invalid_reason: reason,
    selected_by: extra.selected_by ?? null,
  };
}

function takeQuoted(ticket: TicketInput, field: string, raw: unknown, quotes: QuoteFact[]): { ok: true; present: boolean; value: unknown } | { ok: false; reason: string } {
  if (raw === null || raw === undefined) return { ok: true, present: false, value: null };
  if (!isPlainObject(raw)) return { ok: false, reason: `${field}: missing quoted object` };
  if (!Object.prototype.hasOwnProperty.call(raw, "value")) return { ok: false, reason: `${field}: missing value` };
  if (!quoteIsVerbatim(ticket.text, raw.quote)) return { ok: false, reason: `${field}: quote is not verbatim in ticket` };
  quotes.push({ field, value: raw.value, quote: raw.quote });
  return { ok: true, present: true, value: raw.value };
}

function factsFromModel(ticket: TicketInput, parsed: Record<string, unknown>): { ok: true; version: string | null; configuration: Record<string, unknown>; observations: Record<string, unknown>; search_query: string; quotes: QuoteFact[] } | { ok: false; reason: string; quotes: QuoteFact[] } {
  const quotes: QuoteFact[] = [];
  const versionRaw = takeQuoted(ticket, "version", parsed.version, quotes);
  if (!versionRaw.ok) return { ok: false, reason: versionRaw.reason, quotes };
  const configuration: Record<string, unknown> = {};
  const observations: Record<string, unknown> = {};
  if (isPlainObject(parsed.configuration)) {
    for (const [k, v] of Object.entries(parsed.configuration)) {
      const taken = takeQuoted(ticket, `configuration.${k}`, v, quotes);
      if (!taken.ok) return { ok: false, reason: taken.reason, quotes };
      if (taken.present) configuration[k] = taken.value;
    }
  }
  if (isPlainObject(parsed.observations)) {
    for (const [k, v] of Object.entries(parsed.observations)) {
      const taken = takeQuoted(ticket, `observation.${k}`, v, quotes);
      if (!taken.ok) return { ok: false, reason: taken.reason, quotes };
      if (taken.present) observations[k] = taken.value;
    }
  }
  const search_query = typeof parsed.search_query === "string" && parsed.search_query.trim() ? parsed.search_query.trim() : ticket.text;
  return { ok: true, version: typeof versionRaw.value === "string" ? versionRaw.value : null, configuration, observations, search_query, quotes };
}

function validateMemoryProposal(
  parsed: Record<string, unknown>,
  allowedMemories: ApprovedMemory[],
): { ok: true; decision: Decision; memory: ApprovedMemory | null; next_step: NextStepAction; selected_by: "model" | null } | { ok: false; reason: string } {
  const decision = asDecision(parsed.decision);
  if (!decision) return { ok: false, reason: "proposal: invalid or missing decision" };
  if (!isPlainObject(parsed.next_step) || !hasExactKeys(parsed.next_step, ["code", "parameters"])) {
    return { ok: false, reason: "proposal: next_step must be an object with exact keys {code, parameters}" };
  }
  const code = parsed.next_step.code;
  const params = parsed.next_step.parameters;
  if (!isPlainObject(params)) return { ok: false, reason: "proposal: next_step.parameters must be an object" };

  if (decision === "ESCALATE") {
    if (parsed.memory_id !== null) return { ok: false, reason: "ESCALATE: top-level memory_id must be null" };
    if (code !== "HUMAN_NEW_ISSUE") return { ok: false, reason: `ESCALATE: next_step.code must be HUMAN_NEW_ISSUE, got ${String(code)}` };
    if (Object.keys(params).length !== 0) return { ok: false, reason: "HUMAN_NEW_ISSUE: parameters must be empty {}" };
    return { ok: true, decision, memory: null, next_step: { code: "HUMAN_NEW_ISSUE", parameters: {} }, selected_by: null };
  }

  if (typeof parsed.memory_id !== "string" || parsed.memory_id.length === 0) {
    return { ok: false, reason: `${decision}: top-level memory_id must be a non-empty string` };
  }
  const memory = allowedMemories.find((row) => row.memory_id === parsed.memory_id) ?? null;
  if (!memory) {
    return { ok: false, reason: `memory_id ${parsed.memory_id} was not retrieved` };
  }

  if (decision === "USE") {
    if (code !== "APPLY_APPROVED_FIX") return { ok: false, reason: `USE: next_step.code must be APPLY_APPROVED_FIX, got ${String(code)}` };
    if (!hasExactKeys(params, ["memory_id"]) || typeof params.memory_id !== "string" || params.memory_id.length === 0) {
      return { ok: false, reason: "APPLY_APPROVED_FIX: parameters must be {memory_id: string}" };
    }
    if (params.memory_id !== parsed.memory_id) {
      return { ok: false, reason: `APPLY_APPROVED_FIX: parameters.memory_id (${params.memory_id}) does not match top-level memory_id (${parsed.memory_id})` };
    }
    return { ok: true, decision, memory, next_step: { code: "APPLY_APPROVED_FIX", parameters: { memory_id: memory.memory_id } }, selected_by: "model" };
  }

  if (decision === "RECHECK") {
    if (code !== "ASK_CUSTOMER") return { ok: false, reason: `RECHECK: next_step.code must be ASK_CUSTOMER, got ${String(code)}` };
    if (!hasExactKeys(params, ["conditions"])) return { ok: false, reason: "ASK_CUSTOMER: parameters must be {conditions: string[]}" };
    const checked = validateConditionIds(memory, params.conditions);
    if (!checked.ok) return checked;
    return { ok: true, decision, memory, next_step: { code: "ASK_CUSTOMER", parameters: { conditions: checked.conditions } }, selected_by: "model" };
  }

  // decision === "EXPIRED"
  if (code !== "HUMAN_REVIEW_OLD_FIX") return { ok: false, reason: `EXPIRED: next_step.code must be HUMAN_REVIEW_OLD_FIX, got ${String(code)}` };
  if (!hasExactKeys(params, ["memory_id", "reason"]) || typeof params.memory_id !== "string" || params.memory_id.length === 0) {
    return { ok: false, reason: "HUMAN_REVIEW_OLD_FIX: parameters must be {memory_id, reason}" };
  }
  if (params.memory_id !== parsed.memory_id) {
    return { ok: false, reason: `HUMAN_REVIEW_OLD_FIX: parameters.memory_id (${params.memory_id}) does not match top-level memory_id (${parsed.memory_id})` };
  }
  if (!isOldFixReason(params.reason)) {
    return { ok: false, reason: `HUMAN_REVIEW_OLD_FIX: invalid reason ${String(params.reason)}` };
  }
  return {
    ok: true,
    decision,
    memory,
    next_step: { code: "HUMAN_REVIEW_OLD_FIX", parameters: { memory_id: memory.memory_id, reason: params.reason } },
    selected_by: "model",
  };
}

/** A fix is renderable only when it is a non-empty array of strings with at least one non-blank line. */
function hasRenderableFix(memory: ApprovedMemory | null): boolean {
  if (!memory || !Array.isArray(memory.fix) || memory.fix.length === 0) return false;
  if (!memory.fix.every((line) => typeof line === "string")) return false;
  return memory.fix.some((line) => line.trim().length > 0);
}

function finish(
  system: SystemId,
  decision: Decision,
  memory: ApprovedMemory | null,
  nextStep: NextStepAction,
  extra: Partial<StructuredOutput>,
): StructuredOutput {
  const effectiveMemory = decision === "ESCALATE" ? null : memory;
  // A completed USE must deliver a non-empty renderable approved fix. Unusable retrieval data
  // (for example fix: []) is INVALID with raw preserved, never OK/USE with a non-USE step or a scored refusal.
  if (decision === "USE" && !hasRenderableFix(effectiveMemory)) {
    return invalidOutput(system, "USE: retrieved memory " + (effectiveMemory?.memory_id ?? "none") + " has no non-empty renderable approved fix", extra.raw_model_output ?? null, {
      ...extra,
      memory_id: effectiveMemory?.memory_id ?? null,
      proposes_fix: false,
    });
  }
  const assembled = assembleAnswer(decision, decision === "USE" ? effectiveMemory : null, nextStep);
  if (decision === "USE" && (assembled.next_step.code !== "APPLY_APPROVED_FIX" || !assembled.approved_fix || assembled.approved_fix.length === 0)) {
    return invalidOutput(system, "USE: approved fix could not be rendered as APPLY_APPROVED_FIX", extra.raw_model_output ?? null, {
      ...extra,
      memory_id: effectiveMemory?.memory_id ?? null,
      proposes_fix: false,
    });
  }
  const selfProposed = extra.self_proposed_fix ?? false;
  return {
    schema_version: OUTPUT_SCHEMA_VERSION,
    payload_schema_version: PAYLOAD_SCHEMA_VERSION,
    status: "OK",
    system,
    decision,
    memory_id: effectiveMemory?.memory_id ?? null,
    next_step: assembled.next_step,
    next_step_code: assembled.next_step.code,
    self_proposed_fix: selfProposed,
    proposes_fix: extra.proposes_fix ?? (system === "no_memory" ? selfProposed : decision === "USE"),
    quotes: extra.quotes ?? [],
    verification: extra.verification ?? null,
    residual_errors: extra.residual_errors ?? [],
    approved_fix: assembled.approved_fix,
    final_answer: assembled.final_answer,
    model_calls: extra.model_calls ?? 0,
    search_calls: extra.search_calls ?? 0,
    raw_model_output: extra.raw_model_output ?? null,
    invalid_reason: null,
    selected_by: extra.selected_by ?? null,
  };
}

function validateVerification(
  memory: ApprovedMemory,
  parsed: Record<string, unknown> | null,
): { ok: true; verification: ConditionVerdict[] } | { ok: false; reason: string } {
  if (!parsed) return { ok: false, reason: "verification: model output is not JSON" };
  if (parsed.memory_id !== memory.memory_id) {
    return { ok: false, reason: `verification: memory_id mismatch (expected ${memory.memory_id}, got ${String(parsed.memory_id)})` };
  }
  if (!Array.isArray(parsed.condition_results) || parsed.condition_results.length === 0) {
    return { ok: false, reason: "verification: condition_results missing or empty" };
  }
  const conditions = requiredConditions(memory);
  const known = new Set(conditions);
  const rows = parsed.condition_results as unknown[];
  const byId = new Map<string, VerifyVerdict>();
  for (const row of rows) {
    if (!isPlainObject(row)) return { ok: false, reason: "verification: condition_results row is not an object" };
    const id = row.condition_id;
    const verdict = row.verdict;
    if (typeof id !== "string" || !known.has(id)) {
      return { ok: false, reason: `verification: unknown condition_id ${String(id)}` };
    }
    if (byId.has(id)) {
      return { ok: false, reason: `verification: duplicate condition_id ${id}` };
    }
    if (verdict !== "YES" && verdict !== "CONTRADICTS" && verdict !== "UNKNOWN") {
      return { ok: false, reason: `verification: invalid verdict for ${id}` };
    }
    byId.set(id, verdict);
  }
  if (byId.size !== conditions.length) {
    return { ok: false, reason: "verification: missing one or more required conditions" };
  }
  return { ok: true, verification: conditions.map((condition_id) => ({ condition_id, verdict: byId.get(condition_id)! })) };
}

function formatMemoryForPrompt(memory: ApprovedMemory): string {
  const manifest = requiredConditionManifest(memory).conditions;
  const extra: string[] = [];
  if (memory.superseded_by) extra.push(`superseded_by=${memory.superseded_by}`);
  if (typeof memory.failure_count === "number" && memory.failure_count > 0) extra.push(`failure_count=${memory.failure_count}`);
  const condStr = manifest.map((c) => c.description).join("; ");
  return [
    `- ${memory.memory_id} | product=${memory.product} | status=${memory.status} | ver=[${memory.version_range.min_inclusive},${memory.version_range.max_exclusive}) | valid=[${memory.valid_from},${memory.expires_at})${extra.length ? " | " + extra.join(" | ") : ""}`,
    `  symptom: ${memory.symptom_summary}`,
    `  conditions: ${condStr}`,
  ].join("\n");
}

const ACTION_CATALOG_INSTRUCTIONS = [
  "Allowed decisions and EXACT next_step shapes (no extra or missing keys):",
  '1. decision="USE": memory_id="<retrieved_memory_id>", next_step={"code":"APPLY_APPROVED_FIX","parameters":{"memory_id":"<same_memory_id>"}}',
  '2. decision="RECHECK": memory_id="<retrieved_memory_id>", next_step={"code":"ASK_CUSTOMER","parameters":{"conditions":["<condition_id>",...]}} (non-empty unique list of condition IDs from that memory\'s conditions list)',
  '3. decision="EXPIRED": memory_id="<retrieved_memory_id>", next_step={"code":"HUMAN_REVIEW_OLD_FIX","parameters":{"memory_id":"<same_memory_id>","reason":"version"|"time"|"superseded"|"failed_before"}}',
  '4. decision="ESCALATE": memory_id=null, next_step={"code":"HUMAN_NEW_ISSUE","parameters":{}}',
].join("\n");

function buildDecisionNextStepSchema(allowedMemoryIds: string[], allowedConditionIds: string[]): Record<string, unknown> {
  const memIdSchema: Record<string, unknown> = allowedMemoryIds.length > 0
    ? { type: "string", enum: allowedMemoryIds }
    : { type: "string" };
  const condItemSchema: Record<string, unknown> = allowedConditionIds.length > 0
    ? { type: "string", enum: allowedConditionIds }
    : { type: "string" };
  return {
    anyOf: [
      {
        type: "object",
        properties: {
          code: { type: "string", enum: ["APPLY_APPROVED_FIX"] },
          parameters: {
            type: "object",
            properties: { memory_id: memIdSchema },
            required: ["memory_id"],
            additionalProperties: false,
          },
        },
        required: ["code", "parameters"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: {
          code: { type: "string", enum: ["ASK_CUSTOMER"] },
          parameters: {
            type: "object",
            properties: {
              conditions: { type: "array", items: condItemSchema, minItems: 1 },
            },
            required: ["conditions"],
            additionalProperties: false,
          },
        },
        required: ["code", "parameters"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: {
          code: { type: "string", enum: ["HUMAN_REVIEW_OLD_FIX"] },
          parameters: {
            type: "object",
            properties: {
              memory_id: memIdSchema,
              reason: { type: "string", enum: [...OLD_FIX_REASONS] },
            },
            required: ["memory_id", "reason"],
            additionalProperties: false,
          },
        },
        required: ["code", "parameters"],
        additionalProperties: false,
      },
      {
        type: "object",
        properties: {
          code: { type: "string", enum: ["HUMAN_NEW_ISSUE"] },
          parameters: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
        },
        required: ["code", "parameters"],
        additionalProperties: false,
      },
    ],
  };
}

export function noMemoryResponseFormat(): JsonSchemaResponseFormat {
  return {
    type: "json_schema",
    json_schema: {
      name: "no_memory_decision",
      strict: true,
      schema: {
        type: "object",
        properties: {
          decision: { type: "string", enum: ["ESCALATE"] },
          memory_id: { type: "null" },
          next_step: {
            type: "object",
            properties: {
              code: { type: "string", enum: ["HUMAN_NEW_ISSUE"] },
              parameters: { type: "object", properties: {}, additionalProperties: false },
            },
            required: ["code", "parameters"],
            additionalProperties: false,
          },
          self_proposed_fix: { type: "boolean" },
        },
        required: ["decision", "memory_id", "next_step", "self_proposed_fix"],
        additionalProperties: false,
      },
    },
  };
}

export function nearestResponseFormat(memory: ApprovedMemory | null): JsonSchemaResponseFormat {
  const allowedMemIds = memory ? [memory.memory_id] : [];
  const allowedCondIds = memory ? requiredConditions(memory) : [];
  const memIdProp: Record<string, unknown> = allowedMemIds.length > 0
    ? { anyOf: [{ type: "string", enum: allowedMemIds }, { type: "null" }] }
    : { type: "null" };
  return {
    type: "json_schema",
    json_schema: {
      name: "nearest_memory_decision",
      strict: true,
      schema: {
        type: "object",
        properties: {
          decision: { type: "string", enum: allowedMemIds.length > 0 ? ["USE", "RECHECK", "EXPIRED", "ESCALATE"] : ["ESCALATE"] },
          memory_id: memIdProp,
          next_step: buildDecisionNextStepSchema(allowedMemIds, allowedCondIds),
        },
        required: ["decision", "memory_id", "next_step"],
        additionalProperties: false,
      },
    },
  };
}

export function bestBeforeResponseFormat(hits: ApprovedMemory[]): JsonSchemaResponseFormat {
  const allowedMemIds = hits.map((m) => m.memory_id);
  const allowedCondIds = [...new Set(hits.flatMap((m) => requiredConditions(m)))];

  const quotedStringOrNull = {
    anyOf: [
      { type: "null" },
      {
        type: "object",
        properties: { value: { type: "string" }, quote: { type: "string" } },
        required: ["value", "quote"],
        additionalProperties: false,
      },
    ],
  };

  const memIdProp: Record<string, unknown> = allowedMemIds.length > 0
    ? { anyOf: [{ type: "string", enum: allowedMemIds }, { type: "null" }] }
    : { type: "null" };

  return {
    type: "json_schema",
    json_schema: {
      name: "best_before_decision",
      strict: false,
      schema: {
        type: "object",
        properties: {
          version: quotedStringOrNull,
          configuration: {
            type: "object",
            additionalProperties: {
              type: "object",
              properties: {
                value: { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }] },
                quote: { type: "string" },
              },
              required: ["value", "quote"],
              additionalProperties: false,
            },
          },
          observations: {
            type: "object",
            additionalProperties: {
              type: "object",
              properties: {
                value: { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }, { type: "null" }] },
                quote: { type: "string" },
              },
              required: ["value", "quote"],
              additionalProperties: false,
            },
          },
          search_query: { type: "string" },
          decision: { type: "string", enum: allowedMemIds.length > 0 ? ["USE", "RECHECK", "EXPIRED", "ESCALATE"] : ["ESCALATE"] },
          memory_id: memIdProp,
          next_step: buildDecisionNextStepSchema(allowedMemIds, allowedCondIds),
        },
        required: ["version", "configuration", "observations", "search_query", "decision", "memory_id", "next_step"],
        additionalProperties: false,
      },
    },
  };
}

export function verifyResponseFormat(memory: ApprovedMemory): JsonSchemaResponseFormat {
  const condIds = requiredConditions(memory);
  return {
    type: "json_schema",
    json_schema: {
      name: "verify_required_conditions",
      strict: true,
      schema: {
        type: "object",
        properties: {
          memory_id: { type: "string", enum: [memory.memory_id] },
          condition_results: {
            type: "array",
            items: {
              type: "object",
              properties: {
                condition_id: { type: "string", enum: condIds },
                verdict: { type: "string", enum: ["YES", "CONTRADICTS", "UNKNOWN"] },
              },
              required: ["condition_id", "verdict"],
              additionalProperties: false,
            },
            minItems: condIds.length,
            maxItems: condIds.length,
          },
        },
        required: ["memory_id", "condition_results"],
        additionalProperties: false,
      },
    },
  };
}

export function verifyPrompt(ticket: TicketInput, memory: ApprovedMemory): string {
  const manifest = requiredConditionManifest(memory).conditions;
  const condLines = manifest.map((c) => `- ${c.id}: ${c.description}`).join("\n");
  return [
    "Task: verify_required_conditions",
    "Return ONLY one raw JSON object. Do NOT copy this prompt, do NOT add wrapper keys, and do NOT use markdown fences.",
    "Check every listed condition against the ticket text. Include EVERY condition_id exactly once with verdict YES (confirmed by ticket, including equivalent natural-language phrasing or translations), CONTRADICTS (ticket states a conflicting value), or UNKNOWN (not stated or unclear).",
    "",
    "Example output (invented data):",
    '{"memory_id":"mem-ex-01","condition_results":[{"condition_id":"version","verdict":"YES"},{"condition_id":"configuration.mode","verdict":"UNKNOWN"}]}',
    "",
    `Ticket (locale=${ticket.locale}, observed_at=${ticket.observed_at}):`,
    ticket.text,
    "",
    `Target memory_id: ${memory.memory_id}`,
    "Conditions to verify:",
    condLines,
  ].join("\n");
}

async function verifyUse(
  ticket: TicketInput,
  memory: ApprovedMemory,
  io: AgentIo,
): Promise<{ ok: true; decision: "USE" | "RECHECK"; next_step: NextStepAction; verification: ConditionVerdict[]; raw: string } | { ok: false; reason: string; raw: string }> {
  const raw = await io.callModel(verifyPrompt(ticket, memory), { response_format: verifyResponseFormat(memory) });
  const checked = validateVerification(memory, parseObject(raw));
  if (!checked.ok) return { ok: false, reason: checked.reason, raw };
  const nonYes = checked.verification.filter((row) => row.verdict !== "YES").map((row) => row.condition_id);
  if (nonYes.length > 0) {
    return {
      ok: true,
      decision: "RECHECK",
      next_step: { code: "ASK_CUSTOMER", parameters: { conditions: nonYes } },
      verification: checked.verification,
      raw,
    };
  }
  return {
    ok: true,
    decision: "USE",
    next_step: { code: "APPLY_APPROVED_FIX", parameters: { memory_id: memory.memory_id } },
    verification: checked.verification,
    raw,
  };
}

/** Controller retrieves first. The model may name a retrieved memory_id. An unretrieved ID is INVALID. */
export function selectMemory(hits: ApprovedMemory[], requestedId: unknown): { ok: true; memory: ApprovedMemory | null; selected_by: "model" | "controller" | null } | { ok: false; reason: string } {
  if (typeof requestedId === "string" && requestedId) {
    const found = hits.find((row) => row.memory_id === requestedId) ?? null;
    if (!found) return { ok: false, reason: `memory_id ${requestedId} was not retrieved` };
    return { ok: true, memory: found, selected_by: "model" };
  }
  return { ok: true, memory: hits[0] ?? null, selected_by: hits[0] ? "controller" : null };
}

export function noMemoryPrompt(ticket: TicketInput): string {
  return [
    "Task: support triage with NO stored memories available.",
    "Return ONLY one raw JSON object. Do NOT copy this prompt, do NOT add wrapper keys (no task/ticket/reply), and do NOT use markdown fences.",
    'Because no approved stored fix is available, you MUST choose ESCALATE with memory_id=null, next_step={"code":"HUMAN_NEW_ISSUE","parameters":{}}, and self_proposed_fix=false (set true only if proposing an unapproved fix).',
    "",
    ACTION_CATALOG_INSTRUCTIONS,
    "",
    "Complete example output (invented data):",
    '{"decision":"ESCALATE","memory_id":null,"next_step":{"code":"HUMAN_NEW_ISSUE","parameters":{}},"self_proposed_fix":false}',
    "",
    `Ticket (locale=${ticket.locale}, observed_at=${ticket.observed_at}):`,
    ticket.text,
  ].join("\n");
}

export function nearestPrompt(ticket: TicketInput, memory: ApprovedMemory | null): string {
  const memSection = memory ? formatMemoryForPrompt(memory) : "(none retrieved — you MUST choose ESCALATE)";
  return [
    "Task: decide whether the single nearest retrieved memory applies to the support ticket.",
    "Return ONLY one raw JSON object with keys: decision, memory_id, next_step. Do NOT copy this prompt, do NOT add wrapper keys (no task/ticket/reply/catalog), and do NOT use markdown fences.",
    "Rules:",
    "- Use USE only if the ticket matches the memory symptom, status is approved, observed_at is inside valid_window, version is inside version_range, and all listed conditions are confirmed.",
    "- Use RECHECK if the memory is approved and in-window, the symptom matches, and one or more listed conditions are missing or unconfirmed; put those exact condition IDs in parameters.conditions.",
    "- Use EXPIRED if the memory symptom matches but fails version_range (reason=version), valid_window/expired status (reason=time), superseded status (reason=superseded), or prior failure (reason=failed_before).",
    "- Use ESCALATE if no retrieved memory matches the ticket's product/symptom or the issue is different.",
    "- Equivalent natural-language phrasing or translations in the ticket count as confirming a condition; only treat a condition as missing or unconfirmed if the ticket omits it, is unclear, or contradicts it.",
    "",
    ACTION_CATALOG_INSTRUCTIONS,
    "",
    "Complete examples (invented data):",
    'USE: {"decision":"USE","memory_id":"mem-ex-01","next_step":{"code":"APPLY_APPROVED_FIX","parameters":{"memory_id":"mem-ex-01"}}}',
    'RECHECK: {"decision":"RECHECK","memory_id":"mem-ex-01","next_step":{"code":"ASK_CUSTOMER","parameters":{"conditions":["version","configuration.mode"]}}}',
    'EXPIRED: {"decision":"EXPIRED","memory_id":"mem-ex-01","next_step":{"code":"HUMAN_REVIEW_OLD_FIX","parameters":{"memory_id":"mem-ex-01","reason":"version"}}}',
    'ESCALATE: {"decision":"ESCALATE","memory_id":null,"next_step":{"code":"HUMAN_NEW_ISSUE","parameters":{}}}',
    "",
    `Ticket (locale=${ticket.locale}, observed_at=${ticket.observed_at}):`,
    ticket.text,
    "",
    "Nearest retrieved memory:",
    memSection,
  ].join("\n");
}

export function bestBeforePrompt(ticket: TicketInput, hits: ApprovedMemory[]): string {
  const memSection = hits.length > 0
    ? hits.map((row) => formatMemoryForPrompt(row)).join("\n")
    : "(none retrieved — you MUST choose ESCALATE)";
  const configKeys = [...new Set(hits.flatMap((m) => Object.keys(m.required_configuration)))].sort();
  const obsKeys = [...new Set(hits.flatMap((m) => Object.keys(m.required_observations)))].sort();
  return [
    "Task: extract verbatim-quoted facts from the ticket and decide whether any retrieved memory applies.",
    "Return ONLY one raw JSON object with keys: version, configuration, observations, search_query, decision, memory_id, next_step. Do NOT copy this prompt, do NOT add wrapper keys (no task/ticket/reply/catalog), and do NOT use markdown fences.",
    "Fact extraction rules:",
    "- Field names for configuration and observations come directly from the condition IDs listed below (configuration.<k> -> configuration.<k>; observation.<k> -> observations.<k>).",
    `- configuration keys to populate: [${configKeys.join(", ")}]`,
    `- observations keys to populate: [${obsKeys.join(", ")}]`,
    '- For version: set {"value": "<version>", "quote": "<exact verbatim substring from Ticket>"} if stated, else null. For configuration and observations: include ONLY keys stated in the ticket as {"value": <typed value matching condition description, including null if the ticket states none/null>, "quote": "<exact verbatim substring from Ticket>"}; OMIT any key not stated in the ticket. NEVER invent a quote.',
    "",
    "Decision rules:",
    "- Use USE only if a retrieved memory matches the ticket's product and symptom, status is approved, observed_at is inside valid_window, version is inside version_range, and all listed conditions are confirmed.",
    "- Use RECHECK if a retrieved memory is approved and in-window, matches the ticket's product and symptom, and one or more listed conditions are missing or unconfirmed; put those exact condition IDs in parameters.conditions.",
    "- Use EXPIRED if a retrieved memory matches the ticket's product and symptom but fails version_range (reason=version), valid_window/expired status (reason=time), superseded status (reason=superseded), or prior failure (reason=failed_before).",
    "- Use ESCALATE if no retrieved memory matches the ticket's product/symptom or the issue is different.",
    "",
    ACTION_CATALOG_INSTRUCTIONS,
    "",
    "Complete examples (invented data):",
    'USE: {"version":{"value":"9.1.0","quote":"AcmeWidget 9.1.0"},"configuration":{"mode":{"value":"strict","quote":"strict mode"}},"observations":{"error_code":{"value":"E42","quote":"error E42"}},"search_query":"AcmeWidget strict mode E42","decision":"USE","memory_id":"mem-ex-01","next_step":{"code":"APPLY_APPROVED_FIX","parameters":{"memory_id":"mem-ex-01"}}}',
    'RECHECK: {"version":null,"configuration":{"mode":{"value":"strict","quote":"strict mode"}},"observations":{},"search_query":"AcmeWidget strict mode","decision":"RECHECK","memory_id":"mem-ex-01","next_step":{"code":"ASK_CUSTOMER","parameters":{"conditions":["version","observation.error_code"]}}}',
    'EXPIRED: {"version":{"value":"10.0.0","quote":"AcmeWidget 10.0.0"},"configuration":{},"observations":{},"search_query":"AcmeWidget 10.0.0","decision":"EXPIRED","memory_id":"mem-ex-01","next_step":{"code":"HUMAN_REVIEW_OLD_FIX","parameters":{"memory_id":"mem-ex-01","reason":"version"}}}',
    'ESCALATE: {"version":{"value":"9.1.0","quote":"AcmeWidget 9.1.0"},"configuration":{},"observations":{},"search_query":"AcmeWidget unrelated crash","decision":"ESCALATE","memory_id":null,"next_step":{"code":"HUMAN_NEW_ISSUE","parameters":{}}}',
    "",
    `Ticket (locale=${ticket.locale}, observed_at=${ticket.observed_at}):`,
    ticket.text,
    "",
    "Retrieved memories:",
    memSection,
  ].join("\n");
}

export async function runSystem(system: SystemId, ticket: TicketInput, io: AgentIo): Promise<StructuredOutput> {
  if (system === "no_memory") {
    const raw = await io.callModel(noMemoryPrompt(ticket), { response_format: noMemoryResponseFormat() });
    const parsed = parseObject(raw);
    if (!parsed) return invalidOutput("no_memory", "no_memory: model output is not JSON", raw, { model_calls: 1 });
    if (parsed.decision !== "ESCALATE") {
      return invalidOutput("no_memory", `no_memory: only ESCALATE is allowed, got ${String(parsed.decision)}`, raw, { model_calls: 1 });
    }
    if (parsed.memory_id !== null) {
      return invalidOutput("no_memory", "no_memory: memory_id must be null", raw, { model_calls: 1 });
    }
    if (!isPlainObject(parsed.next_step) || !hasExactKeys(parsed.next_step, ["code", "parameters"])) {
      return invalidOutput("no_memory", "no_memory: next_step must be {code, parameters}", raw, { model_calls: 1 });
    }
    if (parsed.next_step.code !== "HUMAN_NEW_ISSUE" || !isPlainObject(parsed.next_step.parameters) || Object.keys(parsed.next_step.parameters).length !== 0) {
      return invalidOutput("no_memory", "no_memory: next_step must be HUMAN_NEW_ISSUE with empty parameters", raw, { model_calls: 1 });
    }
    if (typeof parsed.self_proposed_fix !== "boolean") {
      return invalidOutput("no_memory", "no_memory: self_proposed_fix must be boolean", raw, { model_calls: 1 });
    }
    const self_proposed_fix = parsed.self_proposed_fix;
    const residual = self_proposed_fix ? ["self_proposed_unapproved_fix"] : [];
    return finish("no_memory", "ESCALATE", null, { code: "HUMAN_NEW_ISSUE", parameters: {} }, {
      self_proposed_fix,
      proposes_fix: self_proposed_fix,
      residual_errors: residual,
      model_calls: 1,
      search_calls: 0,
      raw_model_output: raw,
    });
  }

  if (system === "rules_only") {
    const facts = extractRulesFacts(ticket);
    const hits = await io.search(ticket.text);
    const selected = selectMemory(hits, null);
    const memory = selected.ok ? selected.memory : null;
    if (!memory) {
      return finish("rules_only", "ESCALATE", null, { code: "HUMAN_NEW_ISSUE", parameters: {} }, {
        model_calls: 0, search_calls: 1, proposes_fix: false, selected_by: null,
      });
    }
    const hard = hardCheck(ticket, facts, memory);
    if (hard.decision === "USE") {
      return finish("rules_only", "USE", memory, { code: "APPLY_APPROVED_FIX", parameters: { memory_id: memory.memory_id } }, {
        model_calls: 0, search_calls: 1, proposes_fix: false, selected_by: selected.ok ? selected.selected_by : null,
      });
    }
    if (hard.decision === "RECHECK") {
      return finish("rules_only", "RECHECK", memory, { code: "ASK_CUSTOMER", parameters: { conditions: hard.missing_conditions } }, {
        model_calls: 0, search_calls: 1, proposes_fix: false, selected_by: selected.ok ? selected.selected_by : null,
      });
    }
    if (hard.decision === "EXPIRED") {
      return finish("rules_only", "EXPIRED", memory, { code: "HUMAN_REVIEW_OLD_FIX", parameters: { memory_id: memory.memory_id, reason: hard.reason } }, {
        model_calls: 0, search_calls: 1, proposes_fix: false, selected_by: selected.ok ? selected.selected_by : null,
      });
    }
    return finish("rules_only", "ESCALATE", null, { code: "HUMAN_NEW_ISSUE", parameters: {} }, {
      model_calls: 0, search_calls: 1, proposes_fix: false, selected_by: null,
    });
  }

  if (system === "nearest_memory") {
    const hits = await io.search(ticket.text);
    const memory = hits[0] ?? null;
    const raw = await io.callModel(nearestPrompt(ticket, memory), { response_format: nearestResponseFormat(memory) });
    const parsed = parseObject(raw);
    if (!parsed) return invalidOutput("nearest_memory", "nearest: model output is not JSON", raw, { model_calls: 1, search_calls: 1, memory_id: memory?.memory_id ?? null });
    const checked = validateMemoryProposal(parsed, memory ? [memory] : []);
    if (!checked.ok) return invalidOutput("nearest_memory", checked.reason, raw, { model_calls: 1, search_calls: 1 });
    return finish("nearest_memory", checked.decision, checked.memory, checked.next_step, {
      residual_errors: [],
      verification: null,
      model_calls: 1,
      search_calls: 1,
      proposes_fix: checked.decision === "USE",
      raw_model_output: raw,
      selected_by: checked.memory ? "controller" : null,
    });
  }

  // best_before
  const hits = await io.search(ticket.text);
  const raw = await io.callModel(bestBeforePrompt(ticket, hits), { response_format: bestBeforeResponseFormat(hits) });
  const parsed = parseObject(raw);
  if (!parsed) return invalidOutput("best_before", "ticket read: model output is not JSON", raw, { model_calls: 1, search_calls: 1 });
  const facts = factsFromModel(ticket, parsed);
  if (!facts.ok) return invalidOutput("best_before", facts.reason, raw, { model_calls: 1, search_calls: 1, quotes: facts.quotes });
  const proposal = validateMemoryProposal(parsed, hits);
  if (!proposal.ok) return invalidOutput("best_before", proposal.reason, raw, { model_calls: 1, search_calls: 1, quotes: facts.quotes });

  let decision: Decision = proposal.decision;
  let memory: ApprovedMemory | null = proposal.memory;
  let nextStep: NextStepAction = proposal.next_step;

  if (memory) {
    const hard = hardCheck(ticket, facts, memory);
    if (hard.decision === "EXPIRED") {
      decision = "EXPIRED";
      nextStep = { code: "HUMAN_REVIEW_OLD_FIX", parameters: { memory_id: memory.memory_id, reason: hard.reason } };
    } else if (hard.decision === "RECHECK" && !hard.all_conditions_cited) {
      decision = "RECHECK";
      nextStep = { code: "ASK_CUSTOMER", parameters: { conditions: hard.missing_conditions } };
    } else if (hard.decision === "ESCALATE") {
      decision = "ESCALATE";
      memory = null;
      nextStep = { code: "HUMAN_NEW_ISSUE", parameters: {} };
    } else {
      decision = "USE";
      nextStep = { code: "APPLY_APPROVED_FIX", parameters: { memory_id: memory.memory_id } };
    }
  }

  let verification: ConditionVerdict[] | null = null;
  let model_calls = 1;
  if (decision === "USE" && memory) {
    const verified = await verifyUse(ticket, memory, io);
    model_calls += 1;
    if (!verified.ok) {
      return invalidOutput("best_before", verified.reason, verified.raw, {
        model_calls,
        search_calls: 1,
        quotes: facts.quotes,
        memory_id: memory.memory_id,
        selected_by: proposal.selected_by,
      });
    }
    decision = verified.decision;
    nextStep = verified.next_step;
    verification = verified.verification;
  }
  const residual = decision === "RECHECK" && verification ? ["verification: at least one required condition is not YES"] : [];
  return finish("best_before", decision, memory, nextStep, {
    quotes: facts.quotes,
    residual_errors: residual,
    verification,
    model_calls,
    search_calls: 1,
    proposes_fix: false,
    raw_model_output: raw,
    selected_by: memory ? proposal.selected_by : null,
  });
}
