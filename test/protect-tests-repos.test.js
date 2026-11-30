// The builder hook for a multi-repository job: the worktrees of the other repositories (<main>/.worktrees/repos/<name>/<id>) are
// open for edits only for the job that lists them, while it builds. The related checkouts themselves stay locked, and each
// repository's own protected tests still apply.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const hook = join(repo, 'factory/bin/protect-tests');
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
};
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV }, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ID = '312-payment-history';

/** A main repository with its job worktree, two related checkouts (api has a factory with a protected test, docs has none) and a job. */
function setup({ stage = 'build', repos } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'factory-protect-repos-')));
  const root = join(dir, 'root');
  mkdirSync(join(root, 'factory/jobs', ID), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'factory/config.json'), JSON.stringify({ base: 'origin/main', repo: 'acme/tienda-web', protected_tests: [], related_repos: [{ repo: 'acme/api', description: 'API' }, { repo: 'acme/docs', description: 'Docs' }] }));
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  const worktree = join(root, '.worktrees', ID);
  git(root, 'worktree', 'add', '-q', worktree, '-b', `factory/${ID}`, 'HEAD');
  const mk = (name, factory) => {
    const path = join(dir, name);
    mkdirSync(join(path, 'src'), { recursive: true });
    writeFileSync(join(path, 'src/a.js'), '// a\n');
    if (factory) { mkdirSync(join(path, 'factory'), { recursive: true }); writeFileSync(join(path, 'factory/config.json'), JSON.stringify({ base: 'origin/main', protected_tests: ['test/guarded.test.js'] })); }
    git(path, 'init', '-q', '-b', 'main');
    git(path, 'add', '.');
    git(path, 'commit', '-q', '-m', 'init');
    return path;
  };
  const api = mk('api', true);
  const docs = mk('docs', false);
  writeFileSync(join(root, 'factory/config.local.json'), JSON.stringify({ related_checkouts: { 'acme/api': { path: api }, 'acme/docs': { path: docs } } }));
  const wt = (name, checkout) => {
    const path = join(root, '.worktrees/repos', name, ID);
    mkdirSync(join(path, '..'), { recursive: true });
    git(checkout, 'worktree', 'add', '-q', '-b', `factory/${ID}`, path, 'HEAD');
    return path;
  };
  const api_wt = wt('api', api);
  const docs_wt = wt('docs', docs);
  const listed = repos ?? [{ name: 'api', role: 'provides' }, { name: 'docs', role: 'consumes' }, { name: 'tienda-web', main: true }];
  const job = (patch = {}) => writeFileSync(join(root, 'factory/jobs', ID, 'job.json'), JSON.stringify({ id: ID, stage, repos: listed, ...patch }));
  job();
  const call = (file_path, { cwd = worktree, env = {} } = {}) => spawnSync('sh', [hook], {
    cwd, input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path }, cwd }), encoding: 'utf8',
    env: { ...process.env, ...GIT_ENV, FACTORY_ROOT: undefined, CLAUDE_PROJECT_DIR: root, ...env },
  });
  return { dir, root, worktree, api, docs, api_wt, docs_wt, job, call };
}

test('a repository worktree of the job is open for edits while the job builds', () => {
  const t = setup();
  for (const [file, label] of [[join(t.api_wt, 'src/a.js'), 'api'], [join(t.docs_wt, 'new/dir/file.md'), 'docs']]) {
    const res = t.call(file);
    assert.equal(res.status, 0, `${label}: ${res.stderr}`);
    assert.equal(res.stderr, '', `${label}: no note about a missing config`);
  }
});

test('the related checkouts themselves stay locked', () => {
  const t = setup();
  for (const dir of [t.api, t.docs]) {
    const res = t.call(join(dir, 'src/a.js'));
    assert.equal(res.status, 2);
    assert.match(res.stderr, /related repositories are read-only for factory jobs/);
  }
});

test('the repository\'s own protected tests still apply in its worktree', () => {
  const t = setup();
  const res = t.call(join(t.api_wt, 'test/guarded.test.js'));
  assert.equal(res.status, 2);
  assert.match(res.stderr, /protected test; the gate fails the round/);
});

test('a worktree of a job that is not at build is denied, and says when it opens', () => {
  for (const stage of ['gate', 'review', 'approve', 'needs-human']) {
    const t = setup({ stage });
    const res = t.call(join(t.docs_wt, 'src/a.js'));
    assert.equal(res.status, 2, stage);
    assert.match(res.stderr, new RegExp(`docs is open for edits only for job ${ID} while it builds`));
  }
});

test('a repository that the job does not list, or that is merged, is denied', () => {
  const unlisted = setup({ repos: [{ name: 'api', role: 'provides' }, { name: 'tienda-web', main: true }] });
  assert.equal(unlisted.call(join(unlisted.docs_wt, 'src/a.js')).status, 2);
  assert.equal(unlisted.call(join(unlisted.api_wt, 'src/a.js')).status, 0);
  const merged = setup({ repos: [{ name: 'api', role: 'provides', merged: true }, { name: 'docs' }, { name: 'tienda-web', main: true }] });
  assert.equal(merged.call(join(merged.api_wt, 'src/a.js')).status, 2, 'a merged repository is frozen');
  assert.equal(merged.call(join(merged.docs_wt, 'src/a.js')).status, 0);
});

test('a session of another job cannot write in the worktrees of this one', () => {
  const t = setup();
  const other = join(t.root, '.worktrees', '999-other');
  git(t.root, 'worktree', 'add', '-q', other, '-b', 'factory/999-other', 'HEAD');
  const res = t.call(join(t.docs_wt, 'src/a.js'), { cwd: other });
  assert.equal(res.status, 2);
  assert.match(res.stderr, /open for edits only for job/);
});

test('a worktree whose job has no readable job.json is denied', () => {
  const t = setup();
  writeFileSync(join(t.root, 'factory/jobs', ID, 'job.json'), '{ nope');
  assert.equal(t.call(join(t.docs_wt, 'src/a.js')).status, 2);
});

test('a job of one repository (no repos) opens nothing', () => {
  const t = setup();
  t.job({ repos: undefined });
  assert.equal(t.call(join(t.docs_wt, 'src/a.js')).status, 2);
});

test('the main repository\'s own worktree is not affected', () => {
  const t = setup();
  assert.equal(t.call(join(t.worktree, 'src/app.js')).status, 0);
  assert.equal(t.call(join(t.root, 'src/app.js')).status, 2, 'main checkout rule intact');
});

test('without CLAUDE_PROJECT_DIR a session inside a related worktree still locks the other related checkouts', () => {
  const t = setup();
  const noEnv = { cwd: t.api_wt, env: { CLAUDE_PROJECT_DIR: undefined } };
  const res = t.call(join(t.docs, 'src/a.js'), noEnv);
  assert.equal(res.status, 2, res.stderr);
  assert.match(res.stderr, /related repositories are read-only/);
  assert.equal(t.call(join(t.docs_wt, 'src/a.js'), noEnv).status, 0, 'a listed worktree of this job stays open');
});
