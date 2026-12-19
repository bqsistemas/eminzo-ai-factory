// `job <id> selfcheck` (factory/bin/selfcheck): the builder's deterministic check before STATUS: READY.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jobTestCounts, sumTestCounts, testCounts } from '../factory/lib/selfcheck.js';
import { tempDir } from './helpers/tmp.js';
import { isolatedHomeEnv } from './helpers/temp-home.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const ID = '001-dark-mode';
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const SPEC = '# Spec: dark mode\n\n## Acceptance criteria\n- AC-1: toggles the theme\n- AC-2: remembers the choice\n';
const INTAKE = 'ACCEPT\n\n# Intake\n\n## Scope\n- AC-1: toggles the theme\n- AC-2: remembers the choice\n\n## Notes\n- AC-9: not part of the scope\n';
const PLAN = '# Plan\n\n## Files that change\n- src/theme.js\n\n## Order of work\n1. test\n\n## Risks\nnone\n\n## Proof\n- AC-1: test/theme.test.js\n';
const MAP = '# Project\n\n## Module map\n- `src/`: the app\n\n## Conventions\nnone\n';

/** A main checkout with a bare origin, protected test, a project.md and a job worktree on its own branch. */
function setup({ config = {}, lane, spec = SPEC, intake = INTAKE, map = MAP, plan = PLAN } = {}) {
  const dir = tempDir('factory-selfcheck-');
  const origin = join(dir, 'origin.git');
  const root = join(dir, 'root');
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  mkdirSync(join(root, 'factory'), { recursive: true });
  mkdirSync(join(root, 'test'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, '.gitignore'), 'factory/jobs/\nfactory/board.json\n.worktrees/\n');
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', protected_tests: ['test/guarded.test.js'], ...config }));
  writeFileSync(join(root, 'factory/project.md'), map);
  writeFileSync(join(root, 'test/guarded.test.js'), '// guarded\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'remote', 'add', 'origin', origin);
  git(root, 'push', '-q', 'origin', 'main');
  git(root, 'fetch', '-q', 'origin');
  const worktree = join(root, '.worktrees', ID);
  git(root, 'worktree', 'add', '-q', worktree, '-b', `factory/${ID}`, 'origin/main');
  const jobDir = join(root, 'factory/jobs', ID);
  mkdirSync(jobDir, { recursive: true });
  writeFileSync(join(jobDir, 'job.json'), JSON.stringify({ id: ID, branch: `factory/${ID}`, worktree, stage: 'build', round: 1, ...(lane ? { lane } : {}) }));
  writeFileSync(join(jobDir, 'spec.md'), spec);
  writeFileSync(join(jobDir, 'intake.md'), intake);
  if (plan !== null) writeFileSync(join(jobDir, 'plan.md'), plan);
  const env = { ...process.env, ...isolatedHomeEnv(), ...GIT_ENV, FACTORY_ROOT: root };
  delete env.NODE_TEST_CONTEXT;
  env.EMINZO_INDEX_PATH = 'off'; // the child runs without the test-runner marker: keep it off the real ~/.eminzo
  env.EMINZO_CHECKS_LOCK = 'off'; // and off the real checks slot
  const commit = (files, message = 'feat: work') => {
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(worktree, rel)), { recursive: true });
      writeFileSync(join(worktree, rel), text);
    }
    git(worktree, 'add', '-A');
    git(worktree, 'commit', '-q', '-m', message);
  };
  const selfcheck = (bin = 'factory/bin/selfcheck') => spawnSync('sh', [join(repo, bin), ID], { cwd: root, env, encoding: 'utf8' });
  return { root, worktree, jobDir, env, commit, selfcheck };
}

const BOTH = "test('AC-1: toggles', () => {});\ntest('AC-2: remembers', () => {});\n";

test('AC-4: with everything in order selfcheck exits 0 and prints "selfcheck: ok"', () => {
  const t = setup();
  t.commit({ 'src/theme.js': 'export {};\n', 'test/theme.test.js': BOTH });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(res.stdout.trim(), 'selfcheck: ok');
});

test('AC-2: selfcheck warns (exit 0) and names the AC-n that has no test', () => {
  const t = setup();
  t.commit({ 'src/theme.js': 'export {};\n', 'test/theme.test.js': "test('AC-1: toggles', () => {});\n" });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-2/);
  assert.doesNotMatch(res.stdout, /AC-1\b/);
  assert.match(res.stdout, /selfcheck: ok$/m);
});

