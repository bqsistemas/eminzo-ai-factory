// Worker-first metrics: the worker's usage is split by stage and round from the stage_log windows, and what no window
// covers is `unattributed`, never estimated. Reviewers keep their own roles and are never counted in the worker's stages.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { codexJobCost, jobCostBreakdown, stageWindows } from '../factory/lib/cost.js';

const ID = '020-by-stage';
const PRICES = { sonnet: { input: 3, output: 15, cache_write: 3.75, cache_read: 0.3 }, opus: { input: 5, output: 25, cache_write: 6.25, cache_read: 0.5 } };
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const at = (min) => new Date(T0 + min * 60000).toISOString();
const line = (o) => JSON.stringify(o);
const jsonl = (...rows) => `${rows.join('\n')}\n`;
const user = (min, content) => line({ type: 'user', timestamp: at(min), message: { role: 'user', content } });
const say = (id, min, model, output, extra = {}) => line({ type: 'assistant', sessionId: 'sess-1', ...(min === null ? {} : { timestamp: at(min) }),
  message: { id, model, role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 5, cache_creation_input_tokens: 1, ...extra } } });
const folder = `Job folder: factory/jobs/${ID}/`;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);

// intake 0-10, spec 10-20, build r1 20-40, gate r1 40-50, build r2 50-70, review r2 70-80
const LOG = [
  { stage: 'intake', round: 0, at: at(0) }, { stage: 'spec', round: 0, at: at(10) },
  { stage: 'build', round: 1, at: at(20) }, { stage: 'gate', round: 1, at: at(40) },
  { stage: 'build', round: 2, at: at(50) }, { stage: 'review', round: 2, at: at(70) },
];
const WORKER = { agentType: 'eminzo-worker', agentId: 'agent-w1', text: jsonl(
  user(0, `${folder}\nStage: intake`),
  say('a', 1, 'claude-sonnet-4-5', 1000),
  say('a', 1, 'claude-sonnet-4-5', 1000), // the same message repeated per content block: counted once
  say('b', 12, 'claude-sonnet-4-5', 2000),
  say('c', 25, 'claude-opus-4-5', 3000),
  say('d', 45, 'claude-opus-4-5', 400), // gate window: the worker does not own it
  say('e', 55, 'claude-opus-4-5', 4000),
  say('f', 5, 'claude-sonnet-4-5', 7), // out of order is fine: the time decides, not the position
  say('g', null, 'claude-sonnet-4-5', 50), // no timestamp
  say('h', -5, 'claude-sonnet-4-5', 60), // before the first window
) };
const REVIEW = { agentType: 'eminzo-review-code', text: jsonl(user(72, `${folder}\nRound folder: factory/jobs/${ID}/round-2/`), say('r', 75, 'claude-sonnet-4-5', 9000)) };

const stage = (b, s, r) => b.by_stage.filter((e) => e.stage === s && e.round === r);

test('the worker splits by stage and round; the model is the one each message used', () => {
  const b = jobCostBreakdown([WORKER, REVIEW], ID, PRICES, LOG);
  assert.deepEqual(b.by_stage.map((e) => `${e.stage}/${e.round}/${e.model}`), [
    'intake/0/claude-sonnet-4-5', 'spec/0/claude-sonnet-4-5', 'build/1/claude-opus-4-5', 'build/2/claude-opus-4-5']);
  assert.deepEqual(stage(b, 'intake', 0)[0].tokens, { input: 20, output: 1007, cache_read: 10, cache_write: 2 });
  assert.equal(stage(b, 'spec', 0)[0].tokens.output, 2000);
  assert.equal(stage(b, 'build', 1)[0].tokens.output, 3000);
  close(stage(b, 'build', 2)[0].cost, (10 * 5 + 4000 * 25 + 5 * 0.5 + 6.25) / 1e6);
});

