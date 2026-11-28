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
  test('the account configured for a repository becomes GH_TOKEN of the calls to it and the token is never printed or stored', () => {
    const t = setup({
      approve: true,
      local: (dir) => ({ related_checkouts: { 'acme/api': { path: join(dir, 'api'), account: 'work' } } }),
      state: { tokens: { work: 'ghp_NEVERPRINT' }, tokenViewers: { ghp_NEVERPRINT: 'alice' } },
    });
    const res = t.job(ID, 'delegate');
    assert.equal(res.status, 0, res.stderr);
    for (const call of t.fake.calls().filter((c) => c.repo === 'acme/api')) assert.equal(call.token, 'ghp_NEVERPRINT', call.args.join(' '));
    for (const call of t.fake.calls().filter((c) => c.repo === MAIN)) assert.equal(call.token, null, 'the main repository keeps the ambient login');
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
