// Related repositories phase 5: a job that waits for an issue of another repository (job.json repo_wait). `job <id> wait`
// checks it; a closed-without-merge or a silent provider sends the job to needs-human, where the only way forward is
// redoing the plan. A fake gh that knows several repositories: no network.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { ID, MAIN, PLAN_API, SPEC, ok, refused, setup } from './helpers/delegation-harness.js';

const DAY = 24 * 60 * 60 * 1000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

/** A job parked at spec-review, delegated to acme/api#1 and waiting for it. */
function waiting(opts = {}) {
  const t = setup({ approve: true, ...opts });
  ok(t.job(ID, 'delegate'));
  assert.equal(t.json().repo_wait[0].issue, 1);
  return t;
}
const provider = (t, patch) => t.fake.setState((s) => { Object.assign(s.repos['acme/api'].issues[0], patch); });
/** The wait started a while ago: a silent provider is judged from then on, not from now. */
const started = (t, ms) => t.patch((job) => { for (const w of job.repo_wait) w.since = ago(ms); });
const addPr = (t, pr) => t.fake.setState((s) => { s.repos['acme/api'].prs.push(pr); });

describe('job wait: satisfied', () => {
  test('an issue closed by a merged PR is ready, the wait moves to the history and the job can build', () => {
    const t = waiting();
    provider(t, { state: 'CLOSED', stateReason: 'COMPLETED', closedBy: [{ number: 9 }], updatedAt: ago(1000) });
    addPr(t, { number: 9, state: 'MERGED', mergedAt: ago(500), updatedAt: ago(500) });
    t.fake.resetLog();
    assert.equal(ok(t.job(ID, 'wait')), 'ready');
    const job = t.json();
    assert.equal('repo_wait' in job, false);
    assert.equal(job.note, '');
    assert.equal(job.repo_waits.length, 1);
    assert.equal(job.repo_waits[0].state, 'satisfied');
    assert.ok(Number.isFinite(Date.parse(job.repo_waits[0].until)));
    const calls = t.fake.calls().filter((c) => c.repo === 'acme/api');
    assert.ok(calls.some((c) => c.args[0] === 'issue' && c.args[1] === 'view' && c.args.includes('state,stateReason,updatedAt,closedByPullRequestsReferences')));
    assert.ok(calls.some((c) => c.args[0] === 'pr' && c.args[1] === 'view' && c.args.includes('9') && c.args.includes('state,mergedAt,updatedAt,baseRefName')), 'the referenced PR is verified as merged');
    assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  });

  test('a referenced PR that is merged satisfies the wait even when the issue stayed open', () => {
    const t = waiting();
    provider(t, { closedBy: [{ number: 9 }], updatedAt: ago(1000) });
    addPr(t, { number: 9, state: 'MERGED', mergedAt: ago(500), updatedAt: ago(500) });
    assert.equal(ok(t.job(ID, 'wait')), 'ready');
  });

  test('a job with no wait is ready', () => {
    const t = setup({ spec: SPEC });
    assert.equal(ok(t.job(ID, 'wait')), 'ready');
  });

  test('the history keeps the newest 20 waits', () => {
    const t = waiting();
    t.patch((job) => { job.repo_waits = Array.from({ length: 20 }, (_, i) => ({ repo: 'acme/old', issue: i + 1, state: 'satisfied', until: ago(DAY) })); });
    provider(t, { state: 'CLOSED', closedBy: [{ number: 9 }] });
    addPr(t, { number: 9, state: 'MERGED', mergedAt: ago(1), updatedAt: ago(1) });
    ok(t.job(ID, 'wait'));
    const history = t.json().repo_waits;
    assert.equal(history.length, 20);
    assert.equal(history[0].issue, 2, 'the oldest entry was dropped');
    assert.deepEqual([history[19].repo, history[19].issue], ['acme/api', 1]);
  });
});