test('AC-2: a test file the branch did not touch does not count, and neither does a non-test file', () => {
  const t = setup();
  t.commit({ 'src/theme.js': '// AC-1 AC-2\n', 'test/theme.test.js': "test('AC-1: toggles', () => {});\n" });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-2/);
});

test('AC-3: selfcheck exits 1 when a protected test was modified, and names it', () => {
  const t = setup();
  t.commit({ 'test/theme.test.js': BOTH, 'test/guarded.test.js': '// weakened\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 1);
  assert.match(res.stdout, /test\/guarded\.test\.js/);
  assert.match(res.stdout, /protected/i);
});

test('a Module map that misses a new module is a warning, like the gate: it never changes the exit code', () => {
  const t = setup();
  t.commit({ 'lib/newmod.js': 'export {};\n', 'test/theme.test.js': BOTH });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /^selfcheck: warning: Module map in factory\/project\.md does not mention: lib\/newmod\.js/m);
  assert.match(res.stdout, /selfcheck: ok$/m);
  t.commit({ 'factory/project.md': MAP.replace('- `src/`: the app', '- `src/`: the app\n- `lib/`: helpers') }, 'docs: map');
  assert.equal(t.selfcheck().stdout.trim(), 'selfcheck: ok');
});

test('uncommitted changes in the worktree fail selfcheck', () => {
  const t = setup();
  t.commit({ 'test/theme.test.js': BOTH });
  writeFileSync(join(t.worktree, 'stray.txt'), 'x\n');
  const res = t.selfcheck();
  assert.equal(res.status, 1);
  assert.match(res.stdout, /uncommitted/i);
  assert.match(res.stdout, /stray\.txt/);
});

test('lane xs reads its ACs from intake.md ## Scope only', () => {
  const t = setup({ lane: 'xs' });
  t.commit({ 'test/theme.test.js': "test('AC-1: toggles', () => {});\n" });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-2/);
  assert.doesNotMatch(res.stdout, /AC-9/);
});

test('selfcheck.ac_pattern adapts the match to other test styles (Python def test_ac_1)', () => {
  const t = setup({ config: { selfcheck: { ac_pattern: '(?:AC-|test_ac_)\\d+' } } });
  t.commit({ 'tests/test_theme.py': 'def test_ac_1():\n    pass\n' });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-2/);
  t.commit({ 'tests/test_more.py': 'def test_ac_2():\n    pass\n' });
  assert.equal(t.selfcheck().status, 0);
});

test('an invalid selfcheck.ac_pattern is a warning, not a crash', () => {
  const t = setup({ config: { selfcheck: { ac_pattern: '(' } } });
  t.commit({ 'test/theme.test.js': BOTH });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /ac_pattern/);
});

test('one spec line can define several ACs (AC-1, AC-2 and AC-1..AC-3) and one test line can cover several', () => {
  const t = setup({ spec: '# Spec: x\n\n- AC-1, AC-2: the pair\n- AC-3..AC-5: the range\n- `AC-7`: later\n' });
  t.commit({ 'test/a.test.js': "test('AC-1 and AC-2: pair', () => {});\ntest('AC-3..AC-4: range', () => {});\n" });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-5 has no test/);
  assert.match(res.stdout, /AC-7 has no test/);
  assert.doesNotMatch(res.stdout, /AC-[1-4] has no test/);
  t.commit({ 'test/b.test.js': "test('AC-5, AC-7', () => {});\n" });
  assert.equal(t.selfcheck().status, 0);
});

test('an existing test extended with the criterion named only in an added comment line counts as coverage', () => {
  const t = setup({ spec: '# Spec: x\n\n## Acceptance criteria\n- AC-2: remembers the choice\n' });
  writeFileSync(join(t.root, 'test/theme.test.js'), "test('AC-1: toggles', () => {});\n");
  git(t.root, 'add', '.');
  git(t.root, 'commit', '-q', '-m', 'test: existing');
  git(t.root, 'push', '-q', 'origin', 'main');
  git(t.root, 'fetch', '-q', 'origin');
  git(t.worktree, 'merge', '-q', 'origin/main');
  t.commit({ 'test/theme.test.js': "test('AC-1: toggles', () => {});\n// AC-2: the choice is remembered\nassert.ok(true);\n" });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.doesNotMatch(res.stdout, /has no test/);
});

test('an added line that looks like a diff header, and a test path with spaces, are read as content', () => {
  const t = setup();
  t.commit({ 'test/my theme.test.js': "// AC-1\n++ AC-2\n" });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.equal(res.stdout.trim(), 'selfcheck: ok');
});

