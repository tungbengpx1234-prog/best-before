/**
 * Seed serializer and fail-closed Meko response adapter for Best Before R4 composite.
 *
 * Key invariants:
 * - Preserves exact untouched upstream rawBody and SHA-256 in provenance (never mutates rawBody
 *   and claims it is original HTTP bytes).
 * - Strict full-field ApprovedMemory validation per agent.ts:32-40 (plus optional invalidation fields).
 * - Preserves stable memory_id from approved seed snapshot; never substitutes provider chunk/item IDs.
 * - Explicit bucket policy: candidates come ONLY from result.results.memory; knowledge_base and
 *   conversation are validated structurally when present and ignored as candidate sources.
 * - Preserves provider rank order (ties broken by array index, duplicates keep_first, bounded by limit=5).
 * - Fail-closed on unknown/malformed/error/wrong-datapack/unapproved/hash-mismatched payloads.
 * - LIVE_SEEDED_ITEM_SCHEMA_EVIDENCED is true: live Meko seeded-item layout (id / memory / metadata)
 *   was evidenced on toy shape-probe datapack 2d23dbd5-df10-4b85-9957-8093b0165720 (receipt be26c5b2);
 *   primary benchmark remains NOT_FROZEN.
 */
import { appendFileSync, readFileSync } from "node:fs";
import type { ApprovedMemory } from "../../best-before-structured-agent/src/agent.ts";
import {
  canonicalJson,
  DEFAULT_PRESEARCH_LIMIT,
  sha256Utf8,
  type SearchProvider,
  type SearchProviderRequest,
  type SearchProviderResponse,
} from "./presearch.ts";

export const SEED_SERIALIZER_VERSION = "best-before-seed-v1";
export const SEED_PAYLOAD_PREFIX = "BEST_BEFORE_SEED_V1:";
export const ADAPTER_VERSION = "best-before-meko-adapter-v1";
export const MAPPING_POLICY_VERSION = "best-before-bucket-policy-v1";
export const LIVE_SEEDED_ITEM_SCHEMA_EVIDENCED = true as const;
export const LIVE_MEKO_ITEM_SCHEMA_VERSION = "meko-memory-item-v1" as const;

export const CANDIDATE_BUCKET_POLICY = Object.freeze({
  policy_version: MAPPING_POLICY_VERSION,
  source_bucket: "result.results.memory" as const,
  ignored_buckets: Object.freeze(["result.results.knowledge_base", "result.results.conversation"] as const),
  order_policy: "preserve_provider_order_no_rerank" as const,
  tie_policy: "provider_array_index" as const,
  duplicate_policy: "keep_first_stable_memory_id" as const,
  default_limit: DEFAULT_PRESEARCH_LIMIT,
});

export interface SerializedSeedRecord {
  seed_schema_version: typeof SEED_SERIALIZER_VERSION;
  stable_memory_id: string;
  source_sha256: string;
  memory: ApprovedMemory;
  rendered_text: string;
}

export interface SeedSnapshotEntry {
  stable_memory_id: string;
  source_sha256: string;
  memory: ApprovedMemory;
}

export interface SeedSnapshot {
  readonly seed_schema_version: typeof SEED_SERIALIZER_VERSION;
  readonly snapshot_sha256: string;
  readonly provider_id_map_sha256?: string;
  readonly count: number;
  readonly memory_ids: readonly string[];
  readonly by_memory_id: Readonly<Record<string, SeedSnapshotEntry>>;
  readonly provider_id_to_memory_id: Readonly<Record<string, string>>;
}

export interface SnapshotPlanBinding {
  readonly seed_schema_version: typeof SEED_SERIALIZER_VERSION;
  readonly expected_snapshot_sha256: string;
  readonly expected_provider_id_map_sha256: string;
  readonly memory_count: number;
}

export interface IgnoredBucketCounts {
  knowledge_base_count: number | null;
  conversation_hits_count: number | null;
  conversation_thread_count: number | null;
}

export interface AdapterProvenance {
  adapter_version: typeof ADAPTER_VERSION;
  mapping_policy_version: typeof MAPPING_POLICY_VERSION;
  live_seeded_item_schema_evidenced: typeof LIVE_SEEDED_ITEM_SCHEMA_EVIDENCED;
  expected_datapack_id: string;
  observed_datapack_id: string | null;
  http_status: number;
  source_raw_sha256: string;
  source_raw_bytes: number;
  source_raw_body: string;
  bucket_source: typeof CANDIDATE_BUCKET_POLICY.source_bucket;
  ignored_buckets: IgnoredBucketCounts;
  seed_schema_version: typeof SEED_SERIALIZER_VERSION;
  seed_snapshot_sha256: string | null;
  provider_id_map_sha256: string | null;
  snapshot_memory_count: number | null;
  duplicate_memory_ids_dropped: string[];
  resolved_memory_ids: string[];
  candidate_count: number | null;
  is_valid_empty: boolean;
  receipt_status: "accepted" | "rejected";
  reject_reason: string | null;
}

export interface AdaptedCollectorEnvelope {
  datapack_id: string;
  result: {
    candidates: ApprovedMemory[];
  };
  provenance: {
    adapted_envelope: true;
    adapter_version: typeof ADAPTER_VERSION;
    mapping_policy_version: typeof MAPPING_POLICY_VERSION;
    source_raw_sha256: string;
    source_raw_bytes: number;
    seed_schema_version: typeof SEED_SERIALIZER_VERSION;
    seed_snapshot_sha256: string;
    provider_id_map_sha256: string;
    snapshot_memory_count: number;
    bucket_source: typeof CANDIDATE_BUCKET_POLICY.source_bucket;
    ignored_buckets: IgnoredBucketCounts;
    duplicate_memory_ids_dropped: string[];
    is_valid_empty: boolean;
  };
}

