// The job helpers of the dashboard: factory/job-files.js (moved here from the Pipeline canvas module).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artifactFiles, derivePipeline, isSafeJobId, laneChip, laneChipHtml, stageDetails } from '../factory/job-files.js';

test('pipeline stages stay ordered and derive progress from the job stage', () => {
  const stages = derivePipeline({ stage: 'review', reviews: { code: 'pending' } });
  assert.deepEqual(stages.map(({ key }) => key), ['intake', 'spec', 'build', 'gate', 'review', 'approve', 'merge']);
  assert.deepEqual(stages.map(({ state }) => state), ['complete', 'complete', 'complete', 'complete', 'active', 'pending', 'pending']);
  assert.deepEqual(derivePipeline({ stage: 'merged' }).map(({ state }) => state), Array(7).fill('complete'));
  assert.equal(derivePipeline({ stage: 'needs-human', parked_from: 'build' })[2].state, 'blocked');
  for (const parked_from of ['merging', 'awaiting-merge']) {
    const parked = derivePipeline({ stage: 'needs-human', parked_from });
    assert.deepEqual(parked.map(({ state }) => state), ['complete', 'complete', 'complete', 'complete', 'complete', 'complete', 'blocked']);
  }
  const intakeRejected = derivePipeline({ stage: 'rejected', intake: { decision: 'REJECT' }, round: 0, history: [] });
  assert.deepEqual(intakeRejected.map(({ state }) => state), ['blocked', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending']);
  assert.equal(stageDetails({ stage: 'rejected', intake: { decision: 'REJECT' } }, 'intake').progress, '0/7 stages');
});

test('stageDetails exposes the available context and explicit missing values', () => {
  const job = { issue: 41, title: 'Task Alpha', stage: 'build', provider: 'codex', models: { builder: 'gpt' }, round: 2, cost_usd: 1.25, cost_status: 'available',
    branch: 'factory/job-a', started: '2026-01-01T00:00:00Z', finished: '2026-01-01T00:05:00Z' };
  const details = stageDetails(job, 'build');
  assert.equal(details.issue, '#41');
  assert.equal(details.provider, 'codex');
  assert.equal(details.round, '2');
  assert.equal(details.cost, '$1.25');
  assert.equal(details.branch, 'factory/job-a');
  assert.equal(details.duration, '5m');
  const missing = stageDetails({}, 'intake');
  for (const key of ['issue', 'provider', 'duration', 'round', 'branch', 'pr', 'note']) assert.equal(missing[key], 'Not available', key);
  assert.equal(missing.cost, 'Cost unavailable');
  assert.equal(stageDetails({ id: 'job-a', stage: 'build' }, 'review').status, 'Pending');
});

test('the artifact allowlist and the GitHub links reject arbitrary paths and URLs', () => {
  assert.deepEqual(artifactFiles({ round: 1, reviews: { code: 'PASS', '<img>': 'PASS' } }), [
    'issue.md', 'intake.md', 'spec.md', 'plan.md', 'build.md', 'round-1/checks.md', 'round-1/review-code.md', 'decision.md', 'merge-checks.md',
  ]);
  assert.deepEqual(artifactFiles({ round: 3, history: [{}, {}], reviews: {}, gate: 'PASS' }).filter((name) => name.endsWith('build.md')), [
    'build.md', 'round-1/build.md', 'round-2/build.md',
  ]);
  assert.equal(artifactFiles({ round: 999, history: [{}, {}, {}] }).some((name) => name.includes('999')), false);
  assert.equal(isSafeJobId('032-gamify-pipeline-canvas-with'), true);
  assert.equal(isSafeJobId('../issue'), false);
});

test('the lane chip: XS and promoted jobs only, as marked, escaped markup', () => {
  assert.equal(laneChip({ lane: 'xs' }), 'XS');
  assert.equal(laneChip({ promoted_from: 'xs' }), 'XS→normal');
  assert.equal(laneChip({ stage: 'build' }), null);
  assert.equal(laneChipHtml({ stage: 'build' }), '');
  assert.equal(laneChipHtml({ lane: 'xs' }), '<span class="lane-chip" data-visual-check>XS</span>');
});

// Per-agent cost: shown only when job.cost_by_agent has data for the stage.
const costJob = {
  id: '009-x', stage: 'review', provider: 'claude', cost_usd: 4, cost_status: 'available',
  cost_by_agent: {
    by_role: { builder: 2.5, intake: 0.25, 'review-code': 0.75, 'review-ui': 0.5 },
    by_round: { 1: 3, 2: 1 },
  },
};

test('the stage shows the cost of its own agent', () => {
  assert.equal(stageDetails(costJob, 'build').agentCost, 'builder $2.50');
  assert.equal(stageDetails(costJob, 'intake').agentCost, 'intake $0.25');
});

test('the job worker cost shows once, on the build card, labeled as covering intake, spec and build', () => {
  const job = { ...costJob, cost_by_agent: { by_role: { worker: 1.5, builder: 2.5 }, by_round: { 1: 4 } } };
  for (const stage of ['intake', 'spec', 'gate']) assert.equal(stageDetails(job, stage).agentCost, null);
  assert.equal(stageDetails(job, 'build').agentCost, 'builder $2.50, worker $1.50 (intake, spec and build)');
});

test('a job that never reached build shows the worker cost on its first stage card', () => {
  const job = { ...costJob, stage: 'spec', cost_by_agent: { by_role: { worker: 0.5 }, by_round: { 1: 0.5 } } };
  assert.equal(stageDetails(job, 'intake').agentCost, 'worker $0.50 (intake, spec and build)');
  assert.equal(stageDetails(job, 'spec').agentCost, null);
  assert.equal(stageDetails(job, 'build').agentCost, null);
});

test('the review stage lists every reviewer lens that has a cost', () => {
  assert.equal(stageDetails(costJob, 'review').agentCost, 'ui $0.50, code $0.75');
});

test('no agent cost when there is no data for the stage', () => {
  assert.equal(stageDetails(costJob, 'spec').agentCost, null);
  assert.equal(stageDetails(costJob, 'gate').agentCost, null);
  assert.equal(stageDetails({ ...costJob, cost_by_agent: undefined }, 'build').agentCost, null);
  assert.equal(stageDetails({ ...costJob, cost_by_agent: { by_role: {}, by_round: {} } }, 'build').agentCost, null);
  assert.equal(stageDetails({ ...costJob, cost_by_agent: 'junk' }, 'build').agentCost, null);
});

test('an unavailable job cost never shows an agent cost', () => {
  const unavailable = { ...costJob, provider: 'codex', cost_usd: null, cost_status: 'unavailable', cost_reason: 'ambiguous_session' };
  assert.equal(stageDetails(unavailable, 'build').agentCost, null);
});

test('malformed amounts are ignored', () => {
  const bad = { ...costJob, cost_by_agent: { by_role: { builder: 'x', intake: -1, 'review-ui': Infinity } } };
  assert.equal(stageDetails(bad, 'build').agentCost, null);
  assert.equal(stageDetails(bad, 'intake').agentCost, null);
  assert.equal(stageDetails(bad, 'review').agentCost, null);
});

test('a worker job at intake and spec shows the worker model; an old job still shows its role model', () => {
  const job = { id: '1-a', stage: 'spec', models: { worker: 'opus' } };
  for (const stage of ['intake', 'spec', 'build']) assert.equal(stageDetails(job, stage).agent, 'opus');
  assert.equal(stageDetails({ id: '2-b', stage: 'build', models: { builder: 'fable' } }, 'build').agent, 'fable');
});

// Worker-first metrics: the worker's cost split by stage and round (cost_by_agent.by_stage), with what was not attributed.
const tok = { input: 1, output: 1, cache_read: 0, cache_write: 0 };
const staged = (extra = {}) => ({
  ...costJob, stage: 'build',
  cost_by_agent: {
    by_role: { worker: 1.5 }, by_round: { 1: 1.5 },
    by_stage: [
      { stage: 'intake', round: 0, tokens: tok, cost: 0.25, model: 'm' }, { stage: 'spec', round: 0, tokens: tok, cost: 0.3, model: 'm' },
      { stage: 'build', round: 1, tokens: tok, cost: 0.6, model: 'm' }, { stage: 'build', round: 1, tokens: tok, cost: 0.1, model: 'm2' },
      { stage: 'build', round: 2, tokens: tok, cost: null, model: 'm' },
    ],
    unattributed: { tokens: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, cost: 0 },
    ...extra,
  },
});

test('the worker line splits its cost by stage and round when the job has by_stage', () => {
  assert.equal(stageDetails(staged(), 'build').agentCost,
    'worker $1.50 (intake $0.25, spec $0.30, build r1 $0.70, build r2 n/a)');
});

test('the worker line names the unattributed part only when there is one, and keeps the old line without by_stage', () => {
  const un = staged({ unattributed: { tokens: tok, cost: 0.05 } });
  assert.match(stageDetails(un, 'build').agentCost, /, unattributed \$0\.05\)$/);
  const unknown = staged({ unattributed: { tokens: tok, cost: null } });
  assert.match(stageDetails(unknown, 'build').agentCost, /, unattributed n\/a\)$/);
  const old = { ...costJob, stage: 'build', cost_by_agent: { by_role: { worker: 1.5 }, by_round: { 1: 1.5 } } };
  assert.equal(stageDetails(old, 'build').agentCost, 'worker $1.50 (intake, spec and build)');
  assert.equal(stageDetails({ ...staged(), cost_by_agent: { by_role: { worker: 1.5 }, by_round: {}, by_stage: 'junk' } }, 'build').agentCost, 'worker $1.50 (intake, spec and build)');
});