describe('job wait: still waiting', () => {
  test('an open issue with recent activity keeps the job waiting, in its stage, with the note', () => {
    const t = waiting();
    const when = ago(DAY);
    provider(t, { updatedAt: when });
    const out = ok(t.job(ID, 'wait'));
    assert.match(out, /^waiting: waits for acme\/api#1/);
    const job = t.json();
    assert.equal(job.stage, 'spec-review');
    assert.equal(job.note, 'waits for acme/api#1');
    assert.equal(job.repo_wait[0].state, 'waiting');
    assert.equal(Date.parse(job.repo_wait[0].last_activity), Date.parse(when));
    refused(t.job(ID, 'to', 'build'), /^refused: WAITING acme\/api#1/);
  });

  test('recent activity on the issue pull request counts even when the issue itself is old', () => {
    const t = waiting();
    provider(t, { updatedAt: ago(10 * DAY), closedBy: [{ number: 9 }] });
    addPr(t, { number: 9, state: 'OPEN', mergedAt: null, updatedAt: ago(1000) });
    assert.match(ok(t.job(ID, 'wait')), /^waiting/);
    assert.equal(t.json().stage, 'spec-review');
  });

  test('gh unreachable keeps the job waiting, says so and changes no state', () => {
    const t = waiting();
    t.fake.setState((s) => { s.unreachable = true; });
    const before = t.json();
    const out = ok(t.job(ID, 'wait'));
    assert.match(out, /^waiting: waits for acme\/api#1/);
    assert.match(out, /could not check.*error connecting/s);
    const after = t.json();
    assert.equal(after.stage, 'spec-review');
    assert.ok(Number.isFinite(Date.parse(after.repo_wait[0].unreachable_since)), 'the first failure is recorded');
    assert.deepEqual({ ...after.repo_wait[0], unreachable_since: undefined }, { ...before.repo_wait[0], unreachable_since: undefined });
  });
});

describe('job wait: failed, the only way forward is redoing the plan', () => {
  test('an issue closed without a merged PR sends an origin job at spec-review to needs-human', () => {
    const t = waiting();
    provider(t, { state: 'CLOSED', stateReason: 'NOT_PLANNED', closedBy: [] });
    const out = ok(t.job(ID, 'wait'));
    assert.match(out, /^needs-human: acme\/api#1 was closed without a merged pull request/);
    const job = t.json();
    assert.equal(job.stage, 'needs-human');
    assert.equal(job.parked_from, 'spec-review');
    assert.deepEqual(job.needs_human_options, ['redo-plan']);
    assert.match(job.note, /acme\/api#1/);
    assert.match(job.note, /to spec/);
    assert.equal(job.repo_wait[0].state, 'failed');
    assert.match(job.repo_wait[0].reason, /closed without a merged pull request/);
    assert.ok(t.mainIssue().labels.some((l) => l.name === 'factory:needs-human'));
    assert.ok(t.mainIssue().comments.some((cm) => cm.body.includes('acme/api#1')), 'the person is told on the origin issue');
  });

  test('a closed issue whose PR was closed unmerged fails too', () => {
    const t = waiting();
    provider(t, { state: 'CLOSED', closedBy: [{ number: 9 }] });
    addPr(t, { number: 9, state: 'CLOSED', mergedAt: null, updatedAt: ago(1000) });
    assert.match(ok(t.job(ID, 'wait')), /^needs-human/);
  });

  test('three days without activity on the issue and its PRs fail the wait', () => {
    const t = waiting();
    started(t, 6 * DAY);
    provider(t, { updatedAt: ago(4 * DAY), closedBy: [{ number: 9 }] });
    addPr(t, { number: 9, state: 'OPEN', mergedAt: null, updatedAt: ago(5 * DAY) });
    const out = ok(t.job(ID, 'wait'));
    assert.match(out, /^needs-human: acme\/api#1 had no activity for 4 days/);
    assert.equal(t.json().stage, 'needs-human');
  });

  test('the silence threshold can be overridden for tests', () => {
    const t = waiting({ env: { EMINZO_WAIT_STALE_MS: '2000' } });
    started(t, 60_000);
    provider(t, { updatedAt: ago(60_000) });
    assert.match(ok(t.job(ID, 'wait')), /^needs-human/);
  });

  test('a wait is never stale before the limit has passed since it started, even when the issue is older', () => {
    const t = waiting({ env: { EMINZO_WAIT_STALE_MS: '3000' } });
    provider(t, { updatedAt: ago(10 * DAY) });
    assert.match(ok(t.job(ID, 'wait')), /^waiting/);
    started(t, 60_000);
    assert.match(ok(t.job(ID, 'wait')), /^needs-human/);
  });

  test('a silent open issue that failed, was redone and re-recorded gets a full window from the new wait', () => {
    const t = waiting({ env: { EMINZO_WAIT_STALE_MS: '3000' } });
    started(t, 60_000);
    provider(t, { updatedAt: ago(10 * DAY) });
    assert.match(ok(t.job(ID, 'wait')), /^needs-human/);
    ok(t.job(ID, 'to', 'spec'));
    ok(t.job(ID, 'to', 'spec-review'));
    ok(t.job(ID, 'approve-spec'));
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#1');
    assert.equal(t.fake.creates().length, 1, 'only the first delegation created it');
    assert.match(ok(t.job(ID, 'wait')), /^waiting/);
    started(t, 60_000);
    assert.match(ok(t.job(ID, 'wait')), /^needs-human/);
  });

  test('from needs-human the only exits are redoing the plan (to spec) and rejecting', () => {
    const t = waiting();
    provider(t, { state: 'CLOSED', closedBy: [] });
    ok(t.job(ID, 'wait'));
    const before = t.raw();
    for (const to of ['build', 'intake', 'merged']) {
      refused(t.job(ID, 'to', to), /only way forward is redoing the plan.*to spec/s);
      assert.equal(t.raw(), before);
    }
    const rejected = t.job(ID, 'to', 'rejected');
    assert.equal(rejected.status, 1);
    assert.doesNotMatch(rejected.stderr, /redoing the plan/, 'rejected keeps its own rule (the PR was closed)');
    assert.equal(t.raw(), before);
  });

  test('to spec redoes the plan: the wait and the approval go, the delegations stay for the new plan', () => {
    const t = waiting();
    provider(t, { state: 'CLOSED', closedBy: [] });
    ok(t.job(ID, 'wait'));
    assert.equal(ok(t.job(ID, 'to', 'spec')), `${ID} spec`);
    const job = t.json();
    assert.equal(job.stage, 'spec');
    assert.equal('repo_wait' in job, false);
    assert.equal('needs_human_options' in job, false);
    assert.equal('spec_approval' in job, false);
    assert.deepEqual(job.delegations.map((d) => `${d.repo}#${d.issue}`), ['acme/api#1']);
    assert.equal(job.repo_waits.at(-1).state, 'failed');
    assert.equal(t.mainIssue().labels.some((l) => l.name === 'factory:needs-human'), false);
    // the failed delegation stays for history but is never reused: the new plan gets a replacement issue and waits on it
    assert.equal(job.delegations[0].failed, true);
    ok(t.job(ID, 'to', 'spec-review'));
    ok(t.job(ID, 'approve-spec'));
    refused(t.job(ID, 'to', 'build'), new RegExp(`job ${ID} delegate first`));
    t.fake.resetLog();
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#2');
    assert.equal(t.fake.creates().length, 1);
    const again = t.json();
    assert.deepEqual(again.delegations.map((d) => [`${d.repo}#${d.issue}`, d.failed === true]), [['acme/api#1', true], ['acme/api#2', false]]);
    assert.deepEqual(again.repo_wait.map((w) => [`${w.repo}#${w.issue}`, w.state]), [['acme/api#2', 'waiting']]);
    refused(t.job(ID, 'to', 'build'), /^refused: WAITING acme\/api#2/);
  });

  test('a wait that fails by silence marks its delegation failed too', () => {
    const t = waiting({ env: { EMINZO_WAIT_STALE_MS: '2000' } });
    started(t, 60_000);
    provider(t, { updatedAt: ago(60_000) });
    assert.match(ok(t.job(ID, 'wait')), /^needs-human/);
    assert.equal(t.json().delegations[0].failed, true);
  });

  test('a delegated part whose provider failed is parked: the plan is redone in the origin and the only exit is rejected', () => {
    const t = setup({ stage: 'spec', spec: SPEC, job: { origin: { repo: MAIN, issue: 3, verified_at: new Date().toISOString() },
      repo_wait: [{ repo: 'acme/api', issue: 1, condition: 'pr_merged', since: ago(DAY), last_activity: null, state: 'waiting', reason: null }] } });
    t.fake.setState((s) => { s.repos['acme/api'].issues.push({ number: 1, title: 'Provider', body: '', author: { login: 'alice' }, state: 'CLOSED', stateReason: 'NOT_PLANNED', labels: [{ name: 'factory' }], comments: [], updatedAt: ago(1000), closedBy: [] }); });
    assert.match(ok(t.job(ID, 'wait')), /^needs-human/);
    const job = t.json();
    assert.equal(job.parked_from, 'spec');
    assert.deepEqual(job.needs_human_options, ['origin-replans']);
    assert.match(job.note, /acme\/api#1/);
    assert.match(job.note, /plan is redone in acme\/shop#3/);
    assert.doesNotMatch(job.note, /run .* to spec/, 'redoing the plan is not an exit of this job');
    const before = t.raw();
    for (const to of ['spec', 'build', 'intake', 'merged']) {
      refused(t.job(ID, 'to', to), /delegated by acme\/shop#3.*only way forward.*to rejected/s);
      assert.equal(t.raw(), before);
    }
    assert.equal(ok(t.job(ID, 'to', 'rejected')), `${ID} rejected`);
    const done = t.json();
    assert.equal(done.stage, 'rejected');
    assert.match(done.note, /acme\/shop#3/);
    assert.equal(t.mainIssue().labels.some((l) => l.name === 'factory:needs-human'), false);
  });

  test('rejecting that part tells its issue and closes it as not planned, so the origin wait fails at its next check', () => {
    const t = setup({ stage: 'spec', spec: SPEC, job: { origin: { repo: MAIN, issue: 3, verified_at: new Date().toISOString() },
      repo_wait: [{ repo: 'acme/api', issue: 1, condition: 'pr_merged', since: ago(DAY), last_activity: null, state: 'waiting', reason: null }] } });
    t.fake.setState((s) => { s.repos['acme/api'].issues.push({ number: 1, title: 'Provider', body: '', author: { login: 'alice' }, state: 'CLOSED', stateReason: 'NOT_PLANNED', labels: [{ name: 'factory' }], comments: [], updatedAt: ago(1000), closedBy: [] }); });
    ok(t.job(ID, 'wait'));
    t.fake.resetLog();
    ok(t.job(ID, 'to', 'rejected'));
    const note = t.mainIssue().comments.find((c) => c.body.includes(`<!-- factory:note ${ID} -->`) && /acme\/shop#3/.test(c.body));
    assert.ok(note, 'a factory note comment on the part issue');
    assert.match(note.body, /closed/i);
    const close = t.fake.calls().find((c) => c.args[0] === 'issue' && c.args[1] === 'close');
    assert.deepEqual(close.args, ['issue', 'close', '7', '--reason', 'not planned']);
    assert.equal(t.mainIssue().state, 'CLOSED');
    assert.equal(t.mainIssue().stateReason, 'NOT_PLANNED');
    assert.equal(t.json().stage, 'rejected');
  });

  test('if the part issue cannot be closed the rejection is refused and the job stays parked', () => {
    const t = setup({ stage: 'spec', spec: SPEC, job: { origin: { repo: MAIN, issue: 3, verified_at: new Date().toISOString() },
      repo_wait: [{ repo: 'acme/api', issue: 1, condition: 'pr_merged', since: ago(DAY), last_activity: null, state: 'waiting', reason: null }] } });
    t.fake.setState((s) => { s.repos['acme/api'].issues.push({ number: 1, title: 'Provider', body: '', author: { login: 'alice' }, state: 'CLOSED', stateReason: 'NOT_PLANNED', labels: [{ name: 'factory' }], comments: [], updatedAt: ago(1000), closedBy: [] }); });
    ok(t.job(ID, 'wait'));
    t.fake.setState((s) => { s.fail = { 'issue close': 'HTTP 502' }; });
    assert.equal(t.job(ID, 'to', 'rejected').status, 1);
    assert.equal(t.json().stage, 'needs-human');
  });
});

describe('needs-human to intake ends the waits only when the plan is redone', () => {
  const wait = { repo: 'acme/api', issue: 1, condition: 'pr_merged', since: ago(DAY), last_activity: null, state: 'waiting', reason: null };
  const parked = (extra) => setup({ stage: 'needs-human', spec: null, job: { parked_from: 'intake', repo_wait: [wait], ...extra } });

  test('a needs-human for another reason keeps the pending wait when it goes back to intake', () => {
    const t = parked({});
    t.fake.setState((s) => { s.repos[MAIN].labels.push('factory:needs-human'); });
    assert.equal(ok(t.job(ID, 'to', 'intake')), `${ID} intake`);
    const job = t.json();
    assert.equal(job.repo_wait.length, 1);
    assert.equal('repo_waits' in job, false);
  });

  test('after a failed wait (redo-plan) the redo ends the wait and keeps it in the history', () => {
    const t = parked({ needs_human_options: ['redo-plan'], repo_wait: [{ ...wait, state: 'failed', reason: 'closed' }] });
    assert.equal(ok(t.job(ID, 'to', 'intake')), `${ID} intake`);
    const job = t.json();
    assert.equal('repo_wait' in job, false);
    assert.equal(job.repo_waits.at(-1).state, 'failed');
  });
});

describe('waits block only to build', () => {
  test('a waiting job at spec cannot go to build or spec-review the usual way, and the refusal names the issue', () => {
    const t = setup({ stage: 'spec', spec: SPEC, job: { repo_wait: [{ repo: 'acme/api', issue: 4, condition: 'pr_merged', since: ago(DAY), last_activity: null, state: 'waiting', reason: null }] } });
    const before = t.raw();
    refused(t.job(ID, 'to', 'build'), /^refused: WAITING acme\/api#4/);
    assert.equal(t.raw(), before);
  });

  test('a revision of the spec never needs the provider: revise-spec still works while waiting', () => {
    const t = waiting();
    t.write('notes.md', 'Please change the endpoint name.');
    assert.equal(ok(t.job(ID, 'revise-spec', '--notes-file', `${t.dir}/root/factory/jobs/${ID}/notes.md`)), `${ID} spec`);
  });

  test('the plan wait of the origin job is dropped by a spec revision, a delegated job keeps its wait', () => {
    const t = waiting();
    t.write('notes.md', 'Change it.');
    ok(t.job(ID, 'revise-spec', '--notes-file', `${t.dir}/root/factory/jobs/${ID}/notes.md`));
    assert.equal('repo_wait' in t.json(), false, 'the new plan decides what this job waits for');
    assert.equal(PLAN_API.includes('waits for api'), true);
  });
});

describe('lane xs never skips a wait', () => {
  const XS = 'ACCEPT\nRISK: low\nSURFACES: none\nRESCOPED: no\nSIZE: xs\n\n## Scope\nA small change.\n';
  const origin = { repo: 'acme/shop', issue: 3, verified_at: new Date().toISOString() };
  const wait = { repo: 'acme/api', issue: 1, condition: 'pr_merged', since: ago(DAY), last_activity: null, state: 'waiting', reason: null };
  const intaken = (job) => { const t = setup({ stage: 'intake', spec: null, job }); t.write('intake.md', XS); return t; };

  test('baseline: a plain xs job goes from intake to build', () => {
    const t = intaken({});
    assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
    assert.equal(t.json().lane, 'xs');
  });

  test('a verified delegated part is never xs: it needs a spec, and the refusal says why', () => {
    const t = intaken({ origin });
    const before = t.raw();
    refused(t.job(ID, 'to', 'build'), /lane is normal.*delegated|part of another repository/s);
    assert.equal(t.raw(), before);
    assert.equal(ok(t.job(ID, 'to', 'spec')), `${ID} spec`);
    const job = t.json();
    assert.equal(job.lane, 'normal');
    assert.match(job.lane_reason, /part of another repository|delegated/);
  });

  test('a job that waits for another repository is never xs and intake to build says WAITING', () => {
    const t = intaken({ repo_wait: [wait] });
    const before = t.raw();
    refused(t.job(ID, 'to', 'build'), /^refused: WAITING acme\/api#1/);
    assert.equal(t.raw(), before);
    assert.equal(ok(t.job(ID, 'to', 'spec')), `${ID} spec`);
    assert.equal(t.json().lane, 'normal');
  });
});

describe('job wait: what counts as the provider being merged', () => {
  test('a pull request reference that belongs to another repository is skipped before gh pr view', () => {
    const t = waiting();
    provider(t, { closedBy: [{ number: 9, url: 'https://github.com/evil/other/pull/9' }], updatedAt: ago(1000) });
    addPr(t, { number: 9, state: 'MERGED', mergedAt: ago(500), updatedAt: ago(500) });
    t.fake.resetLog();
    assert.match(ok(t.job(ID, 'wait')), /^waiting/);
    assert.equal(t.fake.calls().some((c) => c.args[0] === 'pr' && c.args[1] === 'view'), false, 'a foreign reference is never viewed');
    assert.equal(t.json().repo_wait[0].state, 'waiting');
  });

  test('a reference of this repository in another case still counts', () => {
    const t = waiting();
    provider(t, { closedBy: [{ number: 9, url: 'https://github.com/ACME/API/pull/9' }], updatedAt: ago(1000) });
    addPr(t, { number: 9, state: 'MERGED', mergedAt: ago(500), updatedAt: ago(500) });
    assert.equal(ok(t.job(ID, 'wait')), 'ready');
  });

  test('a PR merged into another branch than the default one does not satisfy the wait', () => {
    const t = waiting();
    provider(t, { closedBy: [{ number: 9 }], updatedAt: ago(1000) });
    addPr(t, { number: 9, state: 'MERGED', mergedAt: ago(500), updatedAt: ago(500), baseRefName: 'feature/x' });
    t.fake.resetLog();
    assert.match(ok(t.job(ID, 'wait')), /^waiting/);
    const calls = t.fake.calls().filter((c) => c.repo === 'acme/api');
    assert.ok(calls.some((c) => c.args[0] === 'pr' && c.args.includes('state,mergedAt,updatedAt,baseRefName')), 'the base branch is read');
    assert.ok(calls.some((c) => c.args[0] === 'repo' && c.args[1] === 'view' && c.args.includes('defaultBranchRef')));
  });

  test('the default branch is read once per check run, and a non-default merge on a closed issue fails the wait', () => {
    const t = waiting();
    provider(t, { state: 'CLOSED', closedBy: [{ number: 9 }, { number: 10 }], updatedAt: ago(1000) });
    addPr(t, { number: 9, state: 'MERGED', mergedAt: ago(500), updatedAt: ago(500), baseRefName: 'feature/x' });
    addPr(t, { number: 10, state: 'MERGED', mergedAt: ago(400), updatedAt: ago(400), baseRefName: 'release' });
    t.fake.resetLog();
    assert.match(ok(t.job(ID, 'wait')), /^needs-human: acme\/api#1 was closed without a merged pull request/);
    assert.equal(t.fake.calls().filter((c) => c.args[0] === 'repo' && c.args[1] === 'view').length, 1);
  });

  test('a repository whose default branch is not main is read, not assumed', () => {
    const t = waiting();
    t.fake.setState((s) => { s.repos['acme/api'].defaultBranch = 'trunk'; });
    provider(t, { closedBy: [{ number: 9 }], updatedAt: ago(1000) });
    addPr(t, { number: 9, state: 'MERGED', mergedAt: ago(500), updatedAt: ago(500), baseRefName: 'trunk' });
    assert.equal(ok(t.job(ID, 'wait')), 'ready');
  });
});

describe('job wait: GitHub unreachable for too long', () => {
  const down = (t) => t.fake.setState((s) => { s.unreachable = true; });

  test('the first failure records unreachable_since and any success clears it', () => {
    const t = waiting();
    down(t);
    assert.match(ok(t.job(ID, 'wait')), /could not check/);
    const since = t.json().repo_wait[0].unreachable_since;
    assert.ok(Number.isFinite(Date.parse(since)));
    assert.match(ok(t.job(ID, 'wait')), /could not check/);
    assert.equal(t.json().repo_wait[0].unreachable_since, since, 'the first failure is kept');
    t.fake.setState((s) => { s.unreachable = false; });
    provider(t, { updatedAt: ago(1000) });
    assert.match(ok(t.job(ID, 'wait')), /^waiting/);
    assert.equal('unreachable_since' in t.json().repo_wait[0], false);
  });

  test('older than the stale threshold, the wait fails: could not reach GitHub for 3 days', () => {
    const t = waiting();
    down(t);
    t.patch((job) => { job.repo_wait[0].unreachable_since = ago(3 * DAY + 60_000); });
    const out = ok(t.job(ID, 'wait'));
    assert.match(out, /^needs-human: acme\/api#1: could not reach GitHub for 3 days/);
    const job = t.json();
    assert.equal(job.stage, 'needs-human');
    assert.equal(job.repo_wait[0].state, 'failed');
    assert.match(job.repo_wait[0].reason, /could not reach GitHub for 3 days/);
  });

  test('younger than the threshold it keeps waiting', () => {
    const t = waiting();
    down(t);
    t.patch((job) => { job.repo_wait[0].unreachable_since = ago(2 * DAY); });
    assert.match(ok(t.job(ID, 'wait')), /^waiting/);
    assert.equal(t.json().stage, 'spec-review');
  });
});
