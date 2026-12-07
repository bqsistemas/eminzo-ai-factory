// The engine range says which side is behind: the repository (the installed eminzo is newer than
// the range: `eminzo pin` moves the range) or the CLI (older: install a matching version).
// Covers the direction helpers, the refusal text, the doctor `engine` check and `eminzo pin`.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { checkEngineRange, engineRangeInfo } from '../cli/src/engine.js';
import { rangeDirection, suggestedRange } from '../cli/src/semver.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repo, 'cli/bin/eminzo.js');
const version = JSON.parse(readFileSync(join(repo, 'cli/package.json'), 'utf8')).version;
const minor = `${version.split('.').slice(0, 2).join('.')}.x`;
const URL_ = 'https://github.com/acme/shop';
let dist;

before(() => {
  dist = join(mkdtempSync(join(tmpdir(), 'eminzo-range-dist-')), 'dist');
  build({ out: dist });
});

test('direction: 0.2.x is behind 0.3.3, 0.4.x is ahead of it, 1.x is behind 2.0.0, a matching range is neither', () => {
  assert.equal(rangeDirection('0.3.3', '0.2.x'), 'repository-behind');
  assert.equal(rangeDirection('0.3.3', '0.4.x'), 'cli-behind');
  assert.equal(rangeDirection('2.0.0', '1.x'), 'repository-behind');
  assert.equal(rangeDirection('0.3.3', '0.3.x'), 'other');
  assert.equal(rangeDirection('1.2.0', '^1.0.0'), 'other');
  assert.equal(rangeDirection('0.3.3', '^0.2.0'), 'repository-behind');
  assert.equal(rangeDirection('0.3.3', '>=0.1.0 <0.3.0'), 'repository-behind');
  assert.equal(rangeDirection('0.3.3', '>=0.4.0'), 'cli-behind');
  assert.equal(rangeDirection('0.3.3', '0.3.5'), 'cli-behind');
  assert.equal(rangeDirection('0.3.3', 'latest'), 'other');
});

test('suggested is MAJOR.MINOR.x below 1.0 and MAJOR.x from 1.0', () => {
  assert.equal(suggestedRange('0.3.3'), '0.3.x');
  assert.equal(suggestedRange('2.0.0'), '2.x');
  assert.equal(suggestedRange('nope'), null);
  assert.deepEqual(engineRangeInfo('0.2.x', '0.3.3'), { installed: '0.3.3', range: '0.2.x', direction: 'repository-behind', suggested: '0.3.x' });
  assert.equal(engineRangeInfo('latest', '0.3.3').direction, 'invalid');
  assert.equal(engineRangeInfo('0.3.x', '0.3.3').direction, 'ok');
  assert.equal(engineRangeInfo('0.4.x', '0.3.3').direction, 'cli-behind');
  assert.equal(engineRangeInfo('0.3.x', '0.3.3-beta.1').direction, 'other');
  assert.deepEqual(engineRangeInfo(undefined, '0.3.3'), { installed: '0.3.3', range: null, direction: 'none', suggested: '0.3.x' });
});

test('refusal when the repository is behind points at eminzo pin, not at npm i -g of the old range', () => {
  assert.throws(() => checkEngineRange({ engine: '0.2.x' }, '0.3.3'), (err) => {
    assert.match(err.message, /^engine 0\.3\.3 does not satisfy "0\.2\.x" in factory\/config\.json: this repository pins "0\.2\.x" while eminzo 0\.3\.3 is installed\./);
    assert.match(err.message, /run: eminzo pin 0\.3\.x \(it opens a pull request that changes "engine" in factory\/config\.json\), or edit it yourself in a pull request\./);
    assert.match(err.message, /Keeping "0\.2\.x" means installing eminzo 0\.2\.x on this machine, which repositories on newer ranges will refuse\.$/);
    assert.doesNotMatch(err.message, /npm i -g|another Node/);
    return true;
  });
});

