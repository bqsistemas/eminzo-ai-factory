// `job metrics baseline [--json]`: a read-only baseline over the finished jobs on this machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { baselineText, computeBaseline } from '../factory/lib/baseline.js';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const leaf = (input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, tool_calls) => (
  { input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens, tool_calls });
const usage = (builder, reviewer) => ({
  by_role: { builder, ...(reviewer ? { 'review-code': reviewer } : {}) }, by_round: {},
});

const JOBS = {
  '001-a': { stage: 'merged', round: 1, cost_usd: 10, cost_status: 'available', usage_by_agent: usage(leaf(100, 1000, 5000, 10, 20), leaf(10, 100, 0, 0, 4)), gate: 'PASS' },
  '002-b': { stage: 'merged', round: 2, cost_usd: 20, cost_status: 'available', usage_by_agent: usage(leaf(300, 3000, 7000, 30, 40)), gate: 'FAIL' },
  '003-c': { stage: 'rejected', round: 1, cost_usd: 6, cost_status: 'available' },
  '004-d': { stage: 'merged', round: 1, provider: 'codex', cost_usd: null, cost_status: 'unavailable', cost_reason: 'no_associated_usage' },
  '005-e': { stage: 'build', round: 1, cost_usd: 99, cost_status: 'available', usage_by_agent: usage(leaf(1, 1, 1, 1, 1)) },
  '007-g': { stage: 'merged', round: 1, provider: 'codex', cost_usd: 4, cost_status: 'available', usage_by_agent: usage(leaf(200, 2000, 100, null, null)), gate: 'PASS' },
};

function fixture({ jobs = JOBS, broken = [] } = {}) {
  const root = tempDir('baseline-');
  mkdirSync(join(root, 'factory'), { recursive: true });
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main' }));
  for (const [id, { gate, ...rest }] of Object.entries(jobs)) {
    const dir = join(root, 'factory/jobs', id);
    mkdirSync(join(dir, 'round-1'), { recursive: true });
    writeFileSync(join(dir, 'job.json'), JSON.stringify({ id, ...rest }));
    if (gate) writeFileSync(join(dir, 'round-1/checks.md'), `GATE: ${gate}\n`);
  }
  for (const id of broken) {
    mkdirSync(join(root, 'factory/jobs', id), { recursive: true });
    writeFileSync(join(root, 'factory/jobs', id, 'job.json'), '{ not json');
  }
  return root;
}

const ORCH = { claude: { sessions: 2, cost_usd: 3.5 }, codex: 'not reported' };

test('the baseline counts jobs, merged jobs and cost per merged PR from finished jobs with known cost', () => {
  const b = computeBaseline(fixture({ broken: ['006-f'] }), { orchestrator: ORCH });
  assert.equal(b.jobs.readable, 6);
  assert.equal(b.jobs.unreadable, 1);
  assert.equal(b.jobs.finished, 5);
  assert.equal(b.jobs.merged, 4);
  // known cost of finished jobs: 10 + 20 + 6 + 4 = 40, over the 3 merged jobs with known cost (004-d is merged with unknown cost,
  // so it is reported apart and stays out of the denominator); the running job is out
  assert.deepEqual(b.cost, { known_jobs: 4, unknown_jobs: 1, merged_known_cost: 3, merged_unknown_cost: 1, total_usd: 40, per_merged_pr_usd: 40 / 3, median_per_job_usd: 8 });
});

test('cost per merged PR is null when no merged job has a known cost', () => {
  const jobs = { '001-a': { stage: 'merged', round: 1, cost_status: 'unavailable', cost_usd: null },
    '002-b': { stage: 'rejected', round: 1, cost_usd: 5, cost_status: 'available' } };
  const b = computeBaseline(fixture({ jobs }), { orchestrator: ORCH });
  assert.equal(b.cost.per_merged_pr_usd, null);
  assert.equal(b.cost.merged_unknown_cost, 1);
  assert.equal(b.cost.total_usd, 5);
});

test('rounds per job and first-pass yield reuse the metrics definitions', () => {
  const b = computeBaseline(fixture(), { orchestrator: ORCH });
  assert.deepEqual(b.rounds_per_job, { median: 1, jobs: 5 });
  assert.deepEqual(b.first_pass_yield, { passed: 2, total: 3, rate: 0.667 });
});

