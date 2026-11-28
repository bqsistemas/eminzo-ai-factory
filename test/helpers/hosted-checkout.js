// A related repository on this machine for the hosted-job tests: a real git checkout of `acme/<name>` whose origin is a bare
// repository in a temp folder. The checkout's origin URL looks like GitHub (`git@github.com:acme/<name>.git`, which is what
// `related` identifies a checkout by); a fake ssh command serves that URL from the bare repository, so `git fetch origin` is real
// and nothing touches the network.
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};

/** Runs git and returns trimmed stdout; a failure throws with the command's stderr. */
export function git(cwd, ...args) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } });
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${res.stderr}`);
  return res.stdout.trim();
}

/**
 * @param {{ name?: string, owner?: string, files?: Record<string, string>, factory?: boolean, setHead?: boolean, base?: string }} options
 * @returns {{ base: string, path: string, slug: string, bare: string, env: Record<string, string>, local: object }}
 *   `env` goes to the engine process (the fake ssh); `local` is the `related_checkouts` entry for config.local.json.
 */
export function relatedCheckout({ name = 'docs', owner = 'acme', files = { 'README.md': '# docs\n' }, factory = false, setHead = true, base = 'main' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-related-'));
  const slug = `${owner}/${name}`;
  const origins = join(dir, 'origins');
  const bare = join(origins, `${slug}.git`);
  mkdirSync(dirname(bare), { recursive: true });
  git(dir, 'init', '--bare', '-q', '-b', base, bare);
  const path = join(dir, name);
  git(dir, 'clone', '-q', bare, path);
  const all = { ...files, ...(factory ? { 'factory/config.json': '{}\n' } : {}) };
  for (const [rel, text] of Object.entries(all)) {
    mkdirSync(dirname(join(path, rel)), { recursive: true });
    writeFileSync(join(path, rel), text);
  }
  git(path, 'checkout', '-q', '-B', base);
  git(path, 'add', '-A');
  git(path, 'commit', '-q', '-m', 'init');
  git(path, 'push', '-q', 'origin', base);
  git(path, 'remote', 'set-url', 'origin', `git@github.com:${slug}.git`);
  const ssh = join(dir, 'fake-ssh');
  // git runs `ssh [options] host "git-upload-pack 'acme/docs.git'"`: the last argument is the command, served from the bare folder.
  writeFileSync(ssh, '#!/bin/sh\nfor last; do :; done\ncd "$FAKE_GIT_ORIGINS" || exit 1\ncmd=${last#git-}\neval "exec git $cmd"\n');
  chmodSync(ssh, 0o755);
  if (setHead) git(path, 'remote', 'set-head', 'origin', base);
  return {
    base: dir, path, slug, bare,
    env: { ...GIT_ENV, GIT_SSH_COMMAND: ssh, FAKE_GIT_ORIGINS: origins },
    local: { path },
  };
}
