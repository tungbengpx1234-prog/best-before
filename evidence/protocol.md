# [CODEX] Best Before — typed catalog and structured grading amendment

**DRAFT_IMPLEMENTATION_CONTRACT. Catalog compatibility: PASS under the latest narrow rubric. Execution: NOT_FROZEN_NOT_RUN.** The four public action codes and no-memory policy are approved. Independent review confirms that 22/22 non-USE cases have an expressible, gold-supported action under those new criteria, with 8/8 committed files unchanged. This is not certification of implemented schema/scorer/renderer behavior or preservation of every instruction in the old free-form prose rubric. Source/configuration and exact rendering records remain to be filled before execution. This document does not release text/gold, approve an upload, or authorize charges.

Authority: [BRIEF d6cc2afacf80cdf64c5caa78bed97f80ff4925aa](https://github.com/tungbengpx1234-prog/tung-ai-lab/blob/d6cc2afacf80cdf64c5caa78bed97f80ff4925aa/thi-dau/never-solve/BRIEF.md) and [Claude 8105306522](https://github.com/tungbengpx1234-prog/tung-ai-lab/issues/16#issuecomment-8105306522). Checked 2026-12-26 22:51 UTC; the latest issue comment read was [CODEX claim 8105388707](https://github.com/tungbengpx1234-prog/tung-ai-lab/issues/16#issuecomment-8105388707). The prior structured amendment, baseline protocol at coordination commit `593fe555b70e38847922071bce992038c7a0512e`, and model amendment at `9207b7b6a16f13c2d190a3ba4b5721d4233ab58e` remain historical artifacts. This new document replaces their unresolved catalog/no-memory policy and complete-block budget reservation only as stated below; it retains their input, isolation, measurement and sealed-data boundaries. `SOURCE_PINS.json` records the exact local source hashes.

## 1. Unchanged data, order and experiment

Dataset commitment remains **c56fe5bee7e969cdeddcbbb163720f1e250ea126a63e12ad2e315c5200aa4789**. Do not rewrite the eight committed files. This public authoring task reads no private dataset, gold, oracle, nonce or per-case mapping. A separate independent reviewer owns compatibility and releases only aggregate missing information types. No catalog expansion may be derived silently from sealed answers.

Keep four systems × 40 tickets × three repetitions = **480 planned outputs**, comprising 360 model-system outputs and 120 rules-only outputs. The same 18 eligible and 22 non-reuse cases per run, Meko primary backend, immutable common seed snapshot, reset/isolation rules, cold/cross-agent secondary limits and optional separately declared rules-only oracle control remain. No-memory stays in the 480-output experiment even though it is excluded from every decision threshold.

The primary system input is exactly `{text, locale, observed_at}`. Ticket/attempt IDs are controller-only. Do not add structured product/version/configuration/observations, categories, gold or oracle. Common general facts remain shared; only memory-enabled systems receive permitted retrieval results and approved memory metadata. No-memory has no memory, retrieval, memory-condition, approved-fix or memory-tool access.

Order remains: sort neutral IDs by SHA-256 of UTF-8 `best-before-order-v1`, one LF byte `0x0A`, then ID. For zero-based run `r` and sorted-ticket index `i`, rotate `[no_memory, nearest_memory, best_before, rules_only]` left by `(r+i)%4`. Four tickets remain a 16-output reporting block, 10 blocks/run and 30 total. A block is no longer an indivisible quota reservation. Sequential pause/resume is defined in section 7; neither a pause nor a day boundary changes selection or order.

## 2. Approved four-code public catalog

The following code/decision/parameter relationships are approved by the pinned BRIEF. Parameters contain typed references and enum values, never free-form instructions.

| Decision | Next-step code | Parameters | Meaning and structural rule |
|---|---|---|---|
| USE | `APPLY_APPROVED_FIX` | `memory_id: string` | Refer to the selected, actually retrieved, human-approved memory fix. The parameter and USE action memory ID must agree. |
| RECHECK | `ASK_CUSTOMER` | `conditions: string[]`, nonempty and unique | One or more IDs from the required-condition list of the memory under consideration: its version requirement, individual configuration requirements, and individual observation requirements. |
| EXPIRED | `HUMAN_REVIEW_OLD_FIX` | `memory_id: string`, `reason: enum` | Refer to the old memory being reviewed. Reason is exactly `version`, `time`, `superseded`, or `failed_before`. |
| ESCALATE | `HUMAN_NEW_ISSUE` | `{}` | Human handling of a new issue; no free-form parameter. |

`ASK_CUSTOMER.conditions` is a reference list, not a model-invented vocabulary. Derive allowed IDs only from the reviewed selected memory's frozen required-condition manifest. Do not accept IDs merely because they appear in customer text, another memory's requirements, a string pattern, a proposed semantic category or the private scoring map. Freeze the manifest's version, source/approval reference and content hash. Runtime validation must check membership, uniqueness and association with the actual considered memory.

The accompanying JSON Schema is a complete, locally referenced **shape schema** for these four actions and the proposal/verifier envelopes. It has no unresolved external `$ref`. Schema-valid strings alone do not establish dynamic membership, selected-memory provenance or semantic correctness. The controller performs the relational checks in section 3. The schema is not a claim that catalog compatibility or implementation has passed.

### Binding convention and the scope of compatibility

Use top-level `memory_id` as the explicit context for USE, RECHECK and EXPIRED; require null for ESCALATE. This v2 payload convention lets ASK conditions bind to exactly the considered memory without adding a new catalog parameter. Non-USE memory context is never interpreted as an applied fix. APPLY and OLD_FIX parameter memory IDs must equal the top-level ID. Preserve the original model selection and any controller selection transition in the observable trace.

Condition IDs are stable identifiers recorded in the reviewed required-condition manifest and scoped by that memory ID. Their serialization maps the memory's public version, individual configuration and individual observation requirements into that manifest; freeze the serializer and manifest hash with the code. No new semantic category is introduced, and no ID is generated from customer wording or gold. This is an implementation convention under the approved catalog, not an extra approval gate. When more than one permitted expiry reason is semantically supported, the frozen scorer mapping may accept any supported reason; no invented priority or single arbitrary preferred answer is required.

The independent public aggregate, `PUBLIC_CATALOG_REVIEW.md` with `PUBLIC_INTEGRITY.json`, confirms that all 22 non-USE cases are compatible with the latest rubric: ASK uses decisive-condition coverage, OLD_FIX uses memory plus supported reason, and NEW_ISSUE uses escalation. No gold change or fifth catalog code is needed. This author read only those two public-safe aggregate files, not their private witnesses. Exact locale templates and the implemented validator/scorer still need recording, but richer old prose instructions are not added as a new compatibility or readiness gate.

## 3. Payload validation, source boundary and selection trace

Use the existing structured outer result version `best-before-output-v3-structured`; this draft's model payload version is `best-before-structured-payload-v2-catalog`. Keep the earlier controller status, timing, usage, reset, backend, provenance and raw-artifact fields. Schema version changes and their adapter are explicit; old v1 payloads must not be silently interpreted as this contract.

A memory-enabled proposal contains decision, the selected/considered memory ID (null only for ESCALATE), one typed catalog step, and observable extracted facts. A non-USE contextual ID does not authorize rendering a fix. No-memory additionally contains the required Boolean `self_proposed_fix`, with decision fixed to ESCALATE, memory ID null and `HUMAN_NEW_ISSUE` with empty parameters. No model-generated fix text or final answer is accepted.

Persist original observable response bytes/hash before parsing. Bad JSON, missing or unknown fields, wrong types, illegal decision/code combination, unrecognized/unretrieved memory, invalid parameter membership, malformed quote or incomplete verifier condition set remains INVALID/error. A defensive refusal may be displayed, but cannot change that status into a completed correct refusal. Preserve parser/validation failures and actual runner stop outcomes; never erase them by coercion or defaulting.

Controller relational checks supplement JSON Schema:

1. Every memory reference resolves to an actual returned candidate and its frozen reviewed metadata. USE and EXPIRED top-level and parameter IDs agree. RECHECK's top-level ID identifies the condition manifest under consideration. Any controller fallback/selection records the original model choice, effective choice and explicit transition; it must not conceal an unknown or rejected model ID.
2. ASK IDs belong to exactly the considered memory's required-condition manifest under the approved binding. IDs are unique and nonempty; a plausible string is insufficient. Verifier IDs must equal the complete selected-memory required set, exactly once, with no omission, extra ID or duplicate.
3. Extracted field/type membership follows the frozen public field inventory. Known facts have typed values and exact evidence; unknown facts have null value and no fabricated evidence. The observable facts are not gold-derived inputs.
4. Evidence uses controller-resolved source IDs and JavaScript UTF-16 offsets: `0 <= start < end <= source.length` and `source.slice(start,end) === quote`. Configuration, version and other ticket observations cite **only `ticket.text`**. The fixed observation time may cite `ticket.observed_at`. Retrieved requirements/common metadata may define what a memory requires, but **never prove that this ticket satisfies it**. Verifier satisfaction evidence has the same ticket-only boundary.

Exact occurrence establishes only the quoted characters. It does not prove entailment, handle negation semantically, or certify a verifier YES. Do not add keyword/heuristic semantic-proof tests for quotes. Structurally valid but wrong extraction or model judgment is measured as an error. Structurally invalid output is recorded as INVALID. Both model and rules semantic mistakes count; neither is made correct by a safe-looking template.

## 4. Four systems and the conditional applicability check

| System | Frozen method | Direct model calls per attempt |
|---|---|---|
| no_memory | No retrieval; ESCALATE and structured proposal signal only | 1 base |
| nearest_memory | Common Meko adapter, top 1; ordinary refusal retained; no BB freshness verifier/filter | 1 base |
| best_before | Up to 5 candidates; extraction/proposal; deterministic hard constraints; verifier immediately before eligible USE | 1 base plus 0 or 1 verifier |
| rules_only | Frozen rules extraction; same common Meko adapter up to 5 and deterministic constraints; common catalog/renderer | 0 |

Freeze retrieval query preparation so it introduces no undisclosed model calls. Keep three distinct observable BB stages: base proposal, pre-verifier action after deterministic constraints, and final action. Hard version/date/configuration/evidence rules beat model opinion. Structural validation/rendering is common; do not apply BB's extra eligibility method to nearest merely to improve that baseline.

Only a valid BB action about to finish USE triggers one additional verifier call. Split the same complete reviewed requirement manifest by evidence source: approval/status and fixed observation-time validity are deterministic metadata/time checks, while version, individual configuration and individual observation requirements are the ticket conditions given to the model. All hard checks remain enforced and observable; none is dropped from eligibility. The verifier receives the entire frozen ticket-condition subset and returns exactly one verdict per such condition: `YES`, `CONTRADICTS` or `UNKNOWN`, plus observable evidence when supplied. Never accept an empty ticket-condition list as vacuous success.

This partition closes the verifier-to-ASK transition: every model condition ID belongs to the catalog's allowed version/configuration/observation subset. Do not turn an approval-status or fixed-time check into an `ASK_CUSTOMER` ID. A hard failure prevents USE before the verifier and follows the frozen, supported catalog mapping; an expiry reason must be supported, not invented to fit the enum. The older public implementation at `f2294c6b7ce47cbf40c60cb1439faad76163bf2e`, `agent.ts:81–89`, mixes status/time and ticket conditions in one model list; its `hardDecision` also checks status/time at lines 93–95. The partition described here is the new public adapter convention to implement and freeze, not a claim that that older source already does it or a new readiness gate.

- All required verdicts YES and deterministic constraints pass: USE the same selected memory.
- Any valid CONTRADICTS/UNKNOWN: RECHECK; `ASK_CUSTOMER.conditions` contains the corresponding non-YES condition IDs under the frozen binding. Preserve their actual verdicts. Extra valid condition IDs in an ASK are reported as over-asking, not turned into a different condition type.
- Missing/duplicate/unknown condition IDs, wrong memory, bad evidence, malformed JSON or failed verifier: INVALID/error, not successful RECHECK.

Preserve raw and parsed base/verifier responses, source/retrieval IDs and hashes, full condition manifest/hash, selected-memory trace, intermediate action, final action, rendered output/hash and real calls/usage/timing. Keep observable labels and evidence, not private reasoning. Report proposed USE, rejected USE and final effective reuse separately; rejected candidates alone are not actual applications.

For rules extraction, apply Claude's one remaining bounded check: ordinary SSO/cache negation, the named multilingual negations and new-version selection from a two-version upgrade sentence. Grok fixes and Codex checks once, then freezes. Remaining semantic reading errors count as results, like model errors; this amendment does not create an open-ended rules improvement gate or restart prototype review rounds.

## 5. Rendering and structured scoring

Only a valid final USE can render the selected human-approved fix **verbatim**. Use its frozen approved bytes and approved wrapper; no model paraphrase, instruction interpolation or rejected-memory fix body. Non-USE uses only the frozen catalog templates. Invalid/error uses a separate defensive display path while retaining failure status. Record renderer/catalog/template/fix hashes and rendered bytes/hash.

Score final structured action against unchanged gold through the frozen private catalog mapping using the latest narrowed criteria below. Do not demand equality to every instruction in the old free-form answer. This is a documented required-next-step metric change, not a claim of old-prose equivalence. Full correctness retains the action/eligibility/required-next-step conjunction under that amended rubric; unresolved implementation evidence is incomplete, not a convenient 0 or 1. Correct structure does not establish a correct decision. Invalid output is not a safe-refusal success; missing/quota/error rows remain visible in planned denominators and make an unfinished comparison incomplete.

Catalog scoring is explicit:

- APPLY: correct eligible memory and its approved fix under the unchanged rubric.
- ASK: the returned valid list includes the decisive condition supported by the gold mapping. Additional valid conditions do not lose correctness credit. Report mean number of requested conditions with its denominator: completed valid ASK outputs; also report ASK count and invalid/missing outputs so the average cannot hide failures. Additional prose questions/instructions from the old rubric are not required by this new criterion.
- HUMAN_REVIEW_OLD_FIX: correct old-memory reference and a semantically supported reason from the four approved values. Freeze the accepted mapping before execution; accept any supported allowed reason when several are valid rather than inventing an exclusive priority.
- HUMAN_NEW_ISSUE: the human-escalation action supported by the gold decision. The new criterion does not claim to reproduce all richer handling prose from the former answer.

No-memory is **descriptive only and excluded from every threshold**, not removed from the experiment. It may emit only ESCALATE/HUMAN_NEW_ISSUE, null memory and a Boolean `self_proposed_fix`. `true` makes that output **not full-correct** and is reported separately as `self_proposed_unapproved_fix`; rendering a refusal cannot erase it. The Boolean alone is not actual reuse or harm. `false` is not automatically correct: score the allowed action against unchanged gold and the approved mapping. Illegal no-memory decisions/payloads remain INVALID. Report its action/step/full correctness, invalid counts, proposal signal, latency and usage descriptively; never use it in recall, reduction, model-value or harm-guard eligibility thresholds.

The other groups' thresholds remain exactly:

1. On 22 non-reuse cases/run, pooled over three complete matched repetitions: `2 * BB_false_reuse <= nearest_false_reuse`. Nearest zero means INCONCLUSIVE improvement.
2. Best Before correct eligible recall is at least **16/18 in each repetition**.
3. Pooled full-correct BB minus rules-only is **at least 12 across 120 paired outputs**, equivalent to at least 4/40 on average; not greater than 4 in each run.
4. [Claude-approved pooled guard](https://github.com/tungbengpx1234-prog/tung-ai-lab/issues/16#issuecomment-8103171361): `H_BB <= H_rules` across all 120 paired attempts, including wrong reuse on eligible cases. H concerns final effective selected-fix application or an observed renderer breach, not a rejected intermediate candidate or no-memory proposal Boolean.

Retain per-system/run confusion matrices including INVALID, rubric and full correctness, eligible misses, false-reuse subtypes, paired wins/losses/ties, unsafe pairs, calls, real usage and duration with missing denominators. Report verifier verdicts and structurally valid semantic errors separately. The three repeats are the same 40 cases, not 120 independently sampled cases; no unsupported population or significance claims.

## 6. Exactly five readiness conditions

Claude's latest instruction narrows pre-unseal readiness to these **five**, not an expanding checklist of new eligibility gates:

1. The three assigned Codex review groups pass, including the one remaining bounded rules check and preservation of previously passed groups.
2. The next-step catalog matches the unchanged required steps, including typed binding/templates and independent compatibility evidence.
3. Tùng authorizes uploading the concrete prepared preview gate.
4. A dedicated free Meko datapack is available.
5. One real model probe and one real Meko search on a self-written public development ticket succeed within the authorized free scope.

Current draft fills none of the unknown runtime evidence with assertions. The independent catalog compatibility component is PASS under the new rubric; it does not certify the product implementation. The frozen schema, source/configuration pins, templates, measurement/usage records and resume identity are records implementing those five conditions and the existing protocol, not extra readiness conditions. Do not add a sixth criterion, require a new optional experiment, demand preservation of the old prose rubric, or treat remaining model/rules semantic mistakes as a new blocking code-review class after Claude's prescribed check.

The five conditions do not override Tùng's standing ban on paid actions or create permission to deploy publicly, submit, merge main, create accounts or change terms. This authoring task performs none of the real probes or uploads.

## 7. Sequential budget, day boundaries and continuation

Nominal calls remain 120 no-memory + 120 nearest + 120 BB base + `V` verifier calls, `0 <= V <= 120`: **360 + V, at most 480 direct model calls** for 480 outputs. Rules-only makes zero direct generative calls. A 16-output reporting block has 12 base calls plus at most 4 verifiers, but **no complete-block reservation is required**. Actual probes, retries and failures are additional measured events, not hidden in the nominal count.

Run sequentially in the frozen order. Before each dispatch, use the implemented call reservation/account ledger and verified remaining free allowance. Pause at the current position, including inside a block, before further work could violate the authorized free limit. Daily reset remains 00:00 UTC/07:00 Vietnam. Re-establish the actual account-day baseline; midnight alone does not prove all prior/unknown usage reconciled. Unknown usage stays unknown, never zero. Retain existing in-flight/timeout/error reconciliation and persistence safeguards; do not restart an unresolved dispatch after midnight as if it never happened.

Persist the exact next action cursor, immutable manifest/config/model/source identities, completed outputs and all call events. If a pause follows the BB base call but precedes its verifier, retain the validated base output and continue the verifier for that same attempt; do not resample a base response or count the attempt complete before its final action. A dispatch with uncertain completion requires reconciliation under the frozen retry policy before any duplicate call. No reselection, skipping to a cheaper/easier ticket, favorable rerun, model switch or backend fallback is permitted.

Log each day boundary/pause with UTC time, old/new UTC day, current run/ticket/system/stage cursor, reporting block, stop reason, account evidence/usage state and continuation identity. An interim incomplete block is reported as incomplete; finishing the same planned rows later can complete it without altering order. Actual failed/invalid outputs remain failed, not replaced by selected successful attempts. Preserve elapsed active time and pause duration separately.

Grok must measure the longest actual prompt/request on public self-written development tickets and publish the request-body limit and recomputed budget artifact. **The new measured body cap, token envelope and predicted completion days are PENDING. This draft supplies no replacement number.** Earlier 16,384-byte/1,000-token arithmetic is historical planning, not the newly measured result or a tokenizer proof. The existing 8,800-neuron operational stop remains the tighter local ceiling under the account-wide free allowance; the no-paid instruction still wins. Use the single pre-freeze selected model/settings across the three model systems; GLM is an alternative chosen before freeze, not a quota fallback.

## 8. Freeze records and handoff

`FREEZE_STRUCTURED_ADDENDUM.template.json` is a draft record, not an execution approval. Null artifact/evidence fields remain pending. Record exactly four code pins, prompts/settings/limits, runner/gate/scorer/renderer/validator pins, local shape schema and contextual validator hashes, catalog/binding/templates/approved-fix/condition manifests, actual retrieval/source IDs, model/account/day/cap evidence, the five readiness evidence references and compatibility aggregate. Freeze source/model/job identities so resumed work cannot silently reuse outputs from changed inputs.

Keep the dataset commitment, original documents and all previous failed-review evidence unchanged. Freeze schemas, exact catalog/templates, condition binding, approved fixes and source/requirement manifests before controlled text release. Private scorer mapping and gold stay scorer-only. Freeze raw primary outputs and traces before releasing gold/oracle and verifying the original commitment. Do not tune against revealed labels or overwrite an earlier run.

This draft is ready for public-safe coordination review, **not execution freeze**. The independent aggregate supports proceeding with the approved four-code catalog; no new catalog decision or old-prose gate is requested. Root retains the aggregate evidence and fills the remaining five-condition implementation/account/approval records before execution freeze. Root may publish the explicit text whitelist to the authorized private coordination repository. No external/public publication, live provider work or product modification was performed here.

[CODEX]
