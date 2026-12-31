# Secondary figures: definitions for an independent recount

1. Mean tokens per output, for each system: the sum of `usage.input_tokens + usage.output_tokens` over every response that has `usage` in the step files, divided by 120, rounded to a whole number.
2. Median model time per output, for each system: `timing.model_total_ms`, converted to seconds, with one decimal place.
3. "Correct escalations": Best Before outputs whose answer is ESCALATE and whose final decision is ESCALATE. Report the number of outputs, mean tokens, median seconds, and mean number of model responses.
4. "Correct reuse decisions": the same measures, for outputs whose answer is USE and whose final decision is USE.
5. Among the 18 USE tickets: how many have the correct memory in the list returned by Meko, and how many have the correct memory ranked first.
6. nearest_memory: how many of the 54 USE outputs were returned as EXPIRED.
7. Best Before by language, for the six tickets whose `locale` is not `en`: how many of the 3 outputs for each ticket are fully correct.
8. For the 119 Best Before outputs with `output.status = OK`: compare `decision` in `raw_model_output` of the first model call (the model's proposal) with `output.decision` (the final decision). How many differ, and by which pairs? Of those, how many have a final decision that matches the answer key?
9. Among outputs whose final decision is USE: how many did the model itself propose as USE?
10. For the 23 outputs whose answer is USE but whose final decision is RECHECK: which step decided? Read `runSystem` and `hardCheck` in `agent.ts`, and the `verification` field.

The computed secondary results are in evidence/results/secondary.json.