test('a message outside every worker window is unattributed: no timestamp, before the log, or in a stage the worker does not own', () => {
  const b = jobCostBreakdown([WORKER, REVIEW], ID, PRICES, LOG);
  assert.deepEqual(b.unattributed.tokens, { input: 30, output: 510, cache_read: 15, cache_write: 3 });
  const cost = (out, model) => (10 * model.input + out * model.output + 5 * model.cache_read + model.cache_write) / 1e6;
  close(b.unattributed.cost, cost(400, PRICES.opus) + cost(50, PRICES.sonnet) + cost(60, PRICES.sonnet));
});

test('the stages plus the unattributed part are exactly the worker role, and the reviewer is not in them', () => {
  const b = jobCostBreakdown([WORKER, REVIEW], ID, PRICES, LOG);
  const staged = b.by_stage.reduce((s, e) => s + e.cost, 0) + b.unattributed.cost;
  close(staged, b.by_role.worker);
  assert.ok(b.by_role['eminzo-review-code'] > 0);
  assert.ok(!b.by_stage.some((e) => e.tokens.output === 9000));
});

test('without a stage_log everything is unattributed (no worker, no split); a log that cannot be trusted makes it all unattributed', () => {
  const plain = jobCostBreakdown([WORKER], ID, PRICES);
  assert.deepEqual(plain.by_stage, [], 'an old job with no log has no fake window');
  close(plain.unattributed.cost, plain.by_role.worker);
  assert.equal(jobCostBreakdown([REVIEW], ID, PRICES).by_stage, undefined, 'no worker, no split');
  for (const bad of [[{ stage: 'intake', round: 0, at: 'garbage' }], [{ stage: 'spec', round: 0, at: at(10) }, { stage: 'build', round: 1, at: at(5) }]]) {
    const b = jobCostBreakdown([WORKER], ID, PRICES, bad);
    assert.deepEqual(b.by_stage, []);
    close(b.unattributed.cost, b.by_role.worker);
  }
});

test('an unpriced model is never costed as zero: its tokens count, its cost is null', () => {
  const t = { agentType: 'eminzo-worker', text: jsonl(user(0, folder), say('a', 1, 'mystery-model', 100)) };
  const b = jobCostBreakdown([t], ID, PRICES, LOG);
  assert.equal(b.by_stage[0].cost, null);
  assert.equal(b.by_stage[0].tokens.output, 100);
  assert.equal(b.unattributed.cost, 0);
});