test('per role medians skip null fields and jobs without usage are counted, never zero', () => {
  const b = computeBaseline(fixture(), { orchestrator: ORCH });
  assert.deepEqual(b.usage.jobs_with_usage, 3);
  assert.deepEqual(b.usage.jobs_without_usage, 2);
  assert.deepEqual(Object.keys(b.usage.by_role), ['builder', 'review-code']);
  assert.deepEqual(b.usage.by_role.builder, { jobs: 3, input_tokens: 200, output_tokens: 2000, cache_read_tokens: 5000, cache_creation_tokens: 20, tool_calls: 30 });
  assert.deepEqual(b.usage.by_role['review-code'], { jobs: 1, input_tokens: 10, output_tokens: 100, cache_read_tokens: 0, cache_creation_tokens: 0, tool_calls: 4 });
});

test('a field no job reported is null, not zero', () => {
  const root = fixture({ jobs: { '001-a': { stage: 'merged', round: 1, cost_usd: 1, cost_status: 'available', provider: 'codex', usage_by_agent: usage(leaf(5, 6, 0, null, null)) } } });
  const b = computeBaseline(root, { orchestrator: ORCH });
  assert.equal(b.usage.by_role.builder.tool_calls, null);
  assert.equal(b.usage.by_role.builder.cache_creation_tokens, null);
});

test('malformed usage_by_agent counts as without usage', () => {
  const jobs = { '001-a': { stage: 'merged', round: 1, cost_usd: 1, cost_status: 'available', usage_by_agent: 'oops' },
    '002-b': { stage: 'merged', round: 1, cost_usd: 1, cost_status: 'available', usage_by_agent: { by_role: [] } } };
  const b = computeBaseline(fixture({ jobs }), { orchestrator: ORCH });
  assert.equal(b.usage.jobs_without_usage, 2);
  assert.deepEqual(b.usage.by_role, {});
});

test('with no finished jobs every number is null, not NaN or zero', () => {
  const b = computeBaseline(fixture({ jobs: {} }), { orchestrator: ORCH });
  assert.equal(b.jobs.merged, 0);
  assert.deepEqual(b.cost, { known_jobs: 0, unknown_jobs: 0, merged_known_cost: 0, merged_unknown_cost: 0, total_usd: 0, per_merged_pr_usd: null, median_per_job_usd: null });
  assert.equal(b.rounds_per_job.median, null);
  assert.equal(b.first_pass_yield.rate, null);
});

test('the orchestrator is reported apart, never split across jobs', () => {
  const b = computeBaseline(fixture(), { orchestrator: ORCH });
  assert.deepEqual(b.orchestrator, ORCH);
  assert.equal(b.cost.total_usd, 40);
});

test('the text form says "without usage" and "not reported"', () => {
  const text = baselineText(computeBaseline(fixture({ broken: ['006-f'] }), { orchestrator: ORCH }));
  assert.match(text, /5 finished, 4 merged/);
  assert.match(text, /1 unreadable job\.json/);
  assert.match(text, /cost per merged PR: \$13\.33/);
  assert.match(text, /without usage: 2/);
  assert.match(text, /Codex: not reported/);
  assert.match(text, /builder .*tool calls 30/);
  assert.doesNotMatch(text, /NaN|undefined/);
});

test('job metrics baseline is read-only and --json prints the same data', () => {
  const root = fixture();
  const bin = fileURLToPath(new URL('../factory/bin/job', import.meta.url));
  const before = readFileSync(join(root, 'factory/jobs/001-a/job.json'), 'utf8');
  const env = { ...process.env, ...isolatedHomeEnv(), FACTORY_ROOT: root, FACTORY_TRANSCRIPTS: join(root, 'none') };
  const text = spawnSync(bin, ['metrics', 'baseline'], { encoding: 'utf8', env });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /cost per merged PR/);
  const json = spawnSync(bin, ['metrics', 'baseline', '--json'], { encoding: 'utf8', env });
  assert.equal(json.status, 0, json.stderr);
  assert.equal(JSON.parse(json.stdout).jobs.merged, 4);
  assert.equal(readFileSync(join(root, 'factory/jobs/001-a/job.json'), 'utf8'), before);
  assert.notEqual(spawnSync(bin, ['metrics', 'baseline', '--bogus'], { encoding: 'utf8', env }).status, 0);
});
