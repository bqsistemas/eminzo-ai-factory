// AC-3: the worker prompt names the job folders as absolute paths of the main checkout (a relative one resolves against
// the worktree an agent works in), and the cost attribution reads that form like the relative one of old transcripts.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { codexJobCost, jobCostBreakdown } from '../factory/lib/cost.js';
import { ok, setup, toGate } from './helpers/job-harness.js';
import * as lane from './helpers/lane-xs-harness.js';

const fields = (out) => Object.fromEntries(out.split('\n').filter((l) => /^[A-Z][A-Za-z ]+: /.test(l)).map((l) => [l.split(': ')[0], l.slice(l.indexOf(': ') + 2)]));

describe('absolute folders in the worker prompt', { concurrency: true }, () => {
  test('AC-3: Job folder, Round folder and Guidance are absolute paths inside factory/jobs/<id>/ of the main checkout', async () => {
    const t = setup();
    t.issue(7, { title: 'Cart' });
    const id = ok(t, await t.job('new', '7'));
    await toGate(t, id);
    const f = fields(ok(t, await t.job(id, 'prompt')));
    const dir = join(t.root, 'factory/jobs', id);
    assert.equal(f['Job folder'], `${dir}/`);
    assert.equal(f['Round folder'], `${dir}/round-1/`);
    assert.ok(isAbsolute(f.Guidance) && f.Guidance === `${dir}/guidance.md`, f.Guidance);
    assert.notEqual(f['Job folder'].startsWith(t.json(id).worktree), true, 'never the worktree');
  });

  test('AC-3: Spec (lane xs) is an absolute path of the main checkout', async () => {
    const t = lane.setup();
    const id = await lane.xsToBuild(t);
    const f = fields(ok(t, await t.job(id, 'prompt')));
    assert.equal(f.Spec, `${join(t.root, 'factory/jobs', id)}/intake.md (## Scope)`);
  });

  test('AC-3: Spec review notes is an absolute path of the main checkout', async () => {
    const t = setup();
    t.issue(7, { title: 'Cart' });
    const id = ok(t, await t.job('new', '7'));
    const file = join(t.root, 'factory/jobs', id, 'job.json');
    const job = JSON.parse(readFileSync(file, 'utf8'));
    Object.assign(job, { stage: 'spec', spec_notes: 'spec-review-notes.md' });
    writeFileSync(file, JSON.stringify(job));
    const f = fields(ok(t, await t.job(id, 'prompt')));
    assert.equal(f['Spec review notes'], `${join(t.root, 'factory/jobs', id)}/spec-review-notes.md`);
  });
});

describe('cost attribution of the absolute form', () => {
  const ID = '010-cart';
  const abs = `/Users/dev/My Shop/factory/jobs/${ID}/`;
  const PRICES = { opus: { input: 5, output: 25, cache_write: 6.25, cache_read: 0.5 } };
  const line = (o) => JSON.stringify(o);
  const user = (text) => line({ type: 'user', message: { role: 'user', content: text } });
  const said = (id) => line({ type: 'assistant', message: { id, model: 'claude-opus-4-5', role: 'assistant', content: [], usage: { input_tokens: 1_000_000, output_tokens: 0 } } });

  test('AC-3: a Claude transcript with absolute folders is attributed to the job and its round', () => {
    const rel = `${user(`Job folder: factory/jobs/${ID}/\nRound folder: factory/jobs/${ID}/round-2/`)}\n${said('m1')}\n`;
    const absolute = `${user(`Job folder: ${abs}\nRound folder: ${abs}round-2/`)}\n${said('m2')}\n`;
    const a = jobCostBreakdown([rel], ID, PRICES);
    const b = jobCostBreakdown([absolute], ID, PRICES);
    assert.equal(b.cost_usd, 5);
    assert.deepEqual(b.by_round, a.by_round);
    assert.deepEqual(b.by_round, { 2: 5 });
  });

  test('AC-3: a Codex rollout whose prompt starts with the absolute form is attributed like the relative one', () => {
    const worktree = '/repo/.worktrees/' + ID;
    const ev = (type, payload) => JSON.stringify({ type, payload });
    const rollout = (head) => [
      ev('session_meta', { id: 's', cwd: worktree }),
      ev('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${head}\nBranch: factory/${ID}\n\nRead factory/project.md, factory/roles/builder.md and write the file.` }] }),
      ev('turn_context', { cwd: worktree, model: 'model' }),
      ev('event_msg', { type: 'token_count', info: { total_token_usage: { input_tokens: 1000, output_tokens: 100 } } }),
    ].join('\n');
    const job = { id: ID, provider: 'codex', worktree };
    const prices = { model: { input: 10, cache_read: 2, cache_write: 5, output: 20 } };
    const relative = codexJobCost([rollout(`Job folder: factory/jobs/${ID}/\nRound folder: factory/jobs/${ID}/round-2/`)], job, prices, '/repo');
    const absolute = codexJobCost([rollout(`Job folder: ${abs}\nRound folder: ${abs}round-2/`)], job, prices, '/repo');
    assert.equal(absolute.cost_status, 'available');
    assert.deepEqual(absolute.cost_by_agent, relative.cost_by_agent);
    assert.deepEqual(Object.keys(absolute.cost_by_agent.by_round), ['2']);
    assert.deepEqual(Object.keys(absolute.cost_by_agent.by_role), ['builder']);
  });
});
