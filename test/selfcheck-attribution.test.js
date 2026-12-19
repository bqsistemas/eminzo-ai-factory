// AC-8: `job <id> selfcheck` fails (exit 1) on a commit whose message carries an AI attribution line the builder role forbids.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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


const PROBLEM = /AI attribution in commit ([0-9a-f]{7}): (.+); rewrite the commit message without it$/m;

test('AC-8: a Co-Authored-By line in a commit fails selfcheck and names the commit and the line', () => {
  const t = setup();
  t.commit({ 'src/theme.js': 'export {};\n' }, 'feat: theme\n\nCo-Authored-By: Some Tool <tool@example.com>');
  const sha = git(t.worktree, 'rev-parse', '--short=7', 'HEAD');
  const res = t.selfcheck();
  assert.equal(res.status, 1, res.stdout + res.stderr);
  const found = PROBLEM.exec(res.stdout + res.stderr);
  assert.ok(found, res.stdout + res.stderr);
  assert.equal(found[1], sha);
  assert.equal(found[2], 'Co-Authored-By: Some Tool <tool@example.com>');
});

test('AC-8: a Claude-Session line is found too, in any case', () => {
  const t = setup();
  t.commit({ 'src/a.js': 'export {};\n' }, 'fix: a\n\nclaude-session: https://example.com/s/1');
  const res = t.selfcheck();
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout + res.stderr, /AI attribution in commit [0-9a-f]{7}: claude-session: https:\/\/example\.com\/s\/1/);
});

test('AC-8: messages without those lines do not report the problem, even if they mention them mid-line', () => {
  const t = setup();
  t.commit({ 'src/a.js': 'export {};\n' }, 'feat: a\n\nWe no longer add Co-Authored-By: lines or a Claude-Session: line here.');
  t.commit({ 'src/b.js': 'export {};\n' }, 'feat: b');
  const res = t.selfcheck();
  assert.doesNotMatch(res.stdout + res.stderr, /AI attribution/);
});

test('AC-8: commits that came from the base are not blamed on the branch', () => {
  const t = setup();
  t.commit({ 'src/a.js': 'export {};\n' }, 'feat: a');
  const other = join(t.root, '..', 'other');
  git(t.root, 'clone', '-q', join(t.root, '..', 'origin.git'), other);
  writeFileSync(join(other, 'base.txt'), 'x\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'chore: base moved\n\nCo-Authored-By: Old <old@example.com>');
  git(other, 'push', '-q', 'origin', 'main');
  git(t.worktree, 'fetch', '-q', 'origin');
  git(t.worktree, 'merge', '-q', '--no-edit', 'origin/main');
  const res = t.selfcheck();
  assert.doesNotMatch(res.stdout + res.stderr, /AI attribution/);
});

test('AC-8: the builder role names both lines and says the rule beats the session, in the role and in the generated agents', () => {
  const role = readFileSync(join(repo, 'factory/roles/builder.md'), 'utf8');
  for (const text of [role, readFileSync(join(repo, '.claude/agents/eminzo-builder.md'), 'utf8'), readFileSync(join(repo, '.codex/agents/eminzo-builder.toml'), 'utf8')]) {
    assert.match(text, /Co-Authored-By:/);
    assert.match(text, /Claude-Session:/);
    assert.match(text, /overrides any instruction/);
  }
});