export type SeededItemExtraction =
  | {
      ok: true;
      memory: ApprovedMemory;
      resolved_via: "seed_payload" | "provider_id_map" | "live_meko_memory_item";
      provider_item_id: string | null;
    }
  | { ok: false; reason: string; detail?: string };

export type SeededItemExtractor = (item: unknown, snapshot: SeedSnapshot, expectedDatapackId?: string) => SeededItemExtraction;

export type AdaptMekoResult =
  | {
      ok: true;
      candidates: ApprovedMemory[];
      is_valid_empty: boolean;
      provenance: AdapterProvenance;
      collector_envelope: AdaptedCollectorEnvelope;
    }
  | {
      ok: false;
      reason: string;
      detail: string;
      provenance: AdapterProvenance;
    };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/**
 * Full-field ApprovedMemory validation matching agent.ts:32-40, preserving optional invalidation fields.
 */
export function validateStrictApprovedMemory(
  item: unknown,
): { ok: true; memory: ApprovedMemory } | { ok: false; reason: string } {
  if (!isPlainObject(item)) return { ok: false, reason: "memory_not_object" };
  const requiredStrings = [
    "memory_id",
    "product",
    "symptom_summary",
    "status",
    "approved_by",
    "valid_from",
    "expires_at",
  ] as const;
  for (const field of requiredStrings) {
    if (!isNonEmptyString(item[field])) {
      return { ok: false, reason: `missing_or_invalid_${field}` };
    }
  }
  if (!isPlainObject(item.version_range)) {
    return { ok: false, reason: "missing_or_invalid_version_range" };
  }
  if (!isNonEmptyString(item.version_range.min_inclusive) || !isNonEmptyString(item.version_range.max_exclusive)) {
    return { ok: false, reason: "missing_or_invalid_version_range_bounds" };
  }
  if (!isPlainObject(item.required_configuration)) {
    return { ok: false, reason: "missing_or_invalid_required_configuration" };
  }
  if (!isPlainObject(item.required_observations)) {
    return { ok: false, reason: "missing_or_invalid_required_observations" };
  }
  if (!Array.isArray(item.fix) || !item.fix.every((step) => typeof step === "string")) {
    return { ok: false, reason: "missing_or_invalid_fix" };
  }
  if (item.superseded_by !== undefined && item.superseded_by !== null && !isNonEmptyString(item.superseded_by)) {
    return { ok: false, reason: "invalid_superseded_by" };
  }
  if (
    item.failure_count !== undefined
    && (typeof item.failure_count !== "number" || !Number.isInteger(item.failure_count) || item.failure_count < 0)
  ) {
    return { ok: false, reason: "invalid_failure_count" };
  }
  if (item.invalidate_on !== undefined) {
    if (!isPlainObject(item.invalidate_on)) return { ok: false, reason: "invalid_invalidate_on" };
    if (item.invalidate_on.on_failure !== undefined && typeof item.invalidate_on.on_failure !== "boolean") {
      return { ok: false, reason: "invalid_invalidate_on_failure" };
    }
  }
  const cloned = structuredClone(item) as unknown as ApprovedMemory;
  return { ok: true, memory: cloned };
}

export function serializeSeedRecord(memory: ApprovedMemory): SerializedSeedRecord {
  const checked = validateStrictApprovedMemory(memory);
  if (!checked.ok) {
    throw new Error(`serializeSeedRecord failed: ${checked.reason}`);
  }
  const source_sha256 = sha256Utf8(canonicalJson(checked.memory));
  const payload = {
    seed_schema_version: SEED_SERIALIZER_VERSION as typeof SEED_SERIALIZER_VERSION,
    stable_memory_id: checked.memory.memory_id,
    source_sha256,
    memory: checked.memory,
  };
  return {
    ...payload,
    rendered_text: SEED_PAYLOAD_PREFIX + canonicalJson(payload),
  };
}

