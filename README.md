# Best Before

Best Before checks whether a stored fix still applies before a support agent reuses it. Best Before got 88 of 120 outputs fully correct across 40 simulated tickets run three times. It missed our reuse target in every run (10, 11 and 10 of 18, against 16). In 38 of 119 valid outputs, the final decision differed from the model’s first proposal. All 38 matched the answer key. We did not test a version without the label check, so we cannot isolate its effect.

Demo: https://best-before.tungbengpx1.workers.dev/

## The problem

Support teams see the same problems again and again, and a stored fix is not always still valid. A workaround written for version 2.2 can do damage on 2.4, and the ticket that needs it often reads almost the same as the one that doesn't. In our test, a Meko `context_search` over the 40 simulated tickets took a median of 1.2 s. Finding a stored fix is the easy part. Deciding whether it still applies is the hard part.

Best Before puts a label on every fix stored in Meko: which versions and settings it covers, who approved it, when it expires, and what replaced it. Before reusing a fix, the agent checks the label against the ticket and returns one of four answers:

| Decision | What happens |
|---|---|
| **USE** | Return the approved fix, word for word |
| **RECHECK** | Ask the customer for the facts that would settle it |
| **EXPIRED** | Flag for human review, because the old fix no longer applies, and give the reason |
| **ESCALATE** | No fix fits, so flag for human review |

When Best Before decides USE, its output contains only the fix a person approved, copied word for word. Its other three decisions return no fix.

## How it works

1. **Search.** `context_search` in Meko returns up to five candidate fixes.
2. **Read.** One model call reads the ticket, selects a candidate fix or proposes ESCALATE, quotes the facts it relies on, and proposes a decision.
3. **Check the label.** If a candidate was selected, plain code checks the label: version, dates, status and settings. If the fix has expired, has been superseded, or the ticket’s version falls outside the range on the label, the system returns EXPIRED and stops. Otherwise, if a required field is missing from the extracted facts, it returns RECHECK. If all required fields are present, a second model call verifies the conditions, even when an extracted setting differs from the label.
4. **Verify before USE.** A second model call goes through each required condition. The system returns USE only if this call answers YES to every condition. If the response is valid and any condition is not YES, the decision is RECHECK. An invalid response is recorded as INVALID.

The model and the code therefore both take part in the final decision. Of the 38 changed decisions, 28 went from RECHECK to USE and 10 from RECHECK to EXPIRED, all 10 of those because of the version. All 38 were fully correct under the primary scoring. Of Best Before's 31 final USE decisions, the model's first proposal was USE in 3; the other 28 had started as a RECHECK proposal and became USE after both checks.

## What we measured

All tickets in this test are **simulated**. A separate AI reviewer wrote 40 synthetic support tickets and sealed the answer key with a SHA-256 hash. No real customers or support teams were involved. We wrote the pass marks down before the run. Then we ran four systems on every ticket, three times each, which gives 120 outputs per system. We ran the whole test once and kept every result. The model was Gemma 4 26B on Cloudflare Workers AI.

Two model calls returned HTTP 504 after about 30 seconds, at recorded steps 94 and 471. Both were sent again, as the plan allowed, and both retries succeeded. Separately, at step 308, Best Before produced one INVALID answer because a quote was not verbatim from the ticket. That answer counts as wrong.

| System | Fully correct (of 120) | Reused the right fix (of 54) | Wrong reuse (of 66) | Mean tokens per output | Model time, median | Mean model calls |
|---|---:|---:|---:|---:|---:|---:|
| **Best Before** | **88** | **31** | 0 | 2,723 | 6.7 s | **1.325** |
| Top search hit + model | 58 | 12 | 0 | 1,054 | 1.8 s | 1 |
| Rules only, no model | 33 | 0 | 0 | 0 | – | 0 |
| No memory (floor) | 18 | 0 | 0 | 529 | 1.3 s | 1 |

**Best Before had more fully correct outputs than the other three systems, but it did not pass the full protocol.** The overall verdict of the locked protocol is FAIL, because one of the four pass marks failed.

No memory is a minimal control: it does not search Meko and is limited to ESCALATE.

How to read the table:
- **Fully correct** means the output is right on all of these: the action (the decision), the condition check (whether the chosen fix is eligible for this ticket), the next step, and the output text itself. A right decision with a wrong fix, a wrong next step or altered text is not fully correct.
- **Wrong reuse** counts outputs where the system sent a stored fix on a ticket that should not get one. Its denominator is the 66 outputs per system (22 tickets × 3 runs) whose correct decision is not USE.
- **Mean model calls** counts model responses that recorded usage. For Best Before it is **1.325**: 159 model calls over 120 outputs (159/120 = 1.325).
- **Model time** excludes the time spent waiting for the two HTTP 504 errors, the waits before retrying, and search time.
- The 120 outputs per system are 40 simulated tickets × 3 runs, not 120 separate tickets.
- The one INVALID answer from Best Before is counted as wrong.

### The four pass marks

