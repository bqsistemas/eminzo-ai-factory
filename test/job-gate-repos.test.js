// What job.js does with the per-repository gate reports of a multi-repository job: sync reads them into `repos`, a failed gate is
// archived per repository, gate>review records the head each repository was reviewed at, the red-base check is about the main
// repository only, and context.md has a section per repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { ID, MAIN, git, ok, refused, repo, setup } from './helpers/repos-job.js';

const PASS = '#!/bin/sh\nexit 0\n';
const FAIL = '#!/bin/sh\necho broke\nexit 3\n';

function atGate({ api = PASS, main = PASS, docsTest } = {}) {
  const t = setup();
  ok(t.job(ID, 'to', 'build'));
  mkdirSync(join(t.checkout('api'), 'factory'), { recursive: true });
  writeFileSync(join(t.checkout('api'), 'factory/checks.sh'), api);
  writeFileSync(join(t.root, 'factory/checks.sh'), main);
  if (docsTest) {
    writeFileSync(join(t.wt('docs'), 'package.json'), JSON.stringify({ name: 'docs', scripts: { test: docsTest } }));
    git(t.wt('docs'), 'add', '-A');
    git(t.wt('docs'), 'commit', '-q', '-m', 'docs');
  }
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  t.patch((j) => { j.stage = 'gate'; j.round = 1; j.gate = 'pending'; for (const r of j.repos) if (!r.main) r.gate = null; });
  t.gate = () => spawnSync('sh', [join(repo, 'factory/bin/gate'), ID], { cwd: t.root, env: t.env, encoding: 'utf8' });
  t.read = (rel) => readFileSync(join(t.jobDir, rel), 'utf8');
  return t;
}

test('sync reads each related report into `repos`: gate and the kind of checks', () => {
  const t = atGate({ docsTest: 'exit 5' });
  assert.equal(t.gate().status, 1);
  ok(t.job(ID, 'sync'));
  const job = t.json();
  assert.equal(job.gate, 'FAIL');
  const by = Object.fromEntries(job.repos.map((r) => [r.name, r]));
  assert.equal(by.api.gate, 'PASS');
  assert.equal(by.api.checks, 'factory');
  assert.equal(by.docs.gate, 'FAIL');
  assert.equal(by.docs.checks, 'generated');
  assert.equal('checks' in by[MAIN], false, 'the main entry holds no copy');
});

test('the main entry keeps its own verdict, not the aggregate: another repository failing does not make the main one fail', async () => {
  const { jobRepos } = await import('../factory/job-repos.js');
  const t = atGate({ docsTest: 'exit 5' });
  t.gate();
  ok(t.job(ID, 'sync'));
  const job = t.json();
  assert.equal(job.gate, 'FAIL');
  assert.equal(jobRepos(job).find((r) => r.main).gate, 'PASS');
  const failMain = atGate({ main: FAIL });
  failMain.gate();
  ok(failMain.job(ID, 'sync'));
  const after = failMain.json();
  assert.equal(after.gate, 'FAIL');
  assert.equal(jobRepos(after).find((r) => r.main).gate, 'FAIL');
  assert.equal(jobRepos(after).find((r) => r.name === 'api').gate, 'PASS');
});

test('a failed gate goes back to build and archives the report and log of every repository', () => {
  const t = atGate({ docsTest: 'exit 5' });
  t.gate();
  ok(t.job(ID, 'sync'));
  ok(t.job(ID, 'to', 'build'));
  for (const name of ['api', 'docs', MAIN]) {
    assert.ok(existsSync(join(t.jobDir, `round-1/gate-fail-1-${name}.md`)), `${name} report archived`);
    assert.ok(existsSync(join(t.jobDir, `round-1/gate-fail-1-${name}.log`)), `${name} log archived`);
    assert.equal(existsSync(join(t.jobDir, `round-1/checks-${name}.md`)), false);
  }
  assert.ok(existsSync(join(t.jobDir, 'round-1/gate-fail-1.md')));
  const job = t.json();
  assert.equal(job.stage, 'build');
  assert.equal(job.gate_retries, 1);
  assert.deepEqual(job.repos.filter((r) => !r.main).map((r) => r.gate), [null, null]);
});