export function deserializeSeedRecord(
  renderedText: string,
): { ok: true; record: SerializedSeedRecord } | { ok: false; reason: string } {
  if (typeof renderedText !== "string" || !renderedText.startsWith(SEED_PAYLOAD_PREFIX)) {
    return { ok: false, reason: "missing_seed_payload_prefix" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(renderedText.slice(SEED_PAYLOAD_PREFIX.length));
  } catch {
    return { ok: false, reason: "invalid_seed_payload_json" };
  }
  if (!isPlainObject(parsed)) return { ok: false, reason: "seed_payload_not_object" };
  if (parsed.seed_schema_version !== SEED_SERIALIZER_VERSION) {
    return { ok: false, reason: "unsupported_seed_schema_version" };
  }
  if (!isNonEmptyString(parsed.stable_memory_id) || typeof parsed.source_sha256 !== "string") {
    return { ok: false, reason: "seed_payload_missing_identity" };
  }
  const checked = validateStrictApprovedMemory(parsed.memory);
  if (!checked.ok) {
    return { ok: false, reason: `malformed_approved_memory:${checked.reason}` };
  }
  if (checked.memory.memory_id !== parsed.stable_memory_id) {
    return { ok: false, reason: "stable_memory_id_mismatch" };
  }
  const actualHash = sha256Utf8(canonicalJson(checked.memory));
  if (actualHash !== parsed.source_sha256) {
    return { ok: false, reason: "seed_source_sha256_mismatch" };
  }
  return {
    ok: true,
    record: {
      seed_schema_version: SEED_SERIALIZER_VERSION,
      stable_memory_id: parsed.stable_memory_id,
      source_sha256: parsed.source_sha256,
      memory: checked.memory,
      rendered_text: renderedText,
    },
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    if (Array.isArray(value)) {
      for (const item of value) deepFreeze(item);
    } else {
      for (const key of Object.keys(value as Record<string, unknown>)) {
        deepFreeze((value as Record<string, unknown>)[key]);
      }
    }
    Object.freeze(value);
  }
  return value;
}

export function buildSeedSnapshot(
  memories: readonly ApprovedMemory[],
  providerIdMap: Record<string, string> = {},
): SeedSnapshot {
  const by_memory_id: Record<string, SeedSnapshotEntry> = {};
  const memory_ids: string[] = [];
  for (const item of memories) {
    const rec = serializeSeedRecord(item);
    if (rec.stable_memory_id in by_memory_id) {
      throw new Error(`duplicate_seed_memory_id:${rec.stable_memory_id}`);
    }
    by_memory_id[rec.stable_memory_id] = {
      stable_memory_id: rec.stable_memory_id,
      source_sha256: rec.source_sha256,
      memory: structuredClone(rec.memory),
    };
    memory_ids.push(rec.stable_memory_id);
  }
  const cleanProviderMap: Record<string, string> = {};
  for (const [providerId, stableId] of Object.entries(providerIdMap)) {
    if (!isNonEmptyString(providerId) || !isNonEmptyString(stableId)) {
      throw new Error("invalid_provider_id_map_entry");
    }
    if (!(stableId in by_memory_id)) {
      throw new Error(`provider_id_map_targets_unknown_memory:${stableId}`);
    }
    cleanProviderMap[providerId] = stableId;
  }
  const snapshotCore = {
    seed_schema_version: SEED_SERIALIZER_VERSION,
    memory_ids,
    by_memory_id,
    provider_id_to_memory_id: cleanProviderMap,
  };
  const snapshot: SeedSnapshot = {
    seed_schema_version: SEED_SERIALIZER_VERSION,
    snapshot_sha256: sha256Utf8(canonicalJson(snapshotCore)),
    provider_id_map_sha256: sha256Utf8(canonicalJson(cleanProviderMap)),
    count: memory_ids.length,
    memory_ids,
    by_memory_id,
    provider_id_to_memory_id: cleanProviderMap,
  };
  return deepFreeze(snapshot);
}

/**
 * Re-verifies every entry hash, full snapshot_sha256, provider ID map, and optional independent
 * plan binding at the trust boundary. Fails closed on any post-build or deserialized tampering.
 */
export function verifySeedSnapshotIntegrity(
  snapshot: SeedSnapshot,
  expectedBinding?: SnapshotPlanBinding,
): { ok: true; computed_snapshot_sha256: string; provider_id_map_sha256: string } | { ok: false; reason: string; detail: string } {
  if (!isPlainObject(snapshot)) {
    return { ok: false, reason: "snapshot_invalid", detail: "snapshot must be a plain object" };
  }
  if (snapshot.seed_schema_version !== SEED_SERIALIZER_VERSION) {
    return { ok: false, reason: "snapshot_schema_mismatch", detail: "unsupported seed_schema_version" };
  }
  if (!Array.isArray(snapshot.memory_ids) || !isPlainObject(snapshot.by_memory_id) || !isPlainObject(snapshot.provider_id_to_memory_id)) {
    return { ok: false, reason: "snapshot_invalid", detail: "snapshot missing memory_ids/by_memory_id/provider_id_to_memory_id" };
  }
  if (snapshot.count !== snapshot.memory_ids.length) {
    return { ok: false, reason: "snapshot_count_mismatch", detail: `count ${snapshot.count} !== memory_ids.length ${snapshot.memory_ids.length}` };
  }
  const byMemoryKeys = Object.keys(snapshot.by_memory_id);
  if (byMemoryKeys.length !== snapshot.memory_ids.length) {
    return { ok: false, reason: "snapshot_keys_mismatch", detail: "by_memory_id keys differ from memory_ids" };
  }
  const seenIds = new Set<string>();
  const recomputedByMemoryId: Record<string, SeedSnapshotEntry> = {};
  for (const id of snapshot.memory_ids) {
    if (!isNonEmptyString(id) || seenIds.has(id)) {
      return { ok: false, reason: "snapshot_invalid_memory_id", detail: `invalid or duplicate memory_id in snapshot: ${String(id)}` };
    }
    seenIds.add(id);
    const entry = snapshot.by_memory_id[id];
    if (!isPlainObject(entry) || entry.stable_memory_id !== id || !isNonEmptyString(entry.source_sha256)) {
      return { ok: false, reason: "snapshot_entry_invalid", detail: `invalid entry for ${id}` };
    }
    const checked = validateStrictApprovedMemory(entry.memory);
    if (!checked.ok) {
      return { ok: false, reason: "snapshot_entry_memory_invalid", detail: `${id}: ${checked.reason}` };
    }
    if (checked.memory.memory_id !== id) {
      return { ok: false, reason: "snapshot_entry_id_mismatch", detail: `${id} !== ${checked.memory.memory_id}` };
    }
    const actualEntrySha = sha256Utf8(canonicalJson(checked.memory));
    if (actualEntrySha !== entry.source_sha256) {
      return {
        ok: false,
        reason: "snapshot_entry_hash_mismatch",
        detail: `content hash mismatch for ${id}: stored ${entry.source_sha256}, actual ${actualEntrySha}`,
      };
    }
    recomputedByMemoryId[id] = {
      stable_memory_id: id,
      source_sha256: actualEntrySha,
      memory: checked.memory,
    };
  }

  const cleanProviderMap: Record<string, string> = {};
  for (const [providerId, stableId] of Object.entries(snapshot.provider_id_to_memory_id)) {
    if (!isNonEmptyString(providerId) || !isNonEmptyString(stableId)) {
      return { ok: false, reason: "snapshot_provider_map_invalid", detail: "provider_id_to_memory_id contains invalid entry" };
    }
    if (!seenIds.has(stableId)) {
      return { ok: false, reason: "snapshot_provider_map_unknown_target", detail: `mapped memory_id ${stableId} not in snapshot` };
    }
    cleanProviderMap[providerId] = stableId;
  }

  const snapshotCore = {
    seed_schema_version: SEED_SERIALIZER_VERSION,
    memory_ids: [...snapshot.memory_ids],
    by_memory_id: recomputedByMemoryId,
    provider_id_to_memory_id: cleanProviderMap,
  };
  const computedSnapshotSha = sha256Utf8(canonicalJson(snapshotCore));
  if (computedSnapshotSha !== snapshot.snapshot_sha256) {
    return {
      ok: false,
      reason: "snapshot_hash_mismatch",
      detail: `snapshot_sha256 mismatch: stored ${String(snapshot.snapshot_sha256)}, actual ${computedSnapshotSha}`,
    };
  }
  const providerMapSha = sha256Utf8(canonicalJson(cleanProviderMap));
  if (snapshot.provider_id_map_sha256 !== undefined && snapshot.provider_id_map_sha256 !== providerMapSha) {
    return {
      ok: false,
      reason: "snapshot_provider_map_hash_mismatch",
      detail: "stored provider_id_map_sha256 does not match provider_id_to_memory_id",
    };
  }

  if (expectedBinding !== undefined) {
    if (
      !isPlainObject(expectedBinding)
      || expectedBinding.seed_schema_version !== SEED_SERIALIZER_VERSION
      || expectedBinding.expected_snapshot_sha256 !== computedSnapshotSha
      || expectedBinding.memory_count !== snapshot.memory_ids.length
    ) {
      return {
        ok: false,
        reason: "snapshot_plan_binding_mismatch",
        detail: "snapshot does not match independent plan binding",
      };
    }
    if (expectedBinding.expected_provider_id_map_sha256 !== providerMapSha) {
      return {
        ok: false,
        reason: "provider_id_map_binding_mismatch",
        detail: "provider_id_to_memory_id does not match independent plan binding",
      };
    }
  }

  return {
    ok: true,
    computed_snapshot_sha256: computedSnapshotSha,
    provider_id_map_sha256: providerMapSha,
  };
}

function isSha256Hex(v: unknown): v is string {
  return typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
}

/**
 * Validate shape and hashes of an independently supplied SnapshotPlanBinding.
 */
export function validateSnapshotPlanBinding(
  binding: unknown,
): { ok: true; binding: SnapshotPlanBinding } | { ok: false; reason: string; detail: string } {
  if (binding === undefined || binding === null) {
    return {
      ok: false,
      reason: "snapshot_binding_required",
      detail: "independent approved snapshotBinding is required on pinned launch paths",
    };
  }
  if (
    !isPlainObject(binding)
    || binding.seed_schema_version !== SEED_SERIALIZER_VERSION
    || !isSha256Hex(binding.expected_snapshot_sha256)
    || !isSha256Hex(binding.expected_provider_id_map_sha256)
    || !Number.isInteger(binding.memory_count)
    || (binding.memory_count as number) < 0
  ) {
    return {
      ok: false,
      reason: "invalid_snapshot_binding",
      detail: "snapshotBinding must contain valid seed_schema_version, expected_snapshot_sha256, expected_provider_id_map_sha256, and non-negative integer memory_count",
    };
  }
  return {
    ok: true,
    binding: deepFreeze({
      seed_schema_version: SEED_SERIALIZER_VERSION,
      expected_snapshot_sha256: binding.expected_snapshot_sha256,
      expected_provider_id_map_sha256: binding.expected_provider_id_map_sha256,
      memory_count: binding.memory_count as number,
    }),
  };
}

/**
 * Preflight a SeedSnapshot against an independently approved SnapshotPlanBinding BEFORE any
 * upstream provider call, filesystem mutation, or controller dispatch.
 */
export function preflightPinnedSnapshot(opts: {
  snapshot: SeedSnapshot;
  expectedBinding: SnapshotPlanBinding | undefined;
}):
  | {
    ok: true;
    computed_snapshot_sha256: string;
    provider_id_map_sha256: string;
    binding: SnapshotPlanBinding;
  }
  | {
    ok: false;
    reason: string;
    detail: string;
  } {
  const checkedBinding = validateSnapshotPlanBinding(opts.expectedBinding);
  if (!checkedBinding.ok) return checkedBinding;
  const verified = verifySeedSnapshotIntegrity(opts.snapshot, checkedBinding.binding);
  if (!verified.ok) return verified;
  return {
    ok: true,
    computed_snapshot_sha256: verified.computed_snapshot_sha256,
    provider_id_map_sha256: verified.provider_id_map_sha256,
    binding: checkedBinding.binding,
  };
}

/**
 * Load and validate an independently approved SnapshotPlanBinding JSON file.
 */
export function loadSnapshotPlanBinding(
  filePath: string,
): { ok: true; binding: SnapshotPlanBinding } | { ok: false; reason: string; detail: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      reason: "snapshot_binding_unreadable",
      detail: `failed to read snapshot binding JSON: ${String(err)}`,
    };
  }
  return validateSnapshotPlanBinding(raw);
}

