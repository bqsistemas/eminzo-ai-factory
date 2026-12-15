// AC-1: `eminzo pin` goes to the branch of `base` in the checkout's factory/config.json, not to the default branch of GitHub.
// The fixture: origin has `main` (the default) and `dev`, each with its own factory/config.json "engine".
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repo, 'cli/bin/eminzo.js');
const version = JSON.parse(readFileSync(join(repo, 'cli/package.json'), 'utf8')).version;
const minor = `${version.split('.').slice(0, 2).join('.')}.x`;
const URL_ = 'https://github.com/acme/shop';
const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.com',
};
const config = (engine, base) => `${JSON.stringify({ engine, repo: URL_, ...(base ? { base } : {}), concurrency: 3 }, null, 2)}\n`;
let dist;

before(async () => {
  const { build } = await import('../cli/build.mjs');
  dist = join(mkdtempSync(join(tmpdir(), 'eminzo-pin-base-dist-')), 'dist');
  build({ out: dist });
});

/** origin: main (engine 0.0.1) and dev (engine 0.0.2); the checkout is on main with `local` as its factory/config.json (null: none). */
function setup({ local }) {
  const dir = mkdtempSync(join(tmpdir(), 'eminzo-pin-base-'));
  const origin = join(dir, 'origin.git');
  const root = join(dir, 'shop');
  const env = { ...process.env, ...GIT_ENV, HOME: join(dir, 'home'), EMINZO_DIST: dist };
  delete env.EMINZO_ENGINE;
  delete env.FACTORY_ROOT;
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  mkdirSync(join(root, 'factory'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  writeFileSync(join(root, 'README.md'), '# shop\n');
  writeFileSync(join(root, 'factory/config.json'), config('0.0.1', 'origin/main'));
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'config', `url.${origin}.insteadOf`, URL_);
  git(root, 'remote', 'add', 'origin', URL_);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'remote', 'set-head', 'origin', 'main');
  git(root, 'switch', '-q', '-c', 'dev');
  writeFileSync(join(root, 'factory/config.json'), config('0.0.2', 'origin/dev'));
  git(root, 'commit', '-q', '-am', 'dev');
  git(root, 'push', '-q', 'origin', 'dev');
  git(root, 'switch', '-q', 'main');
  if (local === null) rmSync(join(root, 'factory/config.json'));
  else writeFileSync(join(root, 'factory/config.json'), local);
  const log = join(dir, 'gh.log');
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
case "$1 $2" in
  "auth status") exit 0 ;;
  "pr create") echo "${URL_}/pull/9" ;;
  "repo view") if [ "$4" = "defaultBranchRef" ] && [ "$6" = ".defaultBranchRef.name" ]; then echo main; else echo "Unknown JSON field: $4" >&2; exit 1; fi ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const run = (args = []) => spawnSync(process.execPath, [bin, 'pin', ...args], { cwd: root, env: { ...env, FACTORY_GH: gh }, encoding: 'utf8' });
  return { root, origin, git, run, ghLog: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') };
}

test('AC-1: with base origin/dev the commit sits on origin/dev, previous is its engine and the PR goes to dev', () => {
  const t = setup({ local: config('0.0.1', 'origin/dev') });
  const res = t.run([minor, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const out = JSON.parse(res.stdout);
  assert.equal(out.previous, '0.0.2');
  assert.equal(out.range, minor);
  const branch = out.branch;
  assert.equal(t.git(t.origin, 'rev-parse', `${branch}^`), t.git(t.origin, 'rev-parse', 'dev'), 'the parent is the tip of origin/dev');
  assert.deepEqual(t.git(t.origin, 'diff', '--name-only', 'dev', branch).split('\n'), ['factory/config.json']);
  assert.equal(JSON.parse(t.git(t.origin, 'show', `${branch}:factory/config.json`)).base, 'origin/dev');
  assert.match(t.ghLog(), new RegExp(`^pr create --repo acme/shop --base dev --head ${branch.replace(/\./g, '\\.')} `, 'm'));
});

test('AC-1: the plain output says to pull the base branch', () => {
  const t = setup({ local: config('0.0.1', 'origin/dev') });
  const res = t.run([minor]);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(res.stdout, /then pull dev\./);
});

test('AC-1: with no local config the same command still uses the default branch', () => {
  const t = setup({ local: null });
  const res = t.run([minor, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const out = JSON.parse(res.stdout);
  assert.equal(out.previous, '0.0.1');
  assert.equal(t.git(t.origin, 'rev-parse', `${out.branch}^`), t.git(t.origin, 'rev-parse', 'main'));
  assert.match(t.ghLog(), /pr create --repo acme\/shop --base main /);
});

test('AC-1: a config whose base is not usable is refused with the reason and nothing is pushed', () => {
  for (const [local, reason] of [
    [config('0.0.1', 'upstream/dev'), /only origin is supported/],
    [config('0.0.1', 'origin/-x'), /cannot be passed safely/],
    [config('0.0.1', 'origin/a..b'), /cannot be passed safely/],
    [config('0.0.1', 'dev'), /must be "<remote>\/<branch>"/],
    [config('0.0.1', null), /must be "<remote>\/<branch>"/],
  ]) {
    const t = setup({ local });
    const res = t.run([minor]);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, reason);
    assert.equal(t.git(t.origin, 'branch', '--list', 'chore/*'), '');
    assert.equal(t.ghLog().includes('pr create'), false);
  }
});

test('AC-1: without origin/HEAD and without a local config, the default branch comes from gh repo view --json defaultBranchRef', () => {
  const t = setup({ local: null });
  t.git(t.root, 'remote', 'set-head', 'origin', '-d');
  const res = t.run([minor, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(t.ghLog(), /^repo view --json defaultBranchRef -q \.defaultBranchRef\.name$/m);
  assert.match(t.ghLog(), /pr create --repo acme\/shop --base main /);
});
