// The engine puts the label factory:pr on every PR a job registers or opens, never blocks the job when it cannot, and retries
// at gate > review and approve > merging. Real git, the stateful fake gh of fake-gh-repos.js, the real engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, git, ok, setup, ship } from './helpers/repos-job.js';
import { issue, pr } from './helpers/fake-gh-repos.js';
import { BRANCH, MAIN_SLUG, atApprove } from './helpers/repos-merge.js';
import { PR_LABEL, ENGINE_LABELS } from '../factory/lib/labels.js';
import { makeWorld, addJob } from './helpers/learnings-fixture.js';
import { shareLearnings } from '../factory/lib/learnings.js';

const SPEC_ONE = '# Spec\n\n## Goal\nx\n\n## Acceptance criteria\n- AC-1: y\n';
const labelEdits = (t) => t.fake.calls().filter((c) => c.args[0] === 'pr' && c.args[1] === 'edit' && c.args.includes('--add-label'));
const labelCreates = (t) => t.fake.calls().filter((c) => c.args[0] === 'label' && c.args[1] === 'create');

/** A single-repository job at build with PR #31 open; `lane: 'xs'` makes it an xs job. */
function single({ labels = ['factory', PR_LABEL], lane, failLabels } = {}) {
  const t = setup({ spec: SPEC_ONE, ghState: { ...(failLabels ? { failLabels } : {}), repos: { [MAIN_SLUG]: { labels, issues: [issue(312)], prs: [pr(31, { headRefName: BRANCH, baseRefName: 'main', body: 'Closes #312' })] } } } });
  ok(t.job(ID, 'to', 'build'));
  if (lane) t.patch((j) => { j.lane = lane; });
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  ship(t);
  return t;
}

for (const lane of ['normal', 'xs']) {
  test(`AC-2: a single-repository job (${lane}) labels its PR once at build>gate and stores the mark`, () => {
    const t = single({ lane });
    ok(t.job(ID, 'to', 'gate'));
    const edits = labelEdits(t);
    assert.equal(edits.length, 1);
    assert.deepEqual(edits[0].args, ['pr', 'edit', '31', '--add-label', PR_LABEL]);
    assert.equal(t.json().pr_labeled, 31);
    assert.deepEqual(t.fake.state().repos[MAIN_SLUG].prs[0].labels, [{ name: PR_LABEL }]);
    assert.equal(t.fake.state().repos[MAIN_SLUG].prs[0].body, 'Closes #312', 'the body is untouched');
    // another round: back to build and to gate again, no second call
    t.patch((j) => { j.stage = 'build'; });
    ship(t);
    ok(t.job(ID, 'to', 'gate'));
    assert.equal(labelEdits(t).length, 1);
  });
}

function atBuildMulti() {
  const t = setup({
    ghState: {
      tokens: { alice: 'tok-main', bob: 'tok-api', carol: 'tok-docs' },
      repos: { [MAIN_SLUG]: { labels: ['factory'], issues: [issue(312)], prs: [] }, 'acme/api': { labels: [], issues: [], prs: [] }, 'acme/docs': { labels: [], issues: [], prs: [] } },
    },
  });
  ok(t.job(ID, 'to', 'build'));
  const local = JSON.parse(readFileSync(join(t.root, 'factory/config.local.json'), 'utf8'));
  local.related_checkouts['acme/api'].account = 'bob';
  local.related_checkouts['acme/docs'].account = 'carol';
  writeFileSync(join(t.root, 'factory/config.local.json'), JSON.stringify(local));
  for (const [name, dir] of [['api', t.wt('api')], ['docs', t.wt('docs')], [MAIN, t.worktree]]) {
    writeFileSync(join(dir, 'change.txt'), `${name}\n`);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', `${name} change`);
    const push = spawnSync('git', ['push', '-q', '-u', 'origin', BRANCH], { cwd: dir, env: t.env, encoding: 'utf8' });
    assert.equal(push.status, 0, push.stderr);
  }
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  return t;
}