/**
 * Load a SeedSnapshot JSON file (deep-cloned and frozen; caller must still preflight against an
 * independently approved SnapshotPlanBinding).
 */
export function loadSeedSnapshot(
  filePath: string,
): { ok: true; snapshot: SeedSnapshot } | { ok: false; reason: string; detail: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      reason: "snapshot_unreadable",
      detail: `failed to read seed snapshot JSON: ${String(err)}`,
    };
  }
  const cloned = deepFreeze(structuredClone(raw)) as SeedSnapshot;
  const verified = verifySeedSnapshotIntegrity(cloned);
  if (!verified.ok) return verified;
  return { ok: true, snapshot: cloned };
}

/**
 * Create an independent, immutable plan binding for a verified SeedSnapshot + provider-ID map.
 */
export function buildSnapshotPlanBinding(snapshot: SeedSnapshot): SnapshotPlanBinding {
  const verified = verifySeedSnapshotIntegrity(snapshot);
  if (!verified.ok) {
    throw new Error(`cannot_bind_invalid_snapshot:${verified.reason}`);
  }
  return deepFreeze({
    seed_schema_version: SEED_SERIALIZER_VERSION,
    expected_snapshot_sha256: verified.computed_snapshot_sha256,
    expected_provider_id_map_sha256: verified.provider_id_map_sha256,
    memory_count: snapshot.memory_ids.length,
  });
}

