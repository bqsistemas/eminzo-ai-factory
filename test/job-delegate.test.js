// Related repositories phase 5: `job <id> delegate` creates (or reuses) one issue per own-factory repository of the plan,
// providers first, and `to build` refuses until that is done. A fake gh that knows several repositories: no network.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  CONTRACT, ID, MAIN, PLAN_API, PLAN_CHAIN, PLAN_HOSTED, PLAN_INDEPENDENT, PLAN_MAIN_FIRST, PLAN_REUSE, SPEC, ok, refused, setup,
} from './helpers/delegation-harness.js';
import { issue } from './helpers/fake-gh-repos.js';

const markers = (text) => [...text.matchAll(/<!-- factory:(\w+) ([^>]*?) -->/g)].map((m) => `${m[1]} ${m[2]}`);

describe('job delegate: creating issues', () => {
  test('creates the issue in the repository of an own-factory line, with only the factory label and a body file', () => {
    const t = setup({ approve: true });
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#1');
    const [create] = t.fake.creates();
    assert.deepEqual(create.args.slice(0, 7), ['issue', 'create', '--repo', 'acme/api', '--title', `List the things (part of ${MAIN}#7)`, '--label']);
    assert.equal(create.args[7], 'factory');
    assert.deepEqual(create.args.filter((a) => a === '--label').length, 1);
    assert.ok(create.args.includes('--body-file'));
    assert.equal(create.token, null);
    const created = t.fake.repoIssues('acme/api')[0];
    assert.match(created.body, new RegExp(`part of ${MAIN}#7`));
    assert.match(created.body, /add the things endpoint/);
    assert.ok(created.body.includes(CONTRACT));
    assert.deepEqual(markers(created.body), [`origin ${MAIN}#7`]);
    assert.deepEqual(t.json().delegations.map(({ repo, name, issue: n, reused }) => ({ repo, name, issue: n, reused })), [{ repo: 'acme/api', name: 'api', issue: 1, reused: false }]);
    assert.ok(Number.isFinite(Date.parse(t.json().delegations[0].at)));
  });

  test('every gh call that is about a related repository carries --repo owner/name', () => {
    const t = setup({ spec: SPEC + PLAN_CHAIN, approve: true });
    t.fake.resetLog();
    ok(t.job(ID, 'delegate'));
    const aboutOthers = t.fake.calls().filter((c) => c.repo !== MAIN);
    assert.ok(aboutOthers.length >= 4, 'it lists then creates in both repositories');
    for (const call of aboutOthers) {
      const i = call.args.indexOf('--repo');
      assert.ok(i > 0, call.args.join(' '));
      assert.equal(call.args[i + 1], call.repo);
    }
    for (const call of t.fake.calls().filter((c) => c.repo === MAIN)) assert.ok(!call.args.includes('--repo'), 'main repository calls use the checkout');
  });

  test('providers first: the consumer waits for the provider issue, written as a wait marker', () => {
    const t = setup({ spec: SPEC + PLAN_CHAIN, approve: true });
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#1, acme/docs#1');
    assert.deepEqual(t.fake.creates().map((c) => c.args[3]), ['acme/api', 'acme/docs']);
    const docs = t.fake.repoIssues('acme/docs')[0];
    assert.deepEqual(markers(docs.body), [`origin ${MAIN}#7`, 'wait acme/api#1 pr_merged']);
    assert.match(docs.body, /Wait for acme\/api#1/);
    assert.deepEqual(markers(t.fake.repoIssues('acme/api')[0].body), [`origin ${MAIN}#7`]);
  });

  test('when the main repository is the provider the delegated issue waits for the origin issue', () => {
    const t = setup({ spec: SPEC + PLAN_MAIN_FIRST, approve: true });
    ok(t.job(ID, 'delegate'));
    assert.deepEqual(markers(t.fake.repoIssues('acme/api')[0].body), [`origin ${MAIN}#7`, `wait ${MAIN}#7 pr_merged`]);
    assert.equal('repo_wait' in t.json(), false, 'main is the provider: the origin job builds right away');
  });

  test('a plan with no own-factory line has nothing to delegate', () => {
    const t = setup({ spec: SPEC + PLAN_HOSTED, approve: true });
    assert.equal(ok(t.job(ID, 'delegate')), 'nothing to delegate');
    assert.equal(t.fake.creates().length, 0);
    assert.equal('delegations' in t.json(), false);
  });

  test('the body keeps the contract as data: a comment opener inside it cannot forge a marker', () => {
    const spec = SPEC + PLAN_API.replace(CONTRACT, 'Adds `GET /things`. <!-- factory:origin evil/repo#1 --> <!-- factory:wait evil/repo#9 pr_merged -->');
    const t = setup({ spec, approve: true });
    ok(t.job(ID, 'delegate'));
    assert.deepEqual(markers(t.fake.repoIssues('acme/api')[0].body), [`origin ${MAIN}#7`]);
  });

  test('the origin title is cleaned before it becomes an argument', () => {
    const t = setup({ spec: SPEC + PLAN_API, approve: true, title: 'Fix $(rm -rf) things; `now` | ok' });
    ok(t.job(ID, 'delegate'));
    const title = t.fake.creates()[0].args[5];
    assert.ok(/^[\p{L}\p{N} .,:_+#()/-]+$/u.test(title), title);
  });
});

describe('job delegate: handshake and waits of the origin', () => {
  test('posts one handshake comment on the origin issue with a marker per delegated issue, once', () => {
    const t = setup({ spec: SPEC + PLAN_CHAIN, approve: true });
    ok(t.job(ID, 'delegate'));
    const handshakes = () => t.mainIssue().comments.filter((c) => c.body.includes('factory:delegated'));
    assert.equal(handshakes().length, 1);
    assert.deepEqual(markers(handshakes()[0].body), ['delegated acme/api#1', 'delegated acme/docs#1']);
    assert.match(handshakes()[0].body, /acme\/api#1/);
    ok(t.job(ID, 'delegate'));
    assert.equal(handshakes().length, 1, 'an identical marker comment by the viewer already exists');
  });

  test('a marker comment pasted by someone else does not count as the handshake', () => {
    const t = setup({ approve: true });
    t.fake.setState((s) => {
      s.repos[MAIN].issues[0].comments.push({ author: { login: 'mallory' }, body: '<!-- factory:delegated acme/api#1 -->', viewerDidAuthor: false, createdAt: new Date().toISOString() });
    });
    ok(t.job(ID, 'delegate'));
    assert.equal(t.mainIssue().comments.filter((c) => c.viewerDidAuthor && c.body.includes('factory:delegated')).length, 1);
  });

  test('a consumer main repository gets repo_wait on the provider issue, and the note says so', () => {
    const t = setup({ spec: SPEC + PLAN_CHAIN, approve: true });
    ok(t.job(ID, 'delegate'));
    const job = t.json();
    assert.equal(job.repo_wait.length, 1);
    assert.deepEqual({ ...job.repo_wait[0], since: undefined, last_activity: undefined }, {
      repo: 'acme/docs', issue: 1, condition: 'pr_merged', state: 'waiting', reason: null, since: undefined, last_activity: undefined,
    });
    assert.ok(Number.isFinite(Date.parse(job.repo_wait[0].since)));
    assert.match(job.note, /waits for acme\/docs#1/);
  });

  test('an independent plan sets no wait at all', () => {
    const t = setup({ spec: SPEC + PLAN_INDEPENDENT, approve: true });
    ok(t.job(ID, 'delegate'));
    assert.equal('repo_wait' in t.json(), false);
  });
});

describe('job delegate: reuse and idempotency', () => {
  test('(reuse #N) comments on that issue instead of creating one, once', () => {
    const t = setup({ spec: SPEC + PLAN_REUSE, approve: true, repos: { 'acme/api': { labels: ['factory'], prs: [], issues: [issue(5, { title: 'Things endpoint' })] } } });
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#5');
    assert.equal(t.fake.creates().length, 0);
    const [reused] = t.fake.repoIssues('acme/api');
    assert.equal(reused.comments.length, 1);
    assert.deepEqual(markers(reused.comments[0].body), [`origin ${MAIN}#7`]);
    assert.ok(reused.comments[0].body.includes(CONTRACT));
    assert.equal(t.json().delegations[0].reused, true);
    ok(t.job(ID, 'delegate'));
    assert.equal(t.fake.repoIssues('acme/api')[0].comments.length, 1, 'the link comment is not repeated');
  });

  test('a reused issue that is closed or missing is refused before anything is recorded', () => {
    const closed = setup({ spec: SPEC + PLAN_REUSE, approve: true, repos: { 'acme/api': { labels: ['factory'], prs: [], issues: [issue(5, { state: 'CLOSED' })] } } });
    refused(closed.job(ID, 'delegate'), /acme\/api#5.*not open/);
    assert.equal('delegations' in closed.json(), false);
    const missing = setup({ spec: SPEC + PLAN_REUSE, approve: true });
    refused(missing.job(ID, 'delegate'), /acme\/api#5/);
    assert.equal(missing.fake.creates().length, 0);
  });

  test('a rerun after a crash between create and save finds the issue by its origin marker and creates nothing', () => {
    const t = setup({ approve: true });
    ok(t.job(ID, 'delegate'));
    t.patch((job) => { delete job.delegations; delete job.repo_wait; }); // the process died after gh create, before job.json was saved
    t.fake.resetLog();
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#1');
    assert.equal(t.fake.creates().length, 0);
    assert.equal(t.fake.repoIssues('acme/api').length, 1);
    const list = t.fake.calls().find((c) => c.args[1] === 'list' && c.repo === 'acme/api');
    assert.deepEqual(list.args.slice(list.args.indexOf('--label'), list.args.indexOf('--label') + 2), ['--label', 'factory']);
    assert.ok(list.args.includes('@me'), 'only issues the viewer created are candidates');
    assert.equal(t.json().delegations[0].issue, 1);
    assert.equal(t.mainIssue().comments.filter((c) => c.body.includes('factory:delegated')).length, 1);
  });

  test('an issue with the marker written by someone else is not taken for ours', () => {
    const t = setup({ approve: true, repos: { 'acme/api': { labels: ['factory'], prs: [], issues: [issue(1, { author: { login: 'mallory' }, body: `<!-- factory:origin ${MAIN}#7 -->` })] } } });
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#2');
  });

  test('every issue is saved at once: a failure on the second leaves the first recorded and a rerun finishes', () => {
    const t = setup({ spec: SPEC + PLAN_CHAIN, approve: true, state: { fail: { 'issue create --repo acme/docs': 'HTTP 502 bad gateway' } } });
    const res = t.job(ID, 'delegate');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /acme\/docs/);
    assert.match(res.stderr, /502/);
    assert.deepEqual(t.json().delegations.map((d) => `${d.repo}#${d.issue}`), ['acme/api#1']);
    t.fake.setState((s) => { s.fail = {}; });
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#1, acme/docs#1');
    assert.equal(t.fake.repoIssues('acme/api').length, 1, 'the first issue is not created again');
  });
});

describe('job delegate: refusals', () => {
  test('not at spec-review', () => {
    const t = setup();
    const before = t.raw();
    refused(t.job(ID, 'delegate'), /not spec-review/);
    assert.equal(t.raw(), before);
    assert.equal(t.fake.creates().length, 0);
  });

  test('not approved yet', () => {
    const t = setup();
    ok(t.job(ID, 'to', 'spec-review'));
    refused(t.job(ID, 'delegate'), /not approved/);
    assert.equal(t.fake.creates().length, 0);
  });

  test('the spec changed after the approval', () => {
    const t = setup({ approve: true });
    writeFileSync(join(t.jobDir, 'spec.md'), `${SPEC + PLAN_API}\n## Risks\nNew.\n`);
    refused(t.job(ID, 'delegate'), /changed after it was approved/);
    assert.equal(t.fake.creates().length, 0);
  });

  test('a missing factory label in the repository says to run setup there', () => {
    const t = setup({ approve: true, repos: { 'acme/api': { labels: [], prs: [], issues: [] } } });
    refused(t.job(ID, 'delegate'), /run setup in acme\/api/);
    assert.equal('delegations' in t.json(), false);
    assert.equal(t.mainIssue().comments.some((c) => c.body.includes('factory:delegated')), false);
  });

  test('a gh failure is reported with the repository and changes nothing', () => {
    const t = setup({ approve: true, state: { unreachable: true } });
    const res = t.job(ID, 'delegate');
    assert.equal(res.status, 1);
    assert.match(res.stderr, /acme\/api/);
    assert.match(res.stderr, /error connecting/);
    assert.equal('delegations' in t.json(), false);
  });

  test('an unknown extra argument is a usage error', () => {
    const t = setup({ approve: true });
    assert.equal(t.job(ID, 'delegate', 'now').status, 2);
  });
});

describe('job delegate: accounts', () => {
  test('an account that cannot read or comment on the main repository is named, with no token in the message', () => {
    const t = setup({
      approve: true,
      local: (dir) => ({ related_checkouts: { 'acme/api': { path: join(dir, 'api'), account: 'work' } } }),
      state: { tokens: { work: 'ghp_NEVERPRINT' }, tokenViewers: { ghp_NEVERPRINT: 'alice' }, fail: { [`issue view 7 --repo ${MAIN}`]: 'HTTP 404: Not Found ghp_NEVERPRINT' } },
    });
    const res = t.job(ID, 'delegate');
    refused(res, /the account work configured for acme\/api cannot comment on acme\/shop#7: give it access or remove the account/);
    assert.ok(!res.stderr.includes('ghp_NEVERPRINT'), res.stderr);
    assert.equal(t.json().delegations.length, 1, 'the issue stays recorded');
    assert.equal('delegated' in t.json(), false);
  });

  test('the account configured for a repository becomes GH_TOKEN of the calls to it and the token is never printed or stored', () => {
    const t = setup({
      approve: true,
      local: (dir) => ({ related_checkouts: { 'acme/api': { path: join(dir, 'api'), account: 'work' } } }),
      state: { tokens: { work: 'ghp_NEVERPRINT' }, tokenViewers: { ghp_NEVERPRINT: 'alice' } },
    });
    const res = t.job(ID, 'delegate');
    assert.equal(res.status, 0, res.stderr);
    for (const call of t.fake.calls().filter((c) => c.repo === 'acme/api')) assert.equal(call.token, 'ghp_NEVERPRINT', call.args.join(' '));
    for (const call of t.fake.calls().filter((c) => c.repo === MAIN && !c.args.includes('comment') && !(c.args[1] === 'view' && c.args.includes('comments')))) {
      assert.equal(call.token, null, 'the main repository keeps the ambient login');
    }
    // the handshake is the exception: it is posted by the account that created the issue (see the handshake tests)
    assert.equal(t.fake.calls().filter((c) => c.repo === MAIN && c.args[1] === 'comment').at(-1).token, 'ghp_NEVERPRINT');
    assert.ok(!res.stdout.includes('ghp_NEVERPRINT') && !res.stderr.includes('ghp_NEVERPRINT'));
    assert.ok(!t.raw().includes('ghp_NEVERPRINT'));
    assert.equal(t.fake.calls().some((c) => c.args.join(' ').includes('ghp_NEVERPRINT')), false);
    assert.equal(t.fake.repoIssues('acme/api').length, 1);
  });

  test('a failing call with an account never leaks the token in the error', () => {
    const t = setup({
      approve: true,
      local: (dir) => ({ related_checkouts: { 'acme/api': { path: join(dir, 'api'), account: 'work' } } }),
      state: { tokens: { work: 'ghp_NEVERPRINT' }, fail: { 'issue create': 'denied for ghp_NEVERPRINT' } },
    });
    const res = t.job(ID, 'delegate');
    assert.equal(res.status, 1);
    assert.ok(!res.stderr.includes('ghp_NEVERPRINT'), res.stderr);
    assert.match(res.stderr, /denied for \*\*\*/);
  });
});

describe('spec-review to build', () => {
  test('is refused while an own-factory part has no delegation recorded', () => {
    const t = setup({ spec: SPEC + PLAN_MAIN_FIRST, approve: true });
    const before = t.raw();
    refused(t.job(ID, 'to', 'build'), new RegExp(`job ${ID} delegate first`));
    assert.equal(t.raw(), before);
  });

  test('goes on after delegate when this repository waits for nobody', () => {
    const t = setup({ spec: SPEC + PLAN_MAIN_FIRST, approve: true });
    ok(t.job(ID, 'delegate'));
    assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
    assert.equal(t.json().round, 1);
  });

  test('is refused with WAITING while the provider issue is not merged, naming it, and keeps the stage', () => {
    const t = setup({ approve: true });
    ok(t.job(ID, 'delegate'));
    const before = t.raw();
    const res = t.job(ID, 'to', 'build');
    refused(res, /^refused: WAITING acme\/api#1/);
    assert.equal(t.raw(), before);
    assert.equal(t.json().stage, 'spec-review');
  });

  test('a plan with only hosted jobs needs no delegation', () => {
    const t = setup({ spec: SPEC + PLAN_HOSTED, approve: true });
    assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  });
});

const PLAN_TWO = ['', '## Repositories', '1. api: provides; add the things endpoint; built by: own factory', '2. docs: independent; document it; built by: own factory',
  '3. shop: consumes; list the things; built by: this job', '', '## Contract', CONTRACT, '', '## Wait', '- shop waits for api: pr_merged', ''].join('\n');
const DAY = 24 * 60 * 60 * 1000;
const merged = (t, n = 1) => t.fake.setState((s) => {
  Object.assign(s.repos['acme/api'].issues[n - 1], { state: 'CLOSED', stateReason: 'COMPLETED', closedBy: [{ number: 9 }], updatedAt: new Date().toISOString() });
  s.repos['acme/api'].prs.push({ number: 9, state: 'MERGED', mergedAt: new Date(Date.now() - 1000).toISOString(), updatedAt: new Date().toISOString() });
});

describe('job delegate: an unfinished delegation never leaves the job buildable', () => {
  test('a failure after the first issue records its wait at once, and to build is refused until delegate finishes', () => {
    const t = setup({ spec: SPEC + PLAN_TWO, approve: true, state: { fail: { 'issue create --repo acme/docs': 'HTTP 502 bad gateway' } } });
    assert.notEqual(t.job(ID, 'delegate').status, 0);
    const job = t.json();
    assert.deepEqual(job.delegations.map((d) => `${d.repo}#${d.issue}`), ['acme/api#1']);
    assert.deepEqual(job.repo_wait.map((w) => `${w.repo}#${w.issue}`), ['acme/api#1'], 'the wait the job can already compute is written first');
    assert.equal('delegated' in job, false);
    refused(t.job(ID, 'to', 'build'), new RegExp(`job ${ID} delegate first`));
    t.fake.setState((s) => { s.fail = {}; });
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#1, acme/docs#1');
    const done = t.json();
    assert.ok(Number.isFinite(Date.parse(done.delegated.handshake_at)) && Number.isFinite(Date.parse(done.delegated.at)));
    refused(t.job(ID, 'to', 'build'), /^refused: WAITING acme\/api#1/);
  });

  test('a failure at the handshake leaves the issues recorded and the job unbuildable until a rerun posts it', () => {
    const t = setup({ spec: SPEC + PLAN_MAIN_FIRST, approve: true });
    t.fake.setState((s) => { s.fail = { 'issue comment': 'HTTP 502 bad gateway' }; });
    const res = t.job(ID, 'delegate');
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /handshake/);
    assert.equal('delegated' in t.json(), false);
    assert.equal(t.json().delegations.length, 1);
    refused(t.job(ID, 'to', 'build'), new RegExp(`job ${ID} delegate again`));
    t.fake.setState((s) => { s.fail = {}; });
    ok(t.job(ID, 'delegate'));
    assert.equal(t.fake.creates().length, 1, 'the issue is not created again');
    assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  });

  test('a hand-edited job that lost its wait is refused: the waits are recomputed from the plan', () => {
    const t = setup({ approve: true });
    ok(t.job(ID, 'delegate'));
    t.patch((job) => { delete job.repo_wait; });
    refused(t.job(ID, 'to', 'build'), new RegExp(`job ${ID} delegate again`));
    ok(t.job(ID, 'delegate'));
    assert.equal(t.json().repo_wait.length, 1);
  });

  test('revise-spec then approve: build is refused until delegate runs again, which reuses the issues and restores the waits', () => {
    const t = setup({ approve: true });
    ok(t.job(ID, 'delegate'));
    t.write('notes.md', 'Change the endpoint name.');
    ok(t.job(ID, 'revise-spec', '--notes-file', join(t.jobDir, 'notes.md')));
    assert.equal('repo_wait' in t.json(), false);
    assert.equal('delegated' in t.json(), false);
    t.approved();
    refused(t.job(ID, 'to', 'build'), new RegExp(`job ${ID} delegate again`));
    t.fake.resetLog();
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#1');
    assert.equal(t.fake.creates().length, 0);
    assert.equal(t.json().repo_wait.length, 1);
    refused(t.job(ID, 'to', 'build'), /^refused: WAITING acme\/api#1/);
    merged(t);
    assert.equal(ok(t.job(ID, 'wait')), 'ready');
    assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  });

  test('a provider that is already satisfied in the history is not waited for again', () => {
    const t = setup({ approve: true });
    ok(t.job(ID, 'delegate'));
    merged(t);
    ok(t.job(ID, 'wait'));
    ok(t.job(ID, 'delegate'));
    assert.equal('repo_wait' in t.json(), false);
    assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  });
});

describe('job delegate: reruns and closed issues', () => {
  test('the search lists issues in every state: a delegated issue merged and closed between runs is recorded, not created again', () => {
    const t = setup({ approve: true });
    ok(t.job(ID, 'delegate'));
    merged(t);
    t.patch((job) => { delete job.delegations; delete job.delegated; delete job.repo_wait; });
    t.fake.resetLog();
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#1');
    assert.equal(t.fake.creates().length, 0);
    assert.equal(t.fake.repoIssues('acme/api').length, 1);
    const list = t.fake.calls().find((c) => c.args[1] === 'list' && c.repo === 'acme/api');
    assert.equal(list.args[list.args.indexOf('--state') + 1], 'all');
  });

  test('an issue closed without a merged pull request is not reused: a replacement is created', () => {
    const t = setup({ approve: true });
    ok(t.job(ID, 'delegate'));
    t.fake.setState((s) => { Object.assign(s.repos['acme/api'].issues[0], { state: 'CLOSED', stateReason: 'NOT_PLANNED' }); });
    t.patch((job) => { delete job.delegations; delete job.delegated; delete job.repo_wait; });
    t.fake.resetLog();
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#2');
    assert.equal(t.fake.creates().length, 1);
  });

  test('an open issue wins over a closed one', () => {
    const t = setup({ approve: true });
    ok(t.job(ID, 'delegate'));
    t.fake.setState((s) => { Object.assign(s.repos['acme/api'].issues[0], { state: 'CLOSED', stateReason: 'NOT_PLANNED' }); });
    t.patch((job) => { delete job.delegations; delete job.delegated; delete job.repo_wait; });
    ok(t.job(ID, 'delegate')); // creates #2
    t.patch((job) => { delete job.delegations; delete job.delegated; delete job.repo_wait; });
    t.fake.resetLog();
    assert.equal(ok(t.job(ID, 'delegate')), 'delegated acme/api#2');
    assert.equal(t.fake.creates().length, 0);
  });
});

describe('job delegate: a redone plan', () => {
  const parkedByFailedWait = (t) => t.patch((job) => {
    job.stage = 'needs-human';
    job.parked_from = 'spec-review';
    job.needs_human_options = ['redo-plan'];
  });

  test('to spec from a failed-wait park drops the delegated mark, so build is refused until delegate runs again even with no wait', () => {
    const t = setup({ spec: SPEC + PLAN_INDEPENDENT, approve: true });
    ok(t.job(ID, 'delegate'));
    assert.ok(t.json().delegated);
    t.fake.setState((s) => { s.repos[MAIN].labels.push('factory:needs-human'); });
    parkedByFailedWait(t);
    ok(t.job(ID, 'to', 'spec'));
    assert.equal('delegated' in t.json(), false);
    t.approved();
    refused(t.job(ID, 'to', 'build'), new RegExp(`job ${ID} delegate again`));
    ok(t.job(ID, 'delegate'));
    assert.equal(ok(t.job(ID, 'to', 'build')), `${ID} build`);
  });
});

describe('job delegate: a delegated part that delegates', () => {
  test('keeps the waits that came from its own wait markers next to the ones the plan computes', () => {
    const t = setup({ spec: SPEC + PLAN_CHAIN, job: { origin: { repo: 'acme/other', issue: 3, verified_at: new Date().toISOString() },
      repo_wait: [{ repo: 'acme/api', issue: 5, condition: 'pr_merged', since: new Date().toISOString(), last_activity: null, state: 'waiting', reason: null }] } });
    t.approved();
    ok(t.job(ID, 'delegate'));
    const job = t.json();
    assert.deepEqual(job.repo_wait.map((w) => `${w.repo}#${w.issue}`).sort(), ['acme/api#5', 'acme/docs#1']);
    assert.match(job.note, /acme\/api#5/);
    assert.match(job.note, /acme\/docs#1/);
    ok(t.job(ID, 'delegate'));
    assert.equal(t.json().repo_wait.length, 2, 'a rerun does not duplicate them');
  });

  test('a job with no origin still gets only the waits of its plan', () => {
    const t = setup({ spec: SPEC + PLAN_CHAIN, approve: true });
    ok(t.job(ID, 'delegate'));
    assert.deepEqual(t.json().repo_wait.map((w) => `${w.repo}#${w.issue}`), ['acme/docs#1']);
  });
});
describe('job delegate: the handshake is posted by the account that created each issue', () => {
  const accounts = (t) => t; // readability
  test('two accounts: one handshake comment per account, each written by the login that wrote its issues', () => {
    const t = setup({
      spec: SPEC + PLAN_CHAIN, approve: true,
      local: (dir) => ({ related_checkouts: { 'acme/api': { path: join(dir, 'api'), account: 'ana' }, 'acme/docs': { path: join(dir, 'docs'), account: 'bob' } } }),
      state: { tokens: { ana: 'tok_ana', bob: 'tok_bob' }, tokenViewers: { tok_ana: 'ana', tok_bob: 'bob' } },
    });
    accounts(t);
    ok(t.job(ID, 'delegate'));
    const api = t.fake.repoIssues('acme/api')[0];
    const docs = t.fake.repoIssues('acme/docs')[0];
    assert.equal(api.author.login, 'ana');
    assert.equal(docs.author.login, 'bob');
    const marks = t.mainIssue().comments.filter((c) => c.body.includes('factory:delegated'));
    assert.equal(marks.length, 2);
    const byLogin = Object.fromEntries(marks.map((c) => [c.author.login, markers(c.body)]));
    assert.deepEqual(byLogin, { ana: ['delegated acme/api#1'], bob: ['delegated acme/docs#1'] });
    ok(t.job(ID, 'delegate'));
    assert.equal(t.mainIssue().comments.filter((c) => c.body.includes('factory:delegated')).length, 2, 'each account already said it');
    assert.ok(!JSON.stringify(t.json()).includes('tok_'));
  });

  test('issues created with the ambient login are confirmed with the ambient login, in the same comment', () => {
    const t = setup({
      spec: SPEC + PLAN_CHAIN, approve: true,
      local: (dir) => ({ related_checkouts: { 'acme/docs': { path: join(dir, 'docs'), account: 'bob' } } }),
      state: { tokens: { bob: 'tok_bob' }, tokenViewers: { tok_bob: 'bob' } },
    });
    ok(t.job(ID, 'delegate'));
    const marks = t.mainIssue().comments.filter((c) => c.body.includes('factory:delegated'));
    assert.deepEqual(Object.fromEntries(marks.map((c) => [c.author.login, markers(c.body)])), { alice: ['delegated acme/api#1'], bob: ['delegated acme/docs#1'] });
  });
});