test('AC-3: several repositories, label missing everywhere: edit fails, the label is created with labels.js values, edit repeats; --repo and marks', () => {
  const t = atBuildMulti();
  ok(t.job(ID, 'to', 'gate'));
  const job = t.json();
  const spec = ENGINE_LABELS.find((l) => l.name === PR_LABEL);
  for (const slug of [MAIN_SLUG, 'acme/api', 'acme/docs']) {
    const prs = t.fake.state().repos[slug].prs;
    assert.equal(prs.length, 1);
    assert.deepEqual(prs[0].labels, [{ name: PR_LABEL }], slug);
    const mine = t.fake.calls().filter((c) => c.repo === slug && ((c.args[0] === 'pr' && c.args[1] === 'edit' && c.args.includes('--add-label')) || (c.args[0] === 'label')));
    assert.deepEqual(mine.map((c) => c.args.slice(0, 2).join(' ')), ['pr edit', 'label create', 'pr edit'], slug);
    assert.deepEqual(mine[1].args.slice(0, 8), ['label', 'create', PR_LABEL, '--color', spec.color, '--description', spec.description, '--force'].slice(0, 8));
    if (slug !== MAIN_SLUG) {
      for (const c of mine) assert.ok(c.args.includes('--repo') && c.args[c.args.indexOf('--repo') + 1] === slug, `${slug}: --repo`);
    }
  }
  assert.equal(job.pr_labeled, job.pr);
  for (const r of job.repos.filter((e) => !e.main)) assert.equal(r.pr_labeled, r.pr, r.name);
  assert.equal(job.repos.find((r) => r.main).pr_labeled, undefined, 'the main mark lives at the top level');
});


test('AC-4: a failing label never blocks; review and merging retry; a marked job makes no label call', () => {
  const t = single({ labels: ['factory'], failLabels: 'HTTP 403: nope' });
  const res = t.job(ID, 'to', 'gate');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(t.json().stage, 'gate');
  assert.match(res.stderr, /warning: .*#31/);
  assert.match(res.stderr, /next step|retr/i);
  assert.match(res.stderr, /setup factory:pr/);
  assert.equal(t.json().pr_labeled, undefined);
  // still failing at review: warns, moves on
  mkdirSync(join(t.jobDir, 'round-1'), { recursive: true });
  writeFileSync(join(t.jobDir, 'round-1/checks.md'), 'GATE: PASS\n');
  const rev = t.job(ID, 'to', 'review');
  assert.equal(rev.status, 0, rev.stderr);
  assert.match(rev.stderr, /warning: .*#31/);
  assert.equal(t.json().pr_labeled, undefined);
  // gh works again: the next step labels and stores the mark
  t.fake.setState((s) => { s.failLabels = null; });
  t.patch((j) => { j.stage = 'gate'; });
  ok(t.job(ID, 'to', 'review'));
  assert.equal(t.json().pr_labeled, 31);
  assert.deepEqual(t.fake.state().repos[MAIN_SLUG].prs[0].labels, [{ name: PR_LABEL }]);
  const before = labelEdits(t).length;
  t.patch((j) => { j.stage = 'gate'; });
  ok(t.job(ID, 'to', 'review'));
  assert.equal(labelEdits(t).length, before, 'a marked job makes no call at review');
});

test('AC-4: a failing label at gate is retried at merging, and a marked job makes no call there', () => {
  const t = atApprove({ state: { failLabels: 'HTTP 403: nope' } });
  assert.equal(t.json().pr_labeled, undefined);
  t.fake.setState((s) => { s.failLabels = null; });
  t.fake.resetLog();
  ok(t.job(ID, 'to', 'merging'));
  const job = t.json();
  assert.equal(job.pr_labeled, job.pr);
  for (const r of job.repos.filter((e) => !e.main)) assert.equal(r.pr_labeled, r.pr);
  for (const slug of [MAIN_SLUG, 'acme/api', 'acme/docs']) assert.deepEqual(t.fake.state().repos[slug].prs[0].labels, [{ name: PR_LABEL }], slug);

  const u = atApprove();
  assert.equal(u.json().pr_labeled, u.json().pr);
  u.fake.resetLog();
  ok(u.job(ID, 'to', 'merging'));
  assert.equal(labelEdits(u).length + labelCreates(u).length, 0);
});

test('AC-7: sharing the learnings never puts factory:pr on the learnings PR', () => {
  const w = makeWorld();
  const a = w.clone('a');
  addJob(a.root, { id: '001-cart' });
  shareLearnings(a);
  addJob(a.root, { id: '002-pay' });
  shareLearnings(a);
  const calls = w.calls();
  assert.ok(calls.some((c) => c.args[1] === 'create') && calls.some((c) => c.args[1] === 'edit'));
  for (const c of calls) {
    assert.ok(!c.args.includes('--add-label') && !c.args.includes(PR_LABEL), c.args.join(' '));
    assert.notEqual(c.args[0], 'label');
  }
});