/**
 * Default synthetic-fixture extractor.
 * Accepts ONLY:
 * 1) item.seed_payload (verified against SeedSnapshot stable_memory_id + live content hash), OR
 * 2) item.provider_item_id mapped explicitly via snapshot.provider_id_to_memory_id (never uses
 *    provider_item_id as memory_id), re-verified against live content hash.
 * Fails closed on any other shape — never guesses nested Meko fields before live readback evidence.
 */
export function defaultSyntheticSeedExtractor(item: unknown, snapshot: SeedSnapshot): SeededItemExtraction {
  if (!isPlainObject(item)) {
    return { ok: false, reason: "malformed_memory_item", detail: "memory item must be a plain object" };
  }
  const providerItemId = isNonEmptyString(item.provider_item_id) ? item.provider_item_id : null;

  if (typeof item.seed_payload === "string") {
    const decoded = deserializeSeedRecord(item.seed_payload);
    if (!decoded.ok) {
      return { ok: false, reason: "malformed_seed_payload", detail: decoded.reason };
    }
    const approved = snapshot.by_memory_id[decoded.record.stable_memory_id];
    if (!approved) {
      return {
        ok: false,
        reason: "unapproved_seed_memory_id",
        detail: `memory_id ${decoded.record.stable_memory_id} not in approved seed snapshot`,
      };
    }
    const checkedApproved = validateStrictApprovedMemory(approved.memory);
    if (!checkedApproved.ok) {
      return { ok: false, reason: "snapshot_entry_memory_invalid", detail: checkedApproved.reason };
    }
    const actualApprovedSha = sha256Utf8(canonicalJson(checkedApproved.memory));
    if (actualApprovedSha !== approved.source_sha256) {
      return {
        ok: false,
        reason: "snapshot_entry_hash_mismatch",
        detail: `snapshot content hash mismatch for ${decoded.record.stable_memory_id}`,
      };
    }
    if (actualApprovedSha !== decoded.record.source_sha256 || canonicalJson(checkedApproved.memory) !== canonicalJson(decoded.record.memory)) {
      return {
        ok: false,
        reason: "seed_snapshot_hash_mismatch",
        detail: `hash or content mismatch for ${decoded.record.stable_memory_id}`,
      };
    }
    return {
      ok: true,
      memory: structuredClone(checkedApproved.memory),
      resolved_via: "seed_payload",
      provider_item_id: providerItemId,
    };
  }

  if (providerItemId !== null) {
    const mappedStableId = snapshot.provider_id_to_memory_id[providerItemId];
    if (!mappedStableId) {
      return {
        ok: false,
        reason: "unmapped_provider_item_id",
        detail: `provider_item_id ${providerItemId} not present in verified readback map`,
      };
    }
    const approved = snapshot.by_memory_id[mappedStableId];
    if (!approved) {
      return {
        ok: false,
        reason: "unapproved_seed_memory_id",
        detail: `mapped memory_id ${mappedStableId} not in approved seed snapshot`,
      };
    }
    const checkedApproved = validateStrictApprovedMemory(approved.memory);
    if (!checkedApproved.ok) {
      return { ok: false, reason: "snapshot_entry_memory_invalid", detail: checkedApproved.reason };
    }
    const actualApprovedSha = sha256Utf8(canonicalJson(checkedApproved.memory));
    if (actualApprovedSha !== approved.source_sha256) {
      return {
        ok: false,
        reason: "snapshot_entry_hash_mismatch",
        detail: `snapshot content hash mismatch for ${mappedStableId}`,
      };
    }
    return {
      ok: true,
      memory: structuredClone(checkedApproved.memory),
      resolved_via: "provider_id_map",
      provider_item_id: providerItemId,
    };
  }

  return {
    ok: false,
    reason: "unsupported_seeded_item_shape",
    detail: "item lacks verified seed_payload or mapped provider_item_id",
  };
}

/**
 * Explicit fail-closed extractor for the evidenced live Meko memory item shape:
 *   { id: string, memory: "BEST_BEFORE_SEED_V1:{...}", metadata: { stable_memory_id, source_sha256, meko_datapack_id, seed_schema_version } }
 *
 * Enforces:
 * - Non-empty provider item id mapped explicitly in verified snapshot.provider_id_to_memory_id
 * - Exact serialized seed payload (BEST_BEFORE_SEED_V1:...) matching strict ApprovedMemory schema,
 *   canonical source_sha256, snapshot entry content, and exact rendered_text
 * - Metadata cross-check (stable_memory_id, source_sha256, seed_schema_version, meko_datapack_id)
 * - No fuzzy matching, no text similarity fallback, no score/match_quality post-filtering.
 */
