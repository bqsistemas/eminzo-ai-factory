// AC-2: `eminzo enable --base <remote>/<branch>` enables the factory from a branch that is not the default one. Each test uses a local bare origin that git reaches
// through `url.<bare>.insteadOf https://github.com/acme/shop`, and a fake gh that logs its calls.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { preflight } from '../cli/src/installer/preflight.js';
import { planInstall } from '../cli/src/installer/plan.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repo, 'cli/bin/eminzo.js');
const version = JSON.parse(readFileSync(join(repo, 'cli/package.json'), 'utf8')).version;
const minor = `${version.split('.').slice(0, 2).join('.')}.x`;
const URL_ = 'https://github.com/acme/shop';
let dist;

before(() => {
  dist = join(mkdtempSync(join(tmpdir(), 'eminzo-enable-dist-')), 'dist');
  build({ out: dist });
});

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.com',
};

function setup({ files = { 'package.json': '{"scripts":{"test":"node --test"}}\n', 'README.md': '# shop\n' } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'eminzo-enable-'));
  const origin = join(dir, 'origin.git');
  const root = join(dir, 'shop');
  const env = { ...process.env, ...GIT_ENV, HOME: join(dir, 'home'), EMINZO_DIST: dist };
  delete env.EMINZO_ENGINE;
  delete env.FACTORY_ROOT;
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin);
  mkdirSync(root);
  git(root, 'init', '-q', '-b', 'main');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'config', `url.${origin}.insteadOf`, URL_);
  git(root, 'remote', 'add', 'origin', URL_);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'remote', 'set-head', 'origin', 'main');
  git(root, 'switch', '-q', '-c', 'dev');
  writeFileSync(join(root, 'dev.txt'), 'dev only\n');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'dev work');
  git(root, 'push', '-q', 'origin', 'dev');
  git(root, 'switch', '-q', '-c', 'feature/other', 'main');

  const log = join(dir, 'gh.log');
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
case "$1 $2" in
  "auth status") exit 0 ;;
  "pr create") echo "${URL_}/pull/7" ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const run = (args = []) => spawnSync(process.execPath, [bin, 'enable', ...args], { cwd: root, env: { ...env, FACTORY_GH: gh }, encoding: 'utf8' });
  return { dir, root, origin, git, run, ghLog: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') };
}


test('AC-2: --base origin/dev from another branch starts from origin/dev, writes base "origin/dev" and opens the PR into dev', () => {
  const t = setup();
  const res = t.run(['--base', 'origin/dev', '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  const out = JSON.parse(res.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.base, 'dev');
  assert.equal(t.git(t.origin, 'merge-base', 'dev', 'chore/enable-factory'), t.git(t.origin, 'rev-parse', 'dev'), 'the branch leaves origin/dev');
  assert.equal(t.git(t.origin, 'rev-list', '--count', 'dev..chore/enable-factory'), '1');
  assert.equal(JSON.parse(t.git(t.origin, 'show', 'chore/enable-factory:factory/config.json')).base, 'origin/dev');
  assert.equal(t.git(t.origin, 'show', 'chore/enable-factory:dev.txt'), 'dev only', 'it is built on dev, not on main');
  assert.match(t.ghLog(), /pr create --repo acme\/shop --base dev --head chore\/enable-factory/);
  assert.match(t.ghLog(), /Pull `dev`\./);
  assert.doesNotMatch(t.ghLog(), /default branch/);
  assert.equal(t.git(t.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/other', 'back where it was');
  assert.equal(t.git(t.root, 'status', '--porcelain'), '');
});

test('AC-2: --base with --dry-run reports dev and writes nothing', () => {
  const t = setup();
  const res = t.run(['--dry-run', '--json', '--base', 'origin/dev']);
  assert.equal(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.equal(out.base, 'dev');
  assert.equal(out.dryRun, true);
  assert.equal(t.git(t.root, 'branch', '--list', 'chore/enable-factory'), '');
  assert.equal(t.ghLog().includes('pr create'), false);
});

test('AC-2: without --base the checkout on another branch is still refused by the preflight', () => {
  const t = setup();
  const res = t.run(['--json']);
  assert.equal(res.status, 1);
  assert.ok(JSON.parse(res.stdout).problems.some((p) => p.code === 'not-default-branch'));
});

test('AC-2: a missing branch, another remote, a dash and a missing value fail without writing anything', () => {
  for (const [args, status, reason] of [
    [['--base', 'origin/nope'], 1, /nope/],
    [['--base', 'upstream/dev'], 2, /only origin/],
    [['--base', '-x'], 2, /needs a value/],
    [['--base'], 2, /needs a value/],
    [['--base', 'origin/a..b'], 2, /safely/],
    [['--base', 'dev'], 2, /<remote>\/<branch>/],
  ]) {
    const t = setup();
    const res = t.run(args);
    assert.equal(res.status, status, `${args.join(' ')}: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, reason);
    assert.equal(t.git(t.root, 'branch', '--list', 'chore/enable-factory'), '', args.join(' '));
    assert.equal(t.git(t.origin, 'branch', '--list', 'chore/enable-factory'), '', args.join(' '));
    assert.equal(existsSync(join(t.root, 'factory')), false, args.join(' '));
    assert.equal(t.ghLog().includes('pr create'), false, args.join(' '));
  }
});

test('AC-2: preflight and planInstall give what they gave without the new optional facts', () => {
  const facts = { isGitRepo: true, clean: true, branch: 'feature/other', defaultBranch: 'main', remoteUrl: URL_, ghAuthed: true, nodeVersion: process.versions.node };
  assert.deepEqual(preflight(facts).map((p) => p.code), ['not-default-branch']);
  assert.deepEqual(preflight({ ...facts, baseBranch: 'dev' }), []);
  assert.deepEqual(preflight({ ...facts, branch: 'main' }), []);

  const kit = { kitVersion: '1', files: [] };
  const plan = { existing: [], gitignore: null, repoUrl: URL_, defaultBranch: 'main', checksScript: '#!/bin/sh\n', configTemplate: '{"base":"__BASE__","repo":"__REPO__"}' };
  const config = (p) => JSON.parse(p.find((op) => op.path === 'factory/config.json').content);
  assert.equal(config(planInstall(plan, kit)).base, 'origin/main');
  assert.equal(config(planInstall({ ...plan, base: 'origin/dev' }, kit)).base, 'origin/dev');
  assert.throws(() => planInstall({ ...plan, base: 'origin/--x y' }, kit), /invalid base/);
});