test('refusal when the CLI is behind keeps the install advice', () => {
  assert.throws(() => checkEngineRange({ engine: '0.4.x' }, '0.3.3'), (err) => {
    assert.equal(err.message, 'engine 0.3.3 does not satisfy "0.4.x" in factory/config.json; install a matching version (npm i -g @eminzo/factory@0.4.x, then: eminzo install) or change the range');
    return true;
  });
  assert.equal(checkEngineRange({ engine: '0.3.x' }, '0.3.3'), null);
});

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.com',
};
// Four-space indent, key order and a decoy "engine" inside another key must survive a pin.
const CONFIG = (engine) => `{\n    "engine": ${JSON.stringify(engine)},\n    "repo": "${URL_}",\n    "base": "origin/main",\n    "notes": { "engine": "${engine}" },\n    "concurrency": 3\n}\n`;

/** A local repo whose origin has factory/config.json pinned to `engine`; a fake gh that logs its calls. */
function setup({ engine = '0.0.1', config = true, ghAuthed = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'eminzo-pin-'));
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
  if (config) writeFileSync(join(root, 'factory/config.json'), CONFIG(engine));
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'init');
  git(root, 'config', `url.${origin}.insteadOf`, URL_);
  git(root, 'remote', 'add', 'origin', URL_);
  git(root, 'push', '-q', '-u', 'origin', 'main');
  git(root, 'remote', 'set-head', 'origin', 'main');
  const log = join(dir, 'gh.log');
  const gh = join(dir, 'gh');
  writeFileSync(gh, `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
case "$1 $2" in
  "auth status") exit ${ghAuthed ? 0 : 1} ;;
  "pr create") echo "${URL_}/pull/9" ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const run = (args = []) => spawnSync(process.execPath, [bin, 'pin', ...args], { cwd: root, env: { ...env, FACTORY_GH: gh }, encoding: 'utf8' });
  return { dir, root, origin, git, run, ghLog: () => (existsSync(log) ? readFileSync(log, 'utf8') : '') };
}

test('pin opens one pull request that changes only the engine value and leaves the checkout alone', () => {
  const t = setup();
  t.git(t.root, 'switch', '-q', '-c', 'feature/work');
  writeFileSync(join(t.root, 'wip.txt'), 'uncommitted\n');
  writeFileSync(join(t.root, 'README.md'), '# shop, edited\n');
  const head = t.git(t.root, 'rev-parse', 'HEAD');
  const status = t.git(t.root, 'status', '--porcelain');

  const res = t.run(['--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.deepEqual(JSON.parse(res.stdout), { ok: true, pr_url: `${URL_}/pull/9`, branch: `chore/pin-engine-${minor}`, range: minor, previous: '0.0.1' });

  const branch = `chore/pin-engine-${minor}`;
  assert.deepEqual(t.git(t.origin, 'diff', '--name-only', 'main', branch).split('\n'), ['factory/config.json']);
  assert.equal(t.git(t.origin, 'show', `${branch}:factory/config.json`), CONFIG('0.0.1').replace('"engine": "0.0.1",', `"engine": "${minor}",`).trim(), 'the same text with only the value replaced (the decoy key stays)');
  assert.equal(t.git(t.origin, 'log', '-1', '--format=%s', branch), `chore(factory): move the engine range to ${minor}`);
  assert.equal(t.git(t.origin, 'rev-list', '--count', `main..${branch}`), '1');
  assert.doesNotMatch(t.git(t.origin, 'log', '-1', '--format=%B', branch), /Co-Authored|Claude/i);

  assert.equal(t.ghLog().match(/^pr create /gm).length, 1);
  assert.match(t.ghLog(), new RegExp(`^pr create --repo acme/shop --base main --head ${branch.replace(/\./g, '\\.')} `, 'm'));
  assert.match(t.ghLog(), /A person should review and merge this pull request/);
  assert.match(t.ghLog(), /cli#updating-eminzo/);
  assert.doesNotMatch(t.ghLog(), /pr merge/);

  assert.equal(t.git(t.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/work');
  assert.equal(t.git(t.root, 'rev-parse', 'HEAD'), head);
  assert.equal(t.git(t.root, 'status', '--porcelain'), status);
  assert.equal(readFileSync(join(t.root, 'wip.txt'), 'utf8'), 'uncommitted\n');
  assert.equal(readFileSync(join(t.root, 'factory/config.json'), 'utf8'), CONFIG('0.0.1'), 'the working copy is untouched too');
  assert.equal(t.git(t.root, 'branch', '--list', branch), '', 'no local branch is created');
});

test('pin takes an explicit range and prints the pull request in plain mode', () => {
  const t = setup({ engine: '0.0.1' });
  const base = minor.replace(/x$/, '0');
  const res = t.run([`  ^${base}  `]);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.match(res.stdout, /pull\/9/);
  assert.match(t.git(t.origin, 'show', `chore/pin-engine-${base}:factory/config.json`), new RegExp(`"engine": "\\^${base.replace(/\./g, '\\.')}"`));
});

test('pin refuses an invalid range, a range the installed eminzo does not satisfy, and the current value', () => {
  const t = setup({ engine: minor });
  const invalid = t.run(['latest', '--json']);
  assert.equal(invalid.status, 2);
  assert.match(JSON.parse(invalid.stdout).error, /"latest" is not a supported engine range/);
  const unsatisfied = t.run(['9.9.x']);
  assert.equal(unsatisfied.status, 2);
  assert.match(unsatisfied.stderr, new RegExp(`eminzo ${version.replace(/\./g, '\\.')} does not satisfy "9\\.9\\.x"`));
  const same = t.run(['--json']);
  assert.equal(same.status, 1);
  const out = JSON.parse(same.stdout);
  assert.equal(out.ok, false);
  assert.match(out.error, /already "[^"]+" on origin\/main: nothing to change/);
  assert.equal(t.ghLog().includes('pr create'), false);
  assert.equal(t.git(t.origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'), 'main', 'nothing was pushed');
});

test('pin refuses when there is no factory/config.json on the base branch', () => {
  const t = setup({ config: false });
  const res = t.run(['--json']);
  assert.equal(res.status, 1);
  assert.match(JSON.parse(res.stdout).error, /origin\/main has no factory\/config\.json/);
  assert.equal(t.ghLog().includes('pr create'), false);
});

test('pin refuses when gh is not signed in', () => {
  const t = setup({ ghAuthed: false });
  const res = t.run(['--json']);
  assert.equal(res.status, 1);
  assert.match(JSON.parse(res.stdout).error, /GitHub CLI is not signed in/);
  assert.equal(t.git(t.origin, 'for-each-ref', '--format=%(refname:short)', 'refs/heads'), 'main');
});

test('pin refuses when its branch already exists on origin', () => {
  const t = setup();
  assert.equal(t.run().status, 0);
  const again = t.run();
  assert.equal(again.status, 1);
  assert.match(again.stderr, /already exists/);
});

test('doctor --json gives the engine check installed, range, direction and suggested', () => {
  const t = setup({ engine: '0.0.1' });
  const doctor = () => JSON.parse(spawnSync(process.execPath, [bin, 'doctor', '--json'], { cwd: t.root, env: { ...process.env, ...GIT_ENV, HOME: join(t.dir, 'home'), EMINZO_DIST: dist, FACTORY_GH: join(t.dir, 'gh') }, encoding: 'utf8' }).stdout);
  const behind = doctor().checks.find((c) => c.id === 'engine');
  assert.equal(behind.level, 'fail');
  assert.equal(behind.installed, version);
  assert.equal(behind.range, '0.0.1');
  assert.equal(behind.direction, 'repository-behind');
  assert.equal(behind.suggested, minor);
  assert.match(behind.detail, /run: eminzo pin /);
  assert.deepEqual(Object.keys(behind), ['id', 'level', 'name', 'detail', 'installed', 'range', 'direction', 'suggested']);

  writeFileSync(join(t.root, 'factory/config.json'), CONFIG(minor));
  const fine = doctor().checks.find((c) => c.id === 'engine');
  assert.equal(fine.level, 'ok');
  assert.equal(fine.direction, 'ok');
  assert.equal(fine.range, minor);
});
