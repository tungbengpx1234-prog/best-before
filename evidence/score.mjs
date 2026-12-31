// Offline. Rebuilds every score in results/ from the raw run. Usage: node --experimental-strip-types score.mjs
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const read = (p) => JSON.parse(fs.readFileSync(at(p), 'utf8'));
const { exportScorerRowsFromController } = await import('./code/best-before-thin-bench/src/controller.ts');
const { scoreExperiment } = await import('./code/best-before-structured-scorer/structured_scorer.mjs');

const COMMITMENT = '144d46a37a677561927b27d627906753d0e1aeecac9945b4eddefa952c7c8952';
const seal = createHash('sha256').update(fs.readFileSync(at('answer-key/nonce.bin'))).update(fs.readFileSync(at('answer-key/answer_key.json'))).digest('hex');
if (seal !== COMMITMENT) throw new Error('Answer key does not match the hash recorded before the run.');
console.log('Answer key matches the hash recorded before the run.');

const run = exportScorerRowsFromController({
  tickets: read('data/search/PHASE_A_TICKETS.json'),
  presearch: { filePath: at('data/search/phase_a_capture.json'), manifestPath: at('data/search/phase_a_manifest.json') },
  workDir: at('data/run'),
  snapshotBinding: read('data/search/snapshot-binding.json'),
  requireSnapshotBinding: true, expectedTicketCount: 40, runs: 3,
});
if (!run.ok) throw new Error(`Raw run failed its own checks: ${run.stop}`);

const memories = read('data/memories.json').memories.map((m) => ({
  memory_id: m.memory_id,
  condition_ids: ['version', ...Object.keys(m.required_configuration).sort().map((k) => `configuration.${k}`), ...Object.keys(m.required_observations).sort().map((k) => `observation.${k}`)],
  fix: m.fix,
}));
const key = read('answer-key/answer_key.json');
let same = true;
for (const [name, cases] of [['primary', key.cases], ['sensitivity', key.sensitivity_cases]]) {
  const result = scoreExperiment({ rows: run.rows, cases, memories });
  const match = JSON.stringify(result, null, 1) === fs.readFileSync(at(`results/score_${name}.json`), 'utf8');
  same &&= match;
  console.log(`\n${name}: ${match ? 'identical to' : 'DIFFERENT from'} results/score_${name}.json`);
  console.table(Object.fromEntries(Object.entries(result.summaries).map(([s, v]) => [s, { 'fully correct /120': v.full_correct, 'right fix reused /54': v.correct_eligible_recall, 'wrong reuse': v.false_reuse, harm: v.harm, invalid: v.invalid }])));
  if (name === 'primary') for (const [g, v] of Object.entries(result.gates)) console.log(`pass mark ${g}: ${v.status}`);
}

const protocol = createHash('sha256').update(fs.readFileSync(at('protocol.md'))).digest('hex');
const pinned = '87f5a18e94505c8c0c34bc5330eb2ca8babb03337340a3d7e3cb6869630347a3';
console.log(`\nprotocol.md ${protocol === pinned ? 'matches' : 'DOES NOT match'} the hash pinned before the run.`);
same &&= protocol === pinned;

const { secondary } = await import('./secondary.mjs');
const figures = secondary({ read, at, key });
const figuresMatch = JSON.stringify(figures) === JSON.stringify(read('results/secondary.json'));
console.log(`secondary figures: ${figuresMatch ? 'identical to' : 'DIFFERENT from'} results/secondary.json`);
console.table(figures.per_system);
same &&= figuresMatch;
process.exit(same ? 0 : 1);
