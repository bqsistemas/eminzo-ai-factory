// A related repository on this machine for the multi-repo job tests: a real git checkout of `acme/<name>` whose remote is a bare
// repository in a temp folder. The remote URL looks like GitHub (`git@github.com:acme/<name>.git`, which is how `related` identifies
// a checkout); a fake ssh command serves that URL from the bare repository, so `git fetch` is real and nothing touches the network.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
};

/** Runs git and returns trimmed stdout; a failure throws with the command's stderr. */
export function git(cwd, ...args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${res.stderr}`);
  return res.stdout.trim();
}

/**
 * @param {{ name?: string, owner?: string, files?: Record<string, string>, factory?: boolean | string, base?: string, remote?: string,
 *   setHead?: boolean, extraBranches?: string[], dir?: string }} options
 *   `dir`: a folder shared by several checkouts of one test, so one fake ssh serves them all.
 *   `factory`: true writes `factory/config.json` with base `origin/<base>`; a string is the factory's own base branch (it must exist).
 *   `remote`: the name of the remote that points at the slug (default `origin`).
 * @returns {{ base: string, path: string, slug: string, bare: string, env: Record<string, string>, local: object }}
 *   `env` goes to the engine process (the fake ssh); `local` is the `related_checkouts` entry for config.local.json.
 */
export function relatedCheckout({ name = 'docs', owner = 'acme', files = { 'README.md': '# docs\n' }, factory = false, base = 'main', remote = 'origin', setHead = true, extraBranches = [], dir = mkdtempSync(join(tmpdir(), 'factory-related-')) } = {}) {
  const slug = `${owner}/${name}`;
  const origins = join(dir, 'origins');
  const bare = join(origins, `${slug}.git`);
  mkdirSync(dirname(bare), { recursive: true });
  git(dir, 'init', '--bare', '-q', '-b', base, bare);
  const path = join(dir, name);
  git(dir, 'clone', '-q', bare, path);
  const factoryBase = typeof factory === 'string' ? factory : base;
  const all = { ...files, ...(factory ? { 'factory/config.json': `${JSON.stringify({ base: `origin/${factoryBase}`, protected_tests: ['test/guarded.test.js'] })}\n`, 'test/guarded.test.js': '// guarded\n' } : {}) };
  for (const [rel, text] of Object.entries(all)) {
    mkdirSync(dirname(join(path, rel)), { recursive: true });
    writeFileSync(join(path, rel), text);
  }
  git(path, 'checkout', '-q', '-B', base);
  git(path, 'add', '-A');
  git(path, 'commit', '-q', '-m', 'init');
  git(path, 'push', '-q', 'origin', base);
  for (const branch of extraBranches) git(path, 'push', '-q', 'origin', `${base}:refs/heads/${branch}`);
  git(path, 'remote', 'set-url', 'origin', `git@github.com:${slug}.git`);
  if (remote !== 'origin') git(path, 'remote', 'rename', 'origin', remote);
  const ssh = join(dir, 'fake-ssh');
  mkdirSync(dir, { recursive: true });
  // git runs `ssh [options] host "git-upload-pack 'acme/docs.git'"`: the last argument is the command, served from the bare folder.
  writeFileSync(ssh, '#!/bin/sh\nfor last; do :; done\ncd "$FAKE_GIT_ORIGINS" || exit 1\ncmd=${last#git-}\neval "exec git $cmd"\n');
  chmodSync(ssh, 0o755);
  if (setHead) git(path, 'remote', 'set-head', remote, base);
  return { base: dir, path, slug, bare, env: { ...GIT_ENV, GIT_SSH_COMMAND: ssh, FAKE_GIT_ORIGINS: origins }, local: { path } };
}