test('gate to review records the head each repository was reviewed at and the gate that tested it', () => {
  const t = atGate();
  assert.equal(t.gate().status, 0);
  ok(t.job(ID, 'to', 'review'));
  const job = t.json();
  assert.equal(job.stage, 'review');
  const by = Object.fromEntries(job.repos.map((r) => [r.name, r]));
  for (const name of ['api', 'docs']) {
    const head = git(t.wt(name), 'rev-parse', 'HEAD');
    assert.deepEqual(by[name].heads, { 1: head });
    assert.equal(by[name].gated.round, 1);
    assert.equal(by[name].gated.head, head);
    assert.match(by[name].gated.inputs, /^sha256:[0-9a-f]{64}$/);
  }
  const mainHead = git(t.worktree, 'rev-parse', 'HEAD');
  assert.deepEqual(job.round_heads, { 1: mainHead });
  assert.equal(job.gated.head, mainHead, 'the main stamp comes from its own report');
  assert.equal('heads' in by[MAIN], false);
});

test('a head that moved after the gate is not recorded as gated', () => {
  const t = atGate();
  assert.equal(t.gate().status, 0);
  writeFileSync(join(t.wt('api'), 'more.txt'), 'x\n');
  git(t.wt('api'), 'add', '-A');
  git(t.wt('api'), 'commit', '-q', '-m', 'late');
  ok(t.job(ID, 'to', 'review'));
  const api = t.json().repos.find((r) => r.name === 'api');
  assert.equal(api.heads['1'], git(t.wt('api'), 'rev-parse', 'HEAD'));
  assert.equal('gated' in api, false);
});

test('the red-base check is about the main repository: when only others failed it says so and holds nothing', () => {
  const t = atGate({ api: FAIL, docsTest: 'exit 5' });
  t.gate();
  ok(t.job(ID, 'sync'));
  const out = ok(t.job(ID, 'base'));
  assert.equal(out, 'own: api, docs failed; the base of this repository does not decide them');
  const job = t.json();
  assert.equal(job.base_wait, undefined);
  assert.equal(job.base_check.verdict, 'own');
  // and the way back to the builder is not blocked by the question
  ok(t.job(ID, 'to', 'build'));
});

test('the way back to the builder is open when only another repository failed, without asking the base', () => {
  const t = atGate({ api: FAIL });
  t.gate();
  ok(t.job(ID, 'sync'));
  ok(t.job(ID, 'to', 'build'));
  assert.equal(t.json().stage, 'build');
});

test('when the main repository failed, the base is asked about its own report and head', () => {
  const t = atGate({ main: FAIL });
  t.gate();
  ok(t.job(ID, 'sync'));
  refused(t.job(ID, 'to', 'build'), /run first: .* base/);
});

test('context.md has a section per repository with its diff command, and the ACs once', () => {
  const t = atGate();
  writeFileSync(join(t.wt('api'), 'a.txt'), 'a\n');
  git(t.wt('api'), 'add', '-A');
  git(t.wt('api'), 'commit', '-q', '-m', 'api');
  t.gate();
  const text = t.read('round-1/context.md');
  for (const name of ['api', 'docs', MAIN]) {
    assert.match(text, new RegExp(`^## ${name}: changed files \\(whole change\\)$`, 'm'));
    assert.match(text, new RegExp(`^## ${name}: changed this round$`, 'm'));
  }
  assert.match(text, new RegExp(`^Diff: git -C ${t.wt('api').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} diff origin/main\\.\\.\\.factory/${ID}$`, 'm'));
  assert.match(text, /^- A a\.txt$/m);
  assert.equal((text.match(/^## Acceptance criteria$/gm) ?? []).length, 1);
  assert.match(text, /AC-1/);
  assert.match(text, /AC-4/);
});