export function extractLiveMekoSeededItem(
  item: unknown,
  snapshot: SeedSnapshot,
  expectedDatapackId?: string,
): SeededItemExtraction {
  if (!isPlainObject(item)) {
    return { ok: false, reason: "malformed_memory_item", detail: "memory item must be a plain object" };
  }
  if (!isNonEmptyString(item.id)) {
    return { ok: false, reason: "missing_or_invalid_provider_id", detail: "live Meko item requires non-empty string id" };
  }
  const providerItemId = item.id;

  if (!isNonEmptyString(item.memory)) {
    return { ok: false, reason: "missing_or_invalid_memory_string", detail: "live Meko item requires non-empty string memory" };
  }
  if (!isPlainObject(item.metadata)) {
    return { ok: false, reason: "missing_or_invalid_metadata", detail: "live Meko item requires plain object metadata" };
  }
  const metadata = item.metadata;

  const decoded = deserializeSeedRecord(item.memory);
  if (!decoded.ok) {
    return { ok: false, reason: "malformed_seed_payload", detail: decoded.reason };
  }

  if (!isNonEmptyString(metadata.stable_memory_id) || metadata.stable_memory_id !== decoded.record.stable_memory_id) {
    return {
      ok: false,
      reason: "metadata_stable_memory_id_mismatch",
      detail: `metadata.stable_memory_id does not match embedded stable_memory_id ${decoded.record.stable_memory_id}`,
    };
  }
  if (!isNonEmptyString(metadata.source_sha256) || metadata.source_sha256 !== decoded.record.source_sha256) {
    return {
      ok: false,
      reason: "metadata_source_sha256_mismatch",
      detail: `metadata.source_sha256 does not match embedded source_sha256 for ${decoded.record.stable_memory_id}`,
    };
  }
  if (!isNonEmptyString(metadata.seed_schema_version) || metadata.seed_schema_version !== SEED_SERIALIZER_VERSION) {
    return {
      ok: false,
      reason: "metadata_seed_schema_version_mismatch",
      detail: `metadata.seed_schema_version must equal ${SEED_SERIALIZER_VERSION}`,
    };
  }
  if (!isNonEmptyString(metadata.meko_datapack_id)) {
    return {
      ok: false,
      reason: "metadata_datapack_id_mismatch",
      detail: "metadata.meko_datapack_id must be a non-empty string",
    };
  }
  if (expectedDatapackId !== undefined && metadata.meko_datapack_id !== expectedDatapackId) {
    return {
      ok: false,
      reason: "metadata_datapack_id_mismatch",
      detail: `metadata.meko_datapack_id ${metadata.meko_datapack_id} != expected ${expectedDatapackId}`,
    };
  }

  const mappedStableId = snapshot.provider_id_to_memory_id[providerItemId];
  if (!mappedStableId) {
    return {
      ok: false,
      reason: "unmapped_provider_item_id",
      detail: `provider id ${providerItemId} not present in verified readback map`,
    };
  }
  if (mappedStableId !== decoded.record.stable_memory_id) {
    return {
      ok: false,
      reason: "provider_id_map_stable_id_mismatch",
      detail: `provider id ${providerItemId} maps to ${mappedStableId}, not ${decoded.record.stable_memory_id}`,
    };
  }

  const approved = snapshot.by_memory_id[decoded.record.stable_memory_id];
  if (!approved) {
    return {
      ok: false,
      reason: "unapproved_seed_memory_id",
      detail: `memory_id ${decoded.record.stable_memory_id} not in approved seed snapshot`,
    };
  }
  const checkedApproved = validateStrictApprovedMemory(approved.memory);
  if (!checkedApproved.ok) {
    return { ok: false, reason: "snapshot_entry_memory_invalid", detail: checkedApproved.reason };
  }
  const actualApprovedSha = sha256Utf8(canonicalJson(checkedApproved.memory));
  if (actualApprovedSha !== approved.source_sha256) {
    return {
      ok: false,
      reason: "snapshot_entry_hash_mismatch",
      detail: `snapshot content hash mismatch for ${decoded.record.stable_memory_id}`,
    };
  }
  if (
    actualApprovedSha !== decoded.record.source_sha256 ||
    canonicalJson(checkedApproved.memory) !== canonicalJson(decoded.record.memory)
  ) {
    return {
      ok: false,
      reason: "seed_snapshot_hash_mismatch",
      detail: `hash or content mismatch for ${decoded.record.stable_memory_id}`,
    };
  }
  const expectedRendered = serializeSeedRecord(checkedApproved.memory).rendered_text;
  if (item.memory !== expectedRendered) {
    return {
      ok: false,
      reason: "seed_rendered_text_mismatch",
      detail: `live memory string does not match exact serialized rendered_text for ${decoded.record.stable_memory_id}`,
    };
  }

  return {
    ok: true,
    memory: structuredClone(checkedApproved.memory),
    resolved_via: "live_meko_memory_item",
    provider_item_id: providerItemId,
  };
}

/**
 * Default extractor for adaptMekoSearchResponse.
 * Routes synthetic fixture items (seed_payload / provider_item_id) to defaultSyntheticSeedExtractor,
 * and live Meko memory items (id / memory / metadata) to extractLiveMekoSeededItem.
 * Fails closed on any other shape.
 */
export function defaultMekoSeedExtractor(
  item: unknown,
  snapshot: SeedSnapshot,
  expectedDatapackId?: string,
): SeededItemExtraction {
  if (!isPlainObject(item)) {
    return { ok: false, reason: "malformed_memory_item", detail: "memory item must be a plain object" };
  }
  const hasFixtureField = "seed_payload" in item || "provider_item_id" in item;
  const hasLiveSign = "id" in item || "memory" in item || "metadata" in item;
  if (hasFixtureField && hasLiveSign) {
    return {
      ok: false,
      reason: "mixed_seeded_item_shape",
      detail: "item mixes live Meko fields (id/memory/metadata) with fixture fields (seed_payload/provider_item_id); mixed formats are rejected so a fixture field cannot skip the live check",
    };
  }
  if (hasFixtureField) {
    return defaultSyntheticSeedExtractor(item, snapshot);
  }
  if (hasLiveSign) {
    return extractLiveMekoSeededItem(item, snapshot, expectedDatapackId);
  }
  return {
    ok: false,
    reason: "unsupported_seeded_item_shape",
    detail: "item lacks verified live Meko (id/memory/metadata) or synthetic (seed_payload/provider_item_id) fields",
  };
}

