// Worker model policy and sessions: `job.models.worker` at `new`, `job <id> worker` (model and keep or new session) and
// `job <id> worker started <reason>` (the session record). The model only escalates.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { INTAKE, ok, setup } from './helpers/job-harness.js';
import { sessionPlan } from '../factory/lib/worker-session.js';
import { workerModel } from '../factory/lib/route.js';

async function newJob() {
  const t = setup();
  t.issue(7, { title: 'Cart' });
  const id = ok(t, await t.job('new', '7'));
  return { t, id };
}
const worker = async (t, id) => {
  const res = await t.job(id, 'worker');
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim().split('\n');
};
const started = async (t, id, reason) => t.job(id, 'worker', 'started', reason);

describe('worker model', () => {
  test('a new job gets the builder model for medium risk', async () => {
    const { t, id } = await newJob();
    assert.equal(t.json(id).models.worker, 'sonnet');
    assert.deepEqual(await worker(t, id), ['model: sonnet', 'session: new (first)']);
  });

  test('the provider may name a worker model of its own', () => {
    const config = { providers: { p: { models: { worker: 'w1', intake: 'a', 'spec-writer': 'b', approver: 'c' }, routing: { builder: { low: 'x', medium: 'y', high: 'z' } } } } };
    assert.equal(workerModel(config, 'p'), 'w1');
    delete config.providers.p.models.worker;
    assert.equal(workerModel(config, 'p'), 'y');
    assert.throws(() => workerModel(config, 'p', 'nope'), /unknown risk/);
  });

  test('a low-risk intake keeps the session and its model', async () => {
    const { t, id } = await newJob();
    ok(t, await started(t, id, 'first'));
    t.write(id, 'intake.md', INTAKE('ACCEPT', 'low'));
    ok(t, await t.job(id, 'to', 'spec'));
    assert.deepEqual(await worker(t, id), ['model: sonnet', 'session: keep']);
  });

  test('a high-risk intake escalates to the high builder model with a new session, once', async () => {
    const { t, id } = await newJob();
    ok(t, await started(t, id, 'first'));
    t.write(id, 'intake.md', INTAKE('ACCEPT', 'high'));
    ok(t, await t.job(id, 'to', 'spec'));
    assert.deepEqual(await worker(t, id), ['model: opus', 'session: new (model-escalation)']);
    ok(t, await started(t, id, 'model-escalation'));
    assert.deepEqual(await worker(t, id), ['model: opus', 'session: keep']);
  });

  test('an xs lane keeps the current model', async () => {
    const { t, id } = await newJob();
    ok(t, await started(t, id, 'first'));
    t.write(id, 'intake.md', 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\nSIZE: xs\n\n## Scope\nThe toggle.\n\n## Reason\nTiny.\n');
    ok(t, await t.job(id, 'to', 'build'));
    assert.equal(t.json(id).lane, 'xs');
    assert.deepEqual(await worker(t, id), ['model: sonnet', 'session: keep']);
  });

  test('sessions are recorded with stage, round, model and reason, and never rewritten', async () => {
    const { t, id } = await newJob();
    ok(t, await started(t, id, 'first'));
    const [one] = t.json(id).worker_sessions;
    assert.deepEqual({ ...one, at: undefined }, { stage: 'intake', round: 0, model: 'sonnet', provider: 'claude', reason: 'first', at: undefined });
    assert.match(one.at, /^\d{4}-\d\d-\d\dT/);
    t.write(id, 'intake.md', INTAKE('ACCEPT', 'high'));
    ok(t, await t.job(id, 'to', 'spec'));
    ok(t, await started(t, id, 'model-escalation'));
    const sessions = t.json(id).worker_sessions;
    assert.equal(sessions.length, 2);
    assert.deepEqual(sessions[0], one);
    assert.deepEqual({ stage: sessions[1].stage, model: sessions[1].model, reason: sessions[1].reason }, { stage: 'spec', model: 'opus', reason: 'model-escalation' });
  });

  test('every documented reason is accepted when the plan allows it, and anything else is a usage error', async () => {
    const { t, id } = await newJob();
    for (const reason of ['first', 'lost-session', 'isolation', 'recovery']) ok(t, await started(t, id, reason));
    assert.equal(t.json(id).worker_sessions.length, 4);
    const bad = await started(t, id, 'because');
    assert.equal(bad.status, 2);
    assert.match(bad.stderr, /usage/);
    assert.equal(t.json(id).worker_sessions.length, 4);
  });

  test('a reason the plan contradicts is refused and records nothing', async () => {
    const { t, id } = await newJob();
    for (const reason of ['model-escalation', 'runtime']) {
      const res = await started(t, id, reason);
      assert.equal(res.status, 1, reason);
      assert.match(res.stderr, new RegExp(`^refused: .*${reason}`, 'm'));
    }
    assert.equal(t.json(id).worker_sessions, undefined);
    ok(t, await started(t, id, 'first'));
    const again = await started(t, id, 'first');
    assert.equal(again.status, 1);
    assert.match(again.stderr, /a worker session exists/);
    assert.equal(t.json(id).worker_sessions.length, 1);
  });

  test('a job with no worker model is refused', async () => {
    const { t, id } = await newJob();
    const job = t.json(id);
    delete job.models.worker;
    t.write(id, 'job.json', JSON.stringify(job));
    const res = await started(t, id, 'first');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /no worker model/);
    assert.equal(t.json(id).worker_sessions, undefined);
  });

  test('a provider switch needs a new session on the new provider model, recorded with its provider', async () => {
    const { t, id } = await newJob();
    ok(t, await started(t, id, 'first'));
    assert.equal(t.json(id).worker_sessions[0].provider, 'claude');
    ok(t, await t.job(id, 'provider', 'codex'));
    const [model, session] = await worker(t, id);
    assert.equal(model, `model: ${t.json(id).models.worker}`);
    assert.notEqual(model, 'model: sonnet');
    assert.equal(session, 'session: new (runtime)');
    const recorded = await started(t, id, 'runtime');
    assert.equal(recorded.status, 0, recorded.stderr);
    const last = t.json(id).worker_sessions.at(-1);
    assert.equal(last.provider, 'codex');
    assert.equal(last.model, t.json(id).models.worker);
    assert.deepEqual(await worker(t, id), [model, 'session: keep']);
  });

  test('sessionPlan never downgrades a live session', () => {
    const provider = { models: {}, routing: { builder: { low: 'x', medium: 'y', high: 'z' } } };
    const config = { providers: { p: provider, q: provider } };
    const job = { agents: { builder: 'x' }, worker_sessions: [{ model: 'z', provider: 'p' }] };
    assert.deepEqual(sessionPlan(job, config, 'p'), { model: 'z', session: 'keep' });
    assert.deepEqual(sessionPlan({ ...job, agents: { builder: 'z' }, worker_sessions: [{ model: 'y', provider: 'p' }] }, config, 'p'), { model: 'z', session: 'new', reason: 'model-escalation' });
    assert.deepEqual(sessionPlan({ ...job, provider: 'q', agents: { builder: 'x' } }, config, 'q'), { model: 'x', session: 'new', reason: 'runtime' });
  });
});
