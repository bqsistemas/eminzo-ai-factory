// `job <id> selfcheck` for a job of 2 or more repositories: each repository is checked in its own worktree against its own base,
// with its own ACs, protected tests and uncommitted files. plan.md and the Module map stay with the main repository.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ID, MAIN, SPEC, git, ok, setup } from './helpers/repos-job.js';

const PLAN = '# Plan\n\n## Files that change\n- x\n\n## Order of work\n1. test\n\n## Risks\nnone\n\n## Proof\n- AC-1: x\n';

function write(wt, rel, text) {
  mkdirSync(dirname(join(wt, rel)), { recursive: true });
  writeFileSync(join(wt, rel), text);
}
function commit(wt, message = 'work') {
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', message);
}

/** A built job whose every repository has its tests committed; `skip` leaves some ACs out. */
function built(options = {}) {
  const t = setup(options);
  ok(t.job(ID, 'to', 'build'));
  writeFileSync(join(t.jobDir, 'plan.md'), PLAN);
  write(t.wt('api'), 'test/detail.test.js', "test('AC-1: the endpoint answers', () => {});\ntest('AC-2: it is authorised', () => {});\n");
  commit(t.wt('api'));
  write(t.wt('docs'), 'docs/history.md', '# History\n');
  commit(t.wt('docs'));
  write(t.worktree, 'test/history.test.js', "test('AC-4: the history shows it', () => {});\n");
  commit(t.worktree);
  return t;
}
const selfcheck = (t) => t.job(ID, 'selfcheck');

test('every repository proves its own ACs in its own diff: the job passes, and a repository with no tests only warns', () => {
  const t = built();
  const res = selfcheck(t);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /selfcheck: ok/);
  assert.match(res.stdout, /selfcheck: warning: docs: AC-3 is not named in a test \(no tests detected there\); say how you proved it in build\.md/);
});

test('naming the AC in build.md settles the warning of a repository without tests', () => {
  const t = built();
  writeFileSync(join(t.jobDir, 'build.md'), 'STATUS: READY\n\n## Changes\n### docs\n- AC-3: proved by reading docs/history.md\n');
  const res = selfcheck(t);
  assert.equal(res.status, 0, res.stdout);
  assert.doesNotMatch(res.stdout, /AC-3/);
});

test('an AC of a repository that no test of that repository names is a warning naming the repository', () => {
  const t = built();
  write(t.wt('api'), 'test/detail.test.js', "test('AC-1: the endpoint answers', () => {});\n");
  commit(t.wt('api'), 'drop AC-2');
  const res = selfcheck(t);
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /selfcheck: warning: api: AC-2 has no test/);
  assert.doesNotMatch(res.stdout, /selfcheck: warning: (docs|tienda-web): AC-\d+ has no test/);
});

test('a test of another repository does not prove an AC of this one', () => {
  const t = built();
  write(t.worktree, 'test/history.test.js', "test('AC-4: the history shows it', () => {});\ntest('AC-1: not mine', () => {});\n");
  write(t.wt('api'), 'test/detail.test.js', "test('AC-2: it is authorised', () => {});\n");
  commit(t.worktree);
  commit(t.wt('api'), 'only AC-2');
  const res = selfcheck(t);
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /selfcheck: warning: api: AC-1 has no test/);
});

test('uncommitted files in a related worktree are a problem naming the repository', () => {
  const t = built();
  write(t.wt('docs'), 'draft.md', 'wip\n');
  const res = selfcheck(t);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /selfcheck: docs: uncommitted: draft\.md/);
});

test('a protected test of the repository\'s own factory changed is a problem; a repository without a factory has none', () => {
  const t = built();
  write(t.wt('api'), 'test/guarded.test.js', '// changed\n');
  write(t.wt('docs'), 'test/guarded.test.js', '// not protected there\n');
  commit(t.wt('api'));
  commit(t.wt('docs'));
  const res = selfcheck(t);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /selfcheck: api: protected test changed \(the gate fails the round\): M test\/guarded\.test\.js/);
  assert.doesNotMatch(res.stdout, /docs: protected/);
});

test('a merged repository is left out', () => {
  const t = built();
  write(t.wt('api'), 'test/detail.test.js', "test('AC-1', () => {});\n");
  commit(t.wt('api'));
  t.patch((j) => { j.repos.find((r) => r.name === 'api').merged = true; });
  const res = selfcheck(t);
  assert.equal(res.status, 0, res.stdout);
});

test('plan.md stays with the main repository: a missing plan.md is one warning, not one per repository', () => {
  const t = built();
  writeFileSync(join(t.jobDir, 'plan.md'), '# Plan\n');
  const res = selfcheck(t);
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.equal(res.stdout.split('\n').filter((l) => /plan\.md lacks/.test(l)).length, 1);
  assert.doesNotMatch(res.stdout, new RegExp(`${MAIN}: plan`));
});

// --- verification methods: each repository applies the rules to its own diff and its own ACs ---------------------------------

test('a [demo] or [inspect] AC of a repository needs no test there', () => {
  const t = built({ spec: SPEC.replace('- AC-2: it is authorised.', '- AC-2 [inspect]: it is documented.').replace('- AC-4: the history shows it.', '- AC-4 [demo]: the history looks right.') });
  write(t.wt('api'), 'test/detail.test.js', "test('AC-1: the endpoint answers', () => {});\n");
  commit(t.wt('api'), 'only AC-1');
  write(t.worktree, 'test/history.test.js', "test('unrelated', () => {});\n");
  commit(t.worktree, 'no AC-4 test');
  const res = selfcheck(t);
  assert.equal(res.status, 0, res.stdout + res.stderr);
});

test('a repository that changes behavior files with only [demo] ACs warns, naming the repository', () => {
  const t = built({ spec: SPEC.replace('- AC-4: the history shows it.', '- AC-4 [demo]: the history looks right.') });
  write(t.worktree, 'src/history.js', 'export {};\n');
  commit(t.worktree, 'code');
  const res = selfcheck(t);
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, new RegExp(`selfcheck: warning: ${MAIN}: the branch changes behavior files \\(src/history\\.js\\) but no criterion is \\[test\\]`));
  assert.doesNotMatch(res.stdout, /selfcheck: warning: api:/);
});

test('an unknown tag in the spec is not a finding: the criterion is a test one', () => {
  const t = built({ spec: SPEC.replace('- AC-3: the page exists.', '- AC-3 [WIP]: the page exists.') });
  const res = selfcheck(t);
  assert.equal(res.status, 0, res.stdout);
  assert.doesNotMatch(res.stdout, /verification method/);
});
