// Token, time and search figures used in the write-up. Imported by score.mjs.
import fs from 'node:fs';

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const median = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const lines = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

export function secondary({ read, at, key }) {
  const gold = new Map(key.cases.map((c) => [c.case_id, c]));
  const tickets = read('data/search/PHASE_A_TICKETS.json');
  const locale = new Map((Array.isArray(tickets) ? tickets : tickets.tickets).map((t) => [t.ticket_id, t.locale]));
  const correct = new Set(read('results/score_primary.json').rows.filter((r) => r.full_correct === true).map((r) => `${r.case_id}:${r.run}:${r.system}`));
  const usage = new Map();
  for (const f of fs.readdirSync(at('data/run/steps'))) {
    const u = lines(at(`data/run/steps/${f}`)).map((d) => d.raw?.usage).filter(Boolean);
    usage.set(Number(/step_(\d+)_/.exec(f)[1]), { tokens: u.reduce((n, x) => n + x.input_tokens + x.output_tokens, 0), calls: u.length });
  }
  const rows = lines(at('data/run/controller_outputs.jsonl'));
  const describe = (R) => ({
    outputs: R.length,
    tokens_mean: Math.round(mean(R.map((r) => usage.get(r.step_index).tokens))),
    model_seconds_median: Number((median(R.map((r) => r.timing.model_total_ms)) / 1000).toFixed(1)),
    model_calls_mean: Number(mean(R.map((r) => usage.get(r.step_index).calls)).toFixed(3)),
  });
  const bb = rows.filter((r) => r.system === 'best_before');
  const wanted = (r) => gold.get(r.ticket_id).decision;
  const first = bb.filter((r) => r.run_index === 0);
  const use = first.filter((r) => wanted(r) === 'USE').map((r) => ({ ok: gold.get(r.ticket_id).eligible_memory_ids, got: r.scorer_row.trace.retrieved_memory_ids ?? [] }));
  const missed = bb.filter((r) => wanted(r) === 'USE' && r.output.decision === 'RECHECK');
  // The model's own proposed decision, before the label check and the second call.
  const proposed = (r) => { try { return JSON.parse(r.output.raw_model_output.trim().replace(/^```json\s*/, '').replace(/```$/, '')).decision; } catch { return null; } };
  const overruled = bb.filter((r) => r.output.status === 'OK' && proposed(r) !== r.output.decision);
  const reused = bb.filter((r) => r.output.status === 'OK' && r.output.decision === 'USE');
  return {
    per_system: Object.fromEntries(['no_memory', 'nearest_memory', 'best_before', 'rules_only'].map((s) => [s, describe(rows.filter((r) => r.system === s))])),
    best_before_correct_escalations: describe(bb.filter((r) => wanted(r) === 'ESCALATE' && r.output.decision === 'ESCALATE')),
    best_before_correct_reuse: describe(bb.filter((r) => wanted(r) === 'USE' && r.output.decision === 'USE')),
    meko_search_seconds_median_over_40_tickets: Number((median(first.map((r) => r.timing.per_ticket[0].presearch_ms)) / 1000).toFixed(1)),
    right_fix_in_top_five: [use.filter((u) => u.ok.some((m) => u.got.includes(m))).length, use.length],
    right_fix_ranked_first: [use.filter((u) => u.ok.includes(u.got[0])).length, use.length],
    nearest_memory_called_reusable_expired: [rows.filter((r) => r.system === 'nearest_memory' && wanted(r) === 'USE' && r.output.decision === 'EXPIRED').length, 54],
    best_before_reusable_but_asked: { total: missed.length, after_one_call: missed.filter((r) => usage.get(r.step_index).calls === 1).length, after_two_calls: missed.filter((r) => usage.get(r.step_index).calls === 2).length },
    best_before_label_check_overruled_model: {
      outputs: overruled.length,
      ended_in_right_decision: overruled.filter((r) => r.output.decision === wanted(r)).length,
      recheck_to_use: overruled.filter((r) => proposed(r) === 'RECHECK' && r.output.decision === 'USE').length,
      recheck_to_expired: overruled.filter((r) => proposed(r) === 'RECHECK' && r.output.decision === 'EXPIRED').length,
    },
    best_before_use_answers: { total: reused.length, proposed_by_model: reused.filter((r) => proposed(r) === 'USE').length },
    best_before_correct_of_3_by_locale: Object.fromEntries([...locale].filter(([, l]) => l !== 'en').sort((a, b) => (a[1] < b[1] ? -1 : 1)).map(([id, l]) => [l, [0, 1, 2].filter((k) => correct.has(`${id}:${k}:best_before`)).length])),
  };
}