// ---- Codex: a fresh worker per stage; its prompt names the stage ----
const ROOT = '/repo';
const job = { id: ID, provider: 'codex', worktree: '/repo/.worktrees/' + ID };
const cp = { model: { input: 10, cache_read: 2, cache_write: 5, output: 20 } };
const ev = (type, payload) => ({ type, payload });
const usage = (input, cached, write, output) => ({ input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write, output_tokens: output });
const rollout = (sid, prompt, u) => [
  ev('session_meta', { id: sid, cwd: job.worktree }),
  ev('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: prompt }] }),
  ev('turn_context', { model: 'model' }),
  ev('event_msg', { type: 'token_count', info: { total_token_usage: u } }),
].map((e) => JSON.stringify(e)).join('\n');
const head = `Job folder: ${ROOT}/factory/jobs/${ID}/`;

test('Codex: each stage worker attributes wholly to the stage and round its prompt names; a worker without a stage is unattributed', () => {
  const files = [
    rollout('s1', `${head}\nBranch: factory/${ID}\nStage: intake`, usage(1000, 400, 100, 200)),
    rollout('s2', `${head}\nRound folder: ${ROOT}/factory/jobs/${ID}/round-2/\nBranch: factory/${ID}\nStage: build`, usage(500, 0, 0, 100)),
    rollout('s3', `${head}\nBranch: factory/${ID}\nRead factory/project.md, factory/roles/worker.md`, usage(100, 0, 0, 10)),
  ];
  const r = codexJobCost(files, job, cp, ROOT);
  assert.equal(r.cost_status, 'available');
  const intake = r.cost_by_agent.by_stage.find((e) => e.stage === 'intake');
  assert.deepEqual(intake.tokens, { input: 500, output: 200, cache_read: 400, cache_write: 100 });
  assert.equal(intake.model, 'model');
  close(intake.cost, (500 * 10 + 400 * 2 + 100 * 5 + 200 * 20) / 1e6);
  assert.equal(r.cost_by_agent.by_stage.find((e) => e.stage === 'build').round, 2);
  assert.deepEqual(r.cost_by_agent.unattributed.tokens, { input: 100, output: 10, cache_read: 0, cache_write: 0 });
  close(r.cost_usd, intake.cost + (500 * 10 + 100 * 20) / 1e6 + (100 * 10 + 10 * 20) / 1e6);
});

test('Codex: a job with no stage-tagged worker keeps its old cost_by_agent shape', () => {
  const r = codexJobCost([rollout('s1', `${head}\nBranch: factory/${ID}`, usage(100, 0, 0, 10))], job, cp, ROOT);
  assert.deepEqual(Object.keys(r.cost_by_agent), ['by_role', 'by_round']);
});

test('each entry names its runtime, worker, sessions and, when the sessions are known, its attempt', () => {
  const b = jobCostBreakdown([WORKER], ID, PRICES, LOG, [{ n: 1, at: at(0) }, { n: 2, at: at(22) }]);
  const e = (s, r) => b.by_stage.find((x) => x.stage === s && x.round === r);
  assert.deepEqual([e('intake', 0).runtime, e('intake', 0).worker, e('intake', 0).sessions], ['claude', 'agent-w1', ['sess-1']]);
  assert.equal(e('intake', 0).attempt, 1);
  assert.equal(e('build', 1).attempt, 2);
  assert.equal(jobCostBreakdown([WORKER], ID, PRICES, LOG).by_stage[0].attempt, undefined, 'no attempt without session records');
});

test('a window whose start or end is unknown attributes nothing; the other windows still do', () => {
  const seeded = [{ stage: 'intake', round: 0, at: null }, ...LOG.slice(1)];
  const w = stageWindows(seeded);
  assert.deepEqual(w.map((x) => x.stage), ['spec', 'build', 'gate', 'build', 'review']);
  const bad = jobCostBreakdown([WORKER], ID, PRICES, LOG.map((e) => (e.stage === 'build' && e.round === 1 ? { ...e, at: 'junk' } : e)));
  assert.deepEqual(bad.by_stage.map((x) => `${x.stage}/${x.round}`), ['intake/0', 'build/2'], 'spec and build r1 touch the bad entry: unknown start or end');
  assert.equal(stageWindows(LOG.map((e, i) => (i === 3 ? { ...e, at: 'junk' } : e))).some((x) => x.stage === 'build' && x.round === 1), false);
  assert.equal(bad.unattributed.tokens.output, 510 + 2000 + 3000);
});

test('Codex: stage-tagged usage lands in by_role.worker and in by_stage, with the round Claude uses (0 before build)', () => {
  const files = [
    rollout('s1', `${head}\nBranch: factory/${ID}\nStage: spec\nRead factory/project.md, factory/roles/spec-writer.md`, usage(1000, 400, 100, 200)),
    rollout('s2', `${head}\nBranch: factory/${ID}\nRead factory/project.md, factory/roles/worker.md`, usage(100, 0, 0, 10)),
  ];
  const r = codexJobCost(files, job, cp, ROOT);
  assert.ok(r.cost_by_agent.by_role.worker > 0);
  assert.equal(r.cost_by_agent.by_role['spec-writer'], undefined);
  const spec = r.cost_by_agent.by_stage[0];
  assert.deepEqual([spec.stage, spec.round, spec.runtime, spec.worker, spec.sessions], ['spec', 0, 'codex', 's1', ['s1']]);
  const staged = r.cost_by_agent.by_stage.reduce((n, e) => n + e.cost, 0) + r.cost_by_agent.unattributed.cost;
  close(staged, r.cost_by_agent.by_role.worker);
  const sumTokens = (k) => r.cost_by_agent.by_stage.reduce((n, e) => n + e.tokens[k], 0) + r.cost_by_agent.unattributed.tokens[k];
  assert.equal(sumTokens('output'), 210);
  assert.equal(sumTokens('input'), 500 + 100);
});
