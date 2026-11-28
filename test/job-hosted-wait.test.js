// Related repositories phase 6 (part B): waiting for a hosted provider. The origin job waits for the HOSTED JOB of a related part
// (`{ repo, job, condition }`, no `issue`), checked locally from that job's job.json: merged -> satisfied, rejected -> failed,
// anything else -> waiting, with no gh call. Only a hosted job parked in awaiting-merge is measured for silence, from the
// updatedAt of its pull request. A hosted consumer waits for its providers the same way (issues of other repositories as usual).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { HID, hostedAt } from './helpers/hosted-job.js';
import { CONTRACT, ID, MAIN, ok, refused } from './helpers/delegation-harness.js';
import { pr } from './helpers/fake-gh-repos.js';
import { waitingFor } from '../factory/lib/state/jobs.js';

const plan = (lines, waits) => ['', '## Repositories', ...lines, '', '## Contract', CONTRACT, '', '## Wait', ...waits, ''].join('\n');
/** docs (hosted) provides; shop (this job) consumes. */
const PLAN_PROVIDER = plan(['1. docs: provides; document the endpoint; built by: hosted job', '2. shop: consumes; list the things; built by: this job'], ['- shop waits for docs: pr_merged']);
/** api (own factory) provides; docs (hosted) consumes api; shop consumes docs. */
const PLAN_CHAIN = plan(['1. api: provides; add the things endpoint; built by: own factory', '2. docs: consumes; document the endpoint; built by: hosted job', '3. shop: consumes; list the things; built by: this job'],
  ['- docs waits for api: pr_merged', '- shop waits for docs: pr_merged']);

const DAY = 24 * 60 * 60 * 1000;
const origin = (h) => h.t.json();
const setHosted = (h, fn) => h.patch(fn);

describe('origin waits for a hosted provider', () => {
  test('delegate records a job-based wait (no issue) on the origin job, and to build is refused until it is satisfied', () => {
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'spec' });
    const [w] = origin(h).repo_wait;
    assert.deepEqual(Object.keys(w).sort(), ['condition', 'job', 'last_activity', 'reason', 'repo', 'since', 'state']);
    assert.equal(w.repo, 'acme/docs');
    assert.equal(w.job, HID);
    assert.equal(w.condition, 'pr_merged');
    assert.equal(w.state, 'waiting');
    assert.match(origin(h).note, /waits for acme\/docs hosted job 007-hosted-docs/);
    refused(h.t.job(ID, 'to', 'build'), /WAITING acme\/docs hosted job 007-hosted-docs/);
  });

  test('what the board shows: waiting for the hosted job of the related repository', () => {
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'spec' });
    const waiting = waitingFor({ ...origin(h), stage: 'spec-review' });
    assert.equal(waiting.kind, 'repo');
    assert.deepEqual(waiting.repos, ['acme/docs hosted job 007-hosted-docs']);
  });

  test('delegate twice keeps the same entry', () => {
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'spec' });
    const before = origin(h).repo_wait;
    ok(h.t.job(ID, 'delegate'));
    assert.deepEqual(origin(h).repo_wait, before);
  });

  test('a lost wait is refused at to build and delegate restores it', () => {
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'spec' });
    h.t.patch((j) => { delete j.repo_wait; });
    refused(h.t.job(ID, 'to', 'build'), /the plan makes this job wait for acme\/docs hosted job 007-hosted-docs and that wait is not recorded/);
    ok(h.t.job(ID, 'delegate'));
    assert.equal(origin(h).repo_wait.length, 1);
  });

  test('wait while the hosted job is active is waiting, checked locally with no gh call and no silence rule', () => {
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'build' });
    h.t.patch((j) => { j.repo_wait[0].since = new Date(Date.now() - 30 * DAY).toISOString(); });
    setHosted(h, (j) => { j.updated = new Date(Date.now() - 30 * DAY).toISOString(); });
    h.t.fake.resetLog();
    assert.match(ok(h.t.job(ID, 'wait')), /^waiting: waits for acme\/docs hosted job 007-hosted-docs/);
    assert.equal(h.t.fake.calls().length, 0, 'no gh call');
    assert.equal(origin(h).repo_wait[0].state, 'waiting');
  });

  test('the hosted job merged: satisfied, the wait goes to the history and to build is allowed', () => {
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'spec' });
    setHosted(h, (j) => { j.stage = 'merged'; j.finished = new Date().toISOString(); });
    assert.equal(ok(h.t.job(ID, 'wait')), 'ready');
    const job = origin(h);
    assert.equal(job.repo_wait, undefined);
    assert.equal(job.repo_waits.at(-1).state, 'satisfied');
    assert.equal(job.repo_waits.at(-1).job, HID);
    assert.equal(ok(h.t.job(ID, 'to', 'build')), `${ID} build`);
  });

  test('the hosted job rejected: the wait fails, the origin parks in needs-human and the delegation is marked failed', () => {
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'spec' });
    setHosted(h, (j) => { j.stage = 'rejected'; j.finished = new Date().toISOString(); });
    assert.match(ok(h.t.job(ID, 'wait')), /^needs-human: .*acme\/docs hosted job 007-hosted-docs was rejected/);
    const job = origin(h);
    assert.equal(job.stage, 'needs-human');
    assert.deepEqual(job.needs_human_options, ['redo-plan']);
    assert.equal(job.delegations.find((d) => d.hosted === HID).failed, true);
  });

  test('a redone plan creates a new hosted job instead of reusing the rejected one', () => {
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'spec' });
    setHosted(h, (j) => { j.stage = 'rejected'; j.finished = new Date().toISOString(); });
    ok(h.t.job(ID, 'wait'));
    ok(h.t.job(ID, 'to', 'spec'));
    ok(h.t.job(ID, 'to', 'spec-review'));
    ok(h.t.job(ID, 'approve-spec'));
    assert.match(ok(h.t.job(ID, 'delegate')), /acme\/docs hosted 007-hosted-docs-2/);
    assert.equal(origin(h).repo_wait[0].job, '007-hosted-docs-2');
  });

  test('a hosted job in awaiting-merge is measured for silence from the updatedAt of its pull request', () => {
    const recent = new Date().toISOString();
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'awaiting-merge', accounts: true, repos: { 'acme/docs': { labels: ['factory'], issues: [], prs: [pr(4, { updatedAt: recent })] } } });
    setHosted(h, (j) => { j.pr = 4; j.updated = new Date(Date.now() - 10 * DAY).toISOString(); });
    h.t.patch((j) => { j.repo_wait[0].since = new Date(Date.now() - 10 * DAY).toISOString(); });
    h.t.fake.resetLog();
    assert.match(ok(h.t.job(ID, 'wait')), /^waiting:/);
    const call = h.t.fake.calls().find((c) => c.args[0] === 'pr' && c.args[1] === 'view');
    assert.equal(call.repo, 'acme/docs');
    assert.equal(call.token, 'tok-docs');
    // the pull request goes quiet for four days
    h.t.fake.setState((s) => { s.repos['acme/docs'].prs[0].updatedAt = new Date(Date.now() - 4 * DAY).toISOString(); });
    setHosted(h, (j) => { j.updated = new Date(Date.now() - 4 * DAY).toISOString(); });
    assert.match(ok(h.t.job(ID, 'wait')), /^needs-human: .*had no activity for 4 days/);
  });

  test('a merged pull request whose job is not marked merged yet is still waiting, never stale', () => {
    const old = new Date(Date.now() - 10 * DAY).toISOString();
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'awaiting-merge', repos: { 'acme/docs': { labels: ['factory'], issues: [], prs: [pr(4, { state: 'MERGED', mergedAt: old, updatedAt: old })] } } });
    setHosted(h, (j) => { j.pr = 4; j.updated = old; });
    h.t.patch((j) => { j.repo_wait[0].since = old; });
    assert.match(ok(h.t.job(ID, 'wait')), /^waiting:/);
  });

  test('a hosted job that disappeared fails the wait', () => {
    const h = hostedAt({ plan: PLAN_PROVIDER, stage: 'spec' });
    h.t.patch((j) => { j.repo_wait[0].job = '007-hosted-gone'; });
    assert.match(ok(h.t.job(ID, 'wait')), /^needs-human: .*007-hosted-gone/);
  });
});

