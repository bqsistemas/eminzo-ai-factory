// `job label-prs`: labels the existing PRs whose branch is factory/<job id>, once. Real engine, stateful fake gh.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { ID, MAIN, repo, setup } from './helpers/repos-job.js';
import { issue, pr } from './helpers/fake-gh-repos.js';
import { PR_LABEL } from '../factory/lib/labels.js';
import { isJobBranch, prsToLabel } from '../factory/lib/pr-label.js';

const MAIN_SLUG = `acme/${MAIN}`;
const fork = { isCrossRepository: true, headRepositoryOwner: { login: 'mallory' } };

function world({ labels = ['factory'], fail } = {}) {
  const prs = [
    pr(1, { headRefName: 'factory/101-add-thing', state: 'MERGED' }),
    pr(2, { headRefName: 'factory/102-other-thing', labels: [{ name: PR_LABEL }] }),
    pr(3, { headRefName: 'factory/learnings' }),
    pr(4, { headRefName: 'chore/enable-factory' }),
    pr(5, { headRefName: 'factory/105-forked', ...fork }),
  ];
  const t = setup({ ghState: { ...(fail ? { fail } : {}), repos: { [MAIN_SLUG]: { labels, issues: [issue(1)], prs } } } });
  t.run = () => spawnSync('sh', [join(repo, 'factory/bin/job'), 'label-prs'], { encoding: 'utf8', cwd: t.root, env: t.env });
  t.edits = () => t.fake.calls().filter((c) => c.args[0] === 'pr' && c.args[1] === 'edit');
  t.names = (n) => (t.fake.state().repos[MAIN_SLUG].prs.find((p) => p.number === n).labels ?? []).map((l) => l.name);
  return t;
}

test('AC-5: labels only the unlabeled factory/<id> PR, with --state all and an explicit --limit; a second run does nothing', () => {
  const t = world({ labels: ['factory', PR_LABEL] });
  const res = t.run();
  assert.equal(res.status, 0, res.stderr);
  const list = t.fake.calls().find((c) => c.args[0] === 'pr' && c.args[1] === 'list');
  assert.equal(list.args[list.args.indexOf('--state') + 1], 'all');
  assert.match(list.args[list.args.indexOf('--limit') + 1], /^\d+$/);
  assert.deepEqual(t.edits().map((c) => c.args), [['pr', 'edit', '1', '--add-label', PR_LABEL]]);
  assert.match(res.stdout, /\b1\b/);
  t.fake.resetLog();
  const again = t.run();
  assert.equal(again.status, 0, again.stderr);
  assert.equal(t.edits().length, 0);
  assert.match(again.stdout, /\b0\b/);
});

test('AC-6: a failing gh pr list exits non-zero, says why and edits nothing', () => {
  const t = world({ fail: { 'pr list': 'HTTP 502 bad gateway' } });
  const res = t.run();
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /502|bad gateway|pr list/);
  assert.equal(t.edits().length, 0);
});

test('AC-6: one failing PR does not stop the others: the count is printed, stderr names it and the exit is 1', () => {
  const t = world({ labels: ['factory', PR_LABEL] });
  t.fake.setState((s) => {
    s.repos[MAIN_SLUG].prs.push({ ...s.repos[MAIN_SLUG].prs[0], number: 6, headRefName: 'factory/106-second', state: 'OPEN' });
    s.repos[MAIN_SLUG].prs.push({ ...s.repos[MAIN_SLUG].prs[0], number: 7, headRefName: 'factory/107-third', state: 'OPEN' });
    s.fail = { 'pr edit 6 ': 'HTTP 500', 'label create': 'HTTP 500' };
  });
  const res = t.run();
  assert.equal(res.status, 1);
  assert.match(res.stderr, /#6\b/);
  assert.doesNotMatch(res.stderr, /#7\b/);
  assert.match(res.stdout, /\b2\b/);
  assert.deepEqual([t.names(1), t.names(7)], [[PR_LABEL], [PR_LABEL]]);
  assert.deepEqual(t.names(6), []);
});

test('AC-6: a missing label is created once and the run goes on', () => {
  const t = world({ labels: ['factory'] });
  const res = t.run();
  assert.equal(res.status, 0, res.stderr);
  t.fake.setState((s) => { s.repos[MAIN_SLUG].prs.push({ ...s.repos[MAIN_SLUG].prs[0], number: 8, headRefName: 'factory/108-next', labels: [], state: 'OPEN' }); });
  t.fake.resetLog();
  const second = t.run();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(t.fake.state().repos[MAIN_SLUG].labels.filter((l) => l === PR_LABEL).length, 1);
});

test('a label created in the same run is created once for several PRs', () => {
  const t = world({ labels: ['factory'] });
  t.fake.setState((s) => { s.repos[MAIN_SLUG].prs.push({ ...s.repos[MAIN_SLUG].prs[0], number: 9, headRefName: 'factory/109-more', labels: [], state: 'OPEN' }); });
  const res = t.run();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(t.fake.calls().filter((c) => c.args[0] === 'label' && c.args[1] === 'create').length, 1);
  assert.match(res.stdout, /\b2\b/);
  assert.match(res.stderr, /created/i);
});

test('isJobBranch and prsToLabel accept only factory/<job id> of this repository without the label', () => {
  assert.equal(isJobBranch('factory/135-pr-etiquetar-con-factory'), true);
  for (const bad of ['factory/learnings', 'factory/', 'chore/factory/101-x', 'factory/101-x; rm -rf', 'factory/12-x', 'factory/101-X']) assert.equal(isJobBranch(bad), false, bad);
  const base = { isCrossRepository: false, headRepositoryOwner: { login: 'Acme' }, labels: [] };
  const list = [
    { number: 1, headRefName: 'factory/101-a', ...base },
    { number: 2, headRefName: 'factory/102-a', ...base, labels: [{ name: PR_LABEL }] },
    { number: 3, headRefName: 'factory/103-a', ...base, isCrossRepository: true },
    { number: 4, headRefName: 'factory/104-a', ...base, headRepositoryOwner: { login: 'other' } },
    { number: 5, headRefName: 'main', ...base },
  ];
  assert.deepEqual(prsToLabel(list, 'acme').map((p) => p.number), [1]);
});