test('selfcheck.ac_pattern must be a non-empty string: otherwise the default is used', () => {
  for (const bad of ['', 5, null]) {
    const t = setup({ config: { selfcheck: { ac_pattern: bad } } });
    t.commit({ 'test/theme.test.js': "test('AC-1: toggles', () => {});\n" });
    const res = t.selfcheck();
    assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
    assert.match(res.stdout, /AC-2 has no test/);
    assert.match(res.stdout, /selfcheck: warning: factory\/config\.json selfcheck\.ac_pattern must be a non-empty string/);
  }
});

test('a very long test line is cut before the pattern runs, so a reference past the cap is not seen', () => {
  const t = setup();
  t.commit({ 'test/theme.test.js': `${'x'.repeat(2500)} AC-1 AC-2\n` });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /AC-1 has no test/);
});

test('P2 AC-1: selfcheck warns (exit 0) without plan.md', () => {
  const t = setup({ plan: null });
  t.commit({ 'test/theme.test.js': BOTH });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /plan\.md is missing/);
});

test('P2: selfcheck warns and names each of the four headings plan.md lacks', () => {
  const t = setup({ plan: PLAN.replace('## Risks\nnone\n\n', '').replace('## Order of work', '### Order of work') });
  t.commit({ 'test/theme.test.js': BOTH });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /plan\.md lacks the headings: ## Order of work, ## Risks/);
  assert.doesNotMatch(res.stdout, /Files that change|Proof/);
});

test('P2: a plan.md over 30 lines is a warning, not a failure', () => {
  const t = setup({ plan: `${PLAN}${'- more\n'.repeat(30)}` });
  t.commit({ 'test/theme.test.js': BOTH });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /^selfcheck: warning: plan\.md has 43 lines \(the limit is 30\)/m);
  assert.match(res.stdout, /selfcheck: ok$/m);
});

test('P2: a heading inside a code fence does not count as a plan.md heading', () => {
  const t = setup({ plan: '## Files that change\n## Order of work\n## Risks\n```\n## Proof\n```\n' });
  t.commit({ 'test/theme.test.js': BOTH });
  const res = t.selfcheck();
  assert.equal(res.status, 0, res.stdout);
  assert.match(res.stdout, /selfcheck: warning: /);
  assert.match(res.stdout, /plan\.md lacks the heading: ## Proof/);
});

test('testCounts: test files added and changed and the lines they add; deleted ones and code do not count', () => {
  const entries = [
    { path: 'test/a.test.js', status: 'A', added: 3 }, { path: 'test/b.test.js', status: 'M', added: 1 }, { path: 'pkg/foo_test.go', status: 'A', added: 2 },
    { path: 'test/gone.test.js', status: 'D', added: 0 }, { path: 'src/a.js', status: 'A', added: 40 }, { path: 'test/img.test.js', status: 'M', added: 0, binary: true },
  ];
  assert.deepEqual(testCounts(entries), { files_added: 2, files_changed: 2, lines_added: 6 });
  assert.deepEqual(testCounts([]), { files_added: 0, files_changed: 0, lines_added: 0 });
});

test('jobTestCounts reads a real branch: a test added, one changed, one deleted and a non-test file', () => {
  const t = setup();
  const job = { worktree: t.worktree };
  t.commit({ 'src/a.js': 'export {};\nexport {};\n', 'test/new.test.js': 'a\nb\n', 'test/guarded.test.js': '// guarded\nmore\n' });
  assert.deepEqual(jobTestCounts({ base: 'origin/main' }, job), { files_added: 1, files_changed: 1, lines_added: 3 });
  git(t.worktree, 'rm', '-q', 'test/guarded.test.js');
  git(t.worktree, 'commit', '-q', '-m', 'chore: drop');
  assert.deepEqual(jobTestCounts({ base: 'origin/main' }, job), { files_added: 1, files_changed: 0, lines_added: 2 });
  assert.equal(jobTestCounts({ base: 'origin/nope' }, job), null, 'git cannot say: no count, no throw');
});

test('sumTestCounts: the total of several repositories next to each one', () => {
  const total = sumTestCounts({ api: { files_added: 1, files_changed: 0, lines_added: 10 }, web: { files_added: 2, files_changed: 3, lines_added: 5 } });
  assert.deepEqual(total, { files_added: 3, files_changed: 3, lines_added: 15, repos: { api: { files_added: 1, files_changed: 0, lines_added: 10 }, web: { files_added: 2, files_changed: 3, lines_added: 5 } } });
});