export function adaptMekoSearchResponse(input: {
  rawBody: string;
  httpStatus: number;
  expectedDatapackId: string;
  snapshot: SeedSnapshot;
  expectedBinding?: SnapshotPlanBinding;
  limit?: number;
  extractor?: SeededItemExtractor;
}): AdaptMekoResult {
  const limit = input.limit ?? CANDIDATE_BUCKET_POLICY.default_limit;
  const extractor = input.extractor ?? defaultMekoSeedExtractor;
  const rawBody = typeof input.rawBody === "string" ? input.rawBody : "";
  const sourceRawSha256 = sha256Utf8(rawBody);
  const sourceRawBytes = Buffer.byteLength(rawBody, "utf8");

  const snapshotCheck = verifySeedSnapshotIntegrity(input.snapshot, input.expectedBinding);
  const verifiedSnapshotSha = snapshotCheck.ok ? snapshotCheck.computed_snapshot_sha256 : null;
  const verifiedProviderMapSha = snapshotCheck.ok ? snapshotCheck.provider_id_map_sha256 : null;
  const verifiedMemoryCount = snapshotCheck.ok ? input.snapshot.memory_ids.length : null;

  const baseProvenance = (
    observedDatapackId: string | null,
    ignored: IgnoredBucketCounts,
    rejectReason: string | null,
  ): AdapterProvenance => ({
    adapter_version: ADAPTER_VERSION,
    mapping_policy_version: MAPPING_POLICY_VERSION,
    live_seeded_item_schema_evidenced: LIVE_SEEDED_ITEM_SCHEMA_EVIDENCED,
    expected_datapack_id: input.expectedDatapackId,
    observed_datapack_id: observedDatapackId,
    http_status: input.httpStatus,
    source_raw_sha256: sourceRawSha256,
    source_raw_bytes: sourceRawBytes,
    source_raw_body: rawBody,
    bucket_source: CANDIDATE_BUCKET_POLICY.source_bucket,
    ignored_buckets: ignored,
    seed_schema_version: SEED_SERIALIZER_VERSION,
    seed_snapshot_sha256: verifiedSnapshotSha,
    provider_id_map_sha256: verifiedProviderMapSha,
    snapshot_memory_count: verifiedMemoryCount,
    duplicate_memory_ids_dropped: [],
    resolved_memory_ids: [],
    candidate_count: null,
    is_valid_empty: false,
    receipt_status: rejectReason === null ? "accepted" : "rejected",
    reject_reason: rejectReason,
  });

  const emptyIgnored: IgnoredBucketCounts = {
    knowledge_base_count: null,
    conversation_hits_count: null,
    conversation_thread_count: null,
  };

  const fail = (
    reason: string,
    detail: string,
    observedDatapackId: string | null = null,
    ignored: IgnoredBucketCounts = emptyIgnored,
  ): AdaptMekoResult => ({
    ok: false,
    reason,
    detail,
    provenance: baseProvenance(observedDatapackId, ignored, reason),
  });

  if (!snapshotCheck.ok) {
    return fail(snapshotCheck.reason, snapshotCheck.detail);
  }

  if (!Number.isInteger(limit) || limit < 1) {
    return fail("invalid_limit", "limit must be a positive integer");
  }
  if (input.httpStatus === 403) {
    return fail("edge_blocked", "HTTP status 403 is an edge block; classified before JSON or usage checks");
  }
  if (!Number.isInteger(input.httpStatus) || input.httpStatus < 200 || input.httpStatus >= 300) {
    return fail("http_error", `HTTP status ${input.httpStatus} is not 2xx`);
  }
  if (rawBody.length === 0) {
    return fail("empty_raw_body", "raw response body is empty");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return fail("invalid_json", "raw response body is not valid JSON");
  }
  if (!isPlainObject(parsed)) {
    return fail("response_not_object", "top-level JSON value must be an object");
  }
  if (parsed.error !== undefined && parsed.error !== null) {
    return fail("provider_error", "top-level error field is present");
  }

  const observedDatapackId = typeof parsed.datapack_id === "string" ? parsed.datapack_id : null;
  if (observedDatapackId === null || observedDatapackId !== input.expectedDatapackId) {
    return fail(
      "datapack_mismatch",
      `expected datapack_id ${input.expectedDatapackId}, got ${String(parsed.datapack_id)}`,
      observedDatapackId,
    );
  }

  if (!("result" in parsed) || parsed.result === undefined || parsed.result === null) {
    return fail("result_missing", "result field missing or null", observedDatapackId);
  }
  if (!isPlainObject(parsed.result)) {
    return fail("unsupported_result_shape", "result must be a plain object", observedDatapackId);
  }
  if (parsed.result.isError === true) {
    return fail("tool_is_error", "result.isError is true", observedDatapackId);
  }
  if (parsed.result.error !== undefined && parsed.result.error !== null) {
    return fail("provider_error", "result.error is present", observedDatapackId);
  }

  const results = parsed.result.results;
  if (!isPlainObject(results)) {
    return fail("unsupported_result_shape", "result.results must be a plain object", observedDatapackId);
  }
  if (!Array.isArray(results.memory)) {
    return fail("unsupported_result_shape", "result.results.memory must be an array", observedDatapackId);
  }

  let kbCount: number | null = null;
  if (results.knowledge_base !== undefined) {
    if (!Array.isArray(results.knowledge_base)) {
      return fail("unsupported_result_shape", "result.results.knowledge_base must be an array when present", observedDatapackId);
    }
    kbCount = results.knowledge_base.length;
  }

  let convHitsCount: number | null = null;
  let convThreadCount: number | null = null;
  if (results.conversation !== undefined) {
    if (!isPlainObject(results.conversation) || !Array.isArray(results.conversation.hits)) {
      return fail(
        "unsupported_result_shape",
        "result.results.conversation must be an object with array hits when present",
        observedDatapackId,
      );
    }
    convHitsCount = results.conversation.hits.length;
    if (results.conversation.thread !== undefined) {
      if (!Array.isArray(results.conversation.thread)) {
        return fail(
          "unsupported_result_shape",
          "result.results.conversation.thread must be an array when present",
          observedDatapackId,
        );
      }
      convThreadCount = results.conversation.thread.length;
    }
  }

  const ignored: IgnoredBucketCounts = {
    knowledge_base_count: kbCount,
    conversation_hits_count: convHitsCount,
    conversation_thread_count: convThreadCount,
  };

  const candidates: ApprovedMemory[] = [];
  const seenMemoryIds = new Set<string>();
  const duplicateDropped: string[] = [];
  const resolvedIds: string[] = [];

  for (let i = 0; i < results.memory.length; i++) {
    const extracted = extractor(results.memory[i], input.snapshot, input.expectedDatapackId);
    if (!extracted.ok) {
      return fail(
        extracted.reason,
        `memory[${i}]: ${extracted.detail ?? extracted.reason}`,
        observedDatapackId,
        ignored,
      );
    }
    const checked = validateStrictApprovedMemory(extracted.memory);
    if (!checked.ok) {
      return fail(
        "malformed_approved_memory",
        `memory[${i}]: ${checked.reason}`,
        observedDatapackId,
        ignored,
      );
    }
    const stableId = checked.memory.memory_id;
    if (seenMemoryIds.has(stableId)) {
      duplicateDropped.push(stableId);
      continue;
    }
    seenMemoryIds.add(stableId);
    if (candidates.length < limit) {
      candidates.push(checked.memory);
      resolvedIds.push(stableId);
    }
  }

  const isValidEmpty = results.memory.length === 0;
  const provenance: AdapterProvenance = {
    ...baseProvenance(observedDatapackId, ignored, null),
    duplicate_memory_ids_dropped: duplicateDropped,
    resolved_memory_ids: resolvedIds,
    candidate_count: candidates.length,
    is_valid_empty: isValidEmpty,
  };

  const collector_envelope: AdaptedCollectorEnvelope = {
    datapack_id: observedDatapackId,
    result: { candidates },
    provenance: {
      adapted_envelope: true,
      adapter_version: ADAPTER_VERSION,
      mapping_policy_version: MAPPING_POLICY_VERSION,
      source_raw_sha256: sourceRawSha256,
      source_raw_bytes: sourceRawBytes,
      seed_schema_version: SEED_SERIALIZER_VERSION,
      seed_snapshot_sha256: verifiedSnapshotSha!,
      provider_id_map_sha256: verifiedProviderMapSha!,
      snapshot_memory_count: verifiedMemoryCount!,
      bucket_source: CANDIDATE_BUCKET_POLICY.source_bucket,
      ignored_buckets: ignored,
      duplicate_memory_ids_dropped: duplicateDropped,
      is_valid_empty: isValidEmpty,
    },
  };

  return {
    ok: true,
    candidates,
    is_valid_empty: isValidEmpty,
    provenance,
    collector_envelope,
  };
}