describe('a hosted consumer waits for its providers', () => {
  test('the hosted job waits for the issue its own-factory provider got, and the origin waits for the hosted job', () => {
    const h = hostedAt({ plan: PLAN_CHAIN, stage: 'spec' });
    const hosted = h.hjob();
    assert.equal(hosted.repo_wait.length, 1);
    assert.equal(hosted.repo_wait[0].repo, 'acme/api');
    assert.equal(hosted.repo_wait[0].issue, 1);
    assert.equal(hosted.repo_wait[0].state, 'waiting');
    assert.match(hosted.note, /waits for acme\/api#1/);
    assert.deepEqual(origin(h).repo_wait.map((w) => [w.repo, w.job ?? w.issue]), [['acme/docs', HID]]);
    refused(h.job('to', 'build'), /WAITING acme\/api#1/);
  });

  test('the hosted job waits for the hosted job of another part by job, and the main repository by its origin issue', () => {
    const lines = ['1. shop: provides; expose the things; built by: this job', '2. docs: consumes; document them; built by: hosted job'];
    const h = hostedAt({ plan: plan(lines, ['- docs waits for shop: pr_merged']), stage: 'spec' });
    assert.deepEqual(h.hjob().repo_wait.map((w) => [w.repo, w.issue]), [[MAIN, 7]]);
  });

  test('wait on the hosted consumer fails like any wait when its provider closes without a merge, and parks it for its origin to replan', () => {
    const h = hostedAt({ plan: PLAN_CHAIN, stage: 'spec' });
    h.t.fake.setState((s) => { const i = s.repos['acme/api'].issues[0]; i.state = 'CLOSED'; i.stateReason = 'NOT_PLANNED'; });
    assert.match(ok(h.job('wait')), /^needs-human: .*acme\/api#1 was closed without a merged pull request/);
    assert.deepEqual(h.hjob().needs_human_options, ['origin-replans']);
    h.t.fake.resetLog();
    ok(h.job('to', 'rejected'));
    assert.equal(h.hjob().stage, 'rejected');
    assert.equal(h.t.mainIssue().state, 'OPEN', 'closing a hosted part never closes the origin issue');
  });
});