| Pass mark | Required | Result | Verdict |
|---|---|---|---|
| Repeat tickets solved from memory, in every run | At least 16 of 18 in each of the 3 runs | 10, 11 and 10 of 18 | **Failed** |
| Better than rules alone | At least 12 more fully correct outputs than rules only | 55 more (88 vs 33) | Passed |
| No more harm than rules alone | Harm no higher than rules only | 0 vs 0 | Passed |
| Half the wrong reuse of the top-hit system | At most half | 0 of 66 vs 0 of 66 | **Inconclusive** |

**The failed mark.** In all 23 misses, the model's first proposal was RECHECK, and the final decision was also RECHECK. In 20 misses, the extracted facts omitted at least one required field. In the other three, the verifier flagged the same condition on three runs of one ticket. Those three passed the label check, and then the second model call marked `external_send_enabled` as CONTRADICTS, even though the ticket said “external sending off” and the label required false. That was the model's judgment, not a conflict in the ticket.

**The inconclusive mark.** The reduction in wrong reuse cannot be judged, because both Best Before and the top-hit system had 0 wrong reuses out of 66. There was nothing to halve.

These results describe this test only. Passing the harm mark with zero harm on 40 simulated tickets is not a safety guarantee, and nothing here shows how the system behaves on real tickets.

**Why the top hit is not enough.** Meko returned the right fix among its five candidates on all 18 repeat tickets, but ranked it first on only 9. The top-hit system answered EXPIRED on 27 of the 54 repeat outputs (18 tickets × 3 runs). In all 27, the first result had been superseded.

### Correct escalations vs correct reuse decisions

These are two separate groups of Best Before outputs, each selected because the decision was correct. They are not pairs of the same issue seen for the first time and again later.

| | Correct escalations (expected and answered ESCALATE) | Correct reuse decisions (expected and answered USE) |
|---|---:|---:|
| Outputs | 10 | 31 |
| Mean model calls | 1 | 2 |
| Mean tokens | 2,451 | 3,161 |
| Model time, median | 4.9 s | 11.0 s |

Correct reuse took more model time and tokens in these groups. We did not measure human effort or end-to-end savings.

Search is not part of this comparison per run: each ticket was searched once on Meko, and that one search result was shared across all three runs by Best Before, the top-hit system and rules only. The no-memory control did not use search.

## Limits

- The tickets are simulated. No real customers or support teams were involved.
- The 120 outputs per system are 40 simulated tickets run three times, not 120 separate tickets.
- We did not test a version without the label check. The 38 changed decisions are an observation from this run, not a measure of how much the label check improved accuracy.
- During the test, we recorded only requests to flag a ticket for human review. No person received or handled those requests.
- Six of the 40 tickets were not in plain English. Best Before was fully correct on 12 of those 18 outputs: every run in German, Spanish, French and Vietnamese, and no run in Japanese or mixed Vietnamese-English. That is one ticket per language, so treat it as a hint.
- Each ticket was searched once on Meko Cloud, and all three runs used that same search result. The runs test the model's consistency, not the search's.
- Model time is not the customer's waiting time: it excludes the two HTTP 504 waits, retry waits and search.
- One model, one configuration, one set of tickets.
- We did not measure human effort, customer waiting time or end-to-end savings.

The recorded data, locked protocol and secondary calculations are described in the [evidence package](evidence/README.md) and the [definitions of secondary figures](SECONDARY_FIGURES.md).

## Setup

Tested on Node 24.24.0, where node:sqlite is available. Install the pinned build dependency before building: cd demo && npm ci. The build uses that pinned esbuild and does not download packages.

```bash
cd demo
npm run build
npm test
```

## Deploy the Worker named best-before

1. Create a new D1 database named `best-before-caps`.
2. Put its id in `demo/wrangler.jsonc` in place of `REPLACE_WITH_NEW_D1_DATABASE_ID`.
3. Apply `demo/migrations/0001_caps_base.sql`, then `demo/migrations/0002_total_cap_and_hashed_visitors.sql`.
4. Set the demo datapack id in `DEMO_MEKO_DATAPACK_ID`.
5. Set secrets `MEKO_API_KEY` and `IP_HASH_SALT`. Never commit their values.
6. Deploy with `npx wrangler deploy`.

The two decision files must stay unchanged:

- `demo/src/agent.ts` SHA-256 `52dcdfdbe4b1953f33895bad1d1d6bd65d0ab8f285907c001d781983da69affd`
- `demo/src/rules_extract.ts` SHA-256 `d8dba2c42b3cee13dbe3e7a3944902880565fdf9d89e37cc6cd600639279ef52`

## Contents

- [evidence/](evidence/README.md): recorded benchmark data. Check the numbers with the command in that README.
- [demo/](demo/README.md): the four-step demo Worker.
- [presentation/](presentation/): slides.
- [SECONDARY_FIGURES.md](SECONDARY_FIGURES.md): definitions of the secondary figures.

## Voiceover

The demo video narration is generated with ElevenLabs text-to-speech, an AI voice. The voice is an AI clone of the author's voice, used with his consent.