/**
 * SearchProvider wrapper for runPresearch that:
 * 1) Requires an independently approved SnapshotPlanBinding and preflights snapshot + provider-ID
 *    map integrity BEFORE calling opts.upstream(req) or writing to provenancePath (zero side effects
 *    on missing/invalid/mismatched snapshot or binding).
 * 2) Preserves the exact upstream HTTP rawBody in a sidecar JSONL provenance ledger and passes an
 *    explicitly tagged adapted envelope to presearch.ts. Never mutates rawBody and pretends it is
 *    untouched HTTP bytes.
 */
export function createAdaptedPresearchProvider(opts: {
  upstream: SearchProvider;
  expectedDatapackId: string;
  snapshot: SeedSnapshot;
  expectedBinding: SnapshotPlanBinding;
  provenancePath: string;
  limit?: number;
  extractor?: SeededItemExtractor;
}): SearchProvider {
  return async (req: SearchProviderRequest): Promise<SearchProviderResponse> => {
    const preflight = preflightPinnedSnapshot({
      snapshot: opts.snapshot,
      expectedBinding: opts.expectedBinding,
    });
    if (!preflight.ok) {
      return {
        httpStatus: 422,
        rawBody: JSON.stringify({
          error: preflight.reason,
          detail: preflight.detail,
          preflight_blocked: true,
          adapter_version: ADAPTER_VERSION,
        }),
      };
    }
    const upstreamRes = await opts.upstream(req);
    const adapted = adaptMekoSearchResponse({
      rawBody: upstreamRes.rawBody,
      httpStatus: upstreamRes.httpStatus,
      expectedDatapackId: opts.expectedDatapackId,
      snapshot: opts.snapshot,
      expectedBinding: preflight.binding,
      limit: opts.limit,
      extractor: opts.extractor,
    });
    appendFileSync(
      opts.provenancePath,
      JSON.stringify({
        ticket_id: req.ticket_id,
        query: req.query,
        query_sha256: sha256Utf8(req.query),
        provenance: adapted.provenance,
      }) + "\n",
      "utf8",
    );
    if (!adapted.ok) {
      return {
        httpStatus: adapted.reason === "edge_blocked" ? 403 : 422,
        rawBody: JSON.stringify({
          error: adapted.reason,
          detail: adapted.detail,
          source_raw_sha256: adapted.provenance.source_raw_sha256,
          adapter_version: ADAPTER_VERSION,
        }),
      };
    }
    return {
      httpStatus: 200,
      rawBody: JSON.stringify(adapted.collector_envelope),
    };
  };
}
