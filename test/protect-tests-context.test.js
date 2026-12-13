// The builder hook refuses writes in a context worktree of a related repository (<main>/.worktrees/context/<name>/<id>), whatever
// the stage and the session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONTEXT_REASON } from '../factory/lib/protect-tests.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const hook = join(repo, 'factory/bin/protect-tests');
const ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ID = '312-payment-history';

function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-protect-context-')));
  const root = join(dir, 'root');
  mkdirSync(join(root, 'factory/jobs', ID), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', repo: 'acme/tienda-web', protected_tests: [], related_repos: [{ repo: 'acme/docs', description: 'Docs' }] }));
  writeFileSync(join(root, 'factory/jobs', ID, 'job.json'), JSON.stringify({ id: ID, stage: 'build' }));
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  const worktree = join(root, '.worktrees', ID);
  git(root, 'worktree', 'add', '-q', worktree, '-b', `factory/${ID}`, 'HEAD');
  const docs = join(dir, 'docs');
  mkdirSync(docs);
  writeFileSync(join(docs, 'README.md'), '# docs\n');
  git(docs, 'init', '-q', '-b', 'main');
  git(docs, 'add', '.');
  git(docs, 'commit', '-q', '-m', 'init');
  writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify({ related_checkouts: { 'acme/docs': { path: docs } } }));
  const ctx = join(root, '.worktrees/context/docs', ID);
  mkdirSync(join(ctx, '..'), { recursive: true });
  git(docs, 'worktree', 'add', '-q', '--detach', ctx, 'HEAD');
  const call = (file_path, cwd) => spawnSync('sh', [hook], {
    cwd, input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path }, cwd }), encoding: 'utf8',
    env: { ...process.env, ...ENV, FACTORY_ROOT: undefined, CLAUDE_PROJECT_DIR: root },
  });
  return { root, worktree, ctx, call };
}

test('AC-4: a write in the context worktree is refused with the read-only reason, even from the builder of that same job', () => {
  const t = setup();
  const res = t.call(join(t.ctx, 'README.md'), t.worktree);
  assert.equal(res.status, 2, res.stderr);
  assert.match(res.stderr, /read-only/);
  assert.equal(res.stderr.trim(), CONTEXT_REASON);
  assert.equal(t.call(join(t.ctx, 'new/file.md'), t.worktree).status, 2);
  assert.equal(t.call(join(t.ctx, 'README.md'), t.ctx).status, 2, 'also from a session inside the context worktree');
});

test('the job worktree itself stays writable', () => {
  const t = setup();
  assert.equal(t.call(join(t.worktree, 'src/a.js'), t.worktree).status, 0);
});
