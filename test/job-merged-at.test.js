// job.merged_at: the time of the merge, written when a job ends `merged`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { setup, ok, jobAt } from './helpers/job-pr-merged-harness.js';
import { setup as setupMerge, ok as okMerge, approved } from './helpers/job-merge-harness.js';
import { ID, MAIN, ok as okRepos } from './helpers/repos-job.js';
import { atApprove } from './helpers/repos-merge.js';

test('AC-5: a person merged the PR: merged_at is the time GitHub says, not the time of the run', async () => {
  const t = setup();
  const id = await jobAt(t, 'build');
  t.setPr(31, { state: 'MERGED', mergedAt: '2026-12-01T10:20:30.456Z' });
  ok(t, await t.job(id, 'to', 'merged'));
  const job = t.json(id);
  assert.equal(job.merged_at, '2026-12-01T10:20:30.456Z');
  assert.notEqual(job.merged_at, job.finished);
});

test('AC-5: GitHub gives a time without milliseconds or with an offset: merged_at is the ISO form of it', async () => {
  const t = setup();
  const id = await jobAt(t, 'gate');
  t.setPr(31, { state: 'MERGED', mergedAt: '2026-12-01T12:00:00+02:00' });
  ok(t, await t.job(id, 'to', 'merged'));
  assert.equal(t.json(id).merged_at, '2026-12-01T10:00:00.000Z');
});

for (const [label, fields] of [['no mergedAt', {}], ['a null mergedAt', { mergedAt: null }], ['an invalid mergedAt', { mergedAt: 'yesterday' }]]) {
  test(`AC-5: ${label} from GitHub: the job ends merged without merged_at`, async () => {
    const t = setup();
    const id = await jobAt(t, 'review');
    t.setPr(31, { state: 'MERGED', ...fields });
    ok(t, await t.job(id, 'to', 'merged'));
    const job = t.json(id);
    assert.equal(job.stage, 'merged');
    assert.ok(!('merged_at' in job), 'the time of the run is never used');
  });
}

test('AC-5: the factory merges the PR: merged_at equals finished', async () => {
  const t = setupMerge();
  const id = await approved(t);
  assert.equal(okMerge(t, await t.job(id, 'to', 'merging')), `${id} merged`);
  const job = t.json(id);
  assert.ok(Date.parse(job.finished));
  assert.equal(job.merged_at, job.finished);
});

test('AC-5: several repositories, the factory merges the main PR last: merged_at is the latest of the entries', () => {
  const t = atApprove();
  okRepos(t.job(ID, 'to', 'merging'));
  t.setPr('acme/api', 1, (p) => { p.state = 'MERGED'; p.mergedAt = '2026-12-01T09:00:00.000Z'; });
  t.setPr('acme/docs', 1, (p) => { p.state = 'MERGED'; p.mergedAt = '2026-12-02T09:00:00.000Z'; });
  okRepos(t.job(ID, 'to', 'merging'));
  const job = t.json();
  assert.equal(job.stage, 'merged');
  const times = job.repos.map((r) => Date.parse(r.merged_at));
  assert.equal(job.merged_at, new Date(Math.max(...times)).toISOString());
  assert.equal(job.repos.find((r) => r.main).merged_at, job.merged_at, 'the main PR merged last');
  assert.equal(job.repos.find((r) => r.name === 'docs').merged_at, '2026-12-02T09:00:00.000Z');
});

test('AC-5: several repositories merged by people: merged_at is the latest merged_at among them, whatever the order', () => {
  const t = atApprove({ autoMerge: false });
  okRepos(t.job(ID, 'to', 'merging'));
  const at = { api: '2026-12-01T09:00:00.000Z', docs: '2026-12-05T09:00:00.000Z', [MAIN]: '2026-12-03T09:00:00.000Z' };
  for (const name of ['api', 'docs', MAIN]) t.setPr(t.slug(name), t.prNumber(name), (p) => { p.state = 'MERGED'; p.mergedAt = at[name]; });
  okRepos(t.job(ID, 'to', 'merged'));
  const job = t.json();
  assert.equal(job.stage, 'merged');
  assert.equal(job.merged_at, '2026-12-05T09:00:00.000Z');
});
