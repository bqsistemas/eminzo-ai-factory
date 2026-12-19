// `eminzo install` and the PATH: --path adds the marked block to the rc of the person's shell, --no-path skips the offer, and
// without a terminal (or with --yes) nothing in the rc files changes unless --path is given: the exact line is printed instead.
// `eminzo uninstall` removes the block, ~/.eminzo/bin and ~/.eminzo/cli and keeps the person's data.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from '../cli/build.mjs';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';
import { tempDir } from './helpers/tmp.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const bin = join(repo, 'cli/bin/eminzo.js');
/** The same CLI with the self-install off (main's `selfInstall: false` option), for runs into a temp HOME that do not cover the copy. */
const noSelfInstallBin = join(repo, 'test/helpers/eminzo-no-self-install.js');
let dist;
before(() => { dist = join(tempDir('eminzo-path-dist-'), 'dist'); build({ out: dist }); });

/** `real` keeps the copy of the CLI (the tests of uninstall and of the launcher); the others only look at the rc files. */
function sandbox(shell = '/bin/zsh', { real = false } = {}) {
  const dir = tempDir('eminzo-pathbox-');
  const home = join(dir, 'home');
  mkdirSync(home);
  const env = { ...process.env, HOME: home, SHELL: shell, EMINZO_DIST: dist, PATH: `${fakeAgentClis(dir)}${delimiter}${process.env.PATH}`, GIT_CONFIG_GLOBAL: '/dev/null' };
  for (const k of ['ZDOTDIR', 'XDG_CONFIG_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CI']) delete env[k];
  const run = (...args) => spawnSync(process.execPath, [real ? bin : noSelfInstallBin, ...args], { env, encoding: 'utf8', stdin: 'ignore' });
  return { dir, home, env, run };
}
const block = (file) => (existsSync(file) ? readFileSync(file, 'utf8').includes('# >>> eminzo >>>') : false);

test('without a terminal no rc file is touched, and the exact line to add is printed', () => {
  const t = sandbox();
  writeFileSync(join(t.home, '.zshrc'), 'export A=1\n');
  const res = t.run('install');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(join(t.home, '.zshrc'), 'utf8'), 'export A=1\n');
  assert.match(res.stdout, /~\/\.eminzo\/bin is not on your PATH/);
  assert.match(res.stdout, /export PATH="\$HOME\/\.eminzo\/bin:\$PATH"/);
  assert.match(res.stdout, /eminzo install --path/);
});

test('--yes behaves like no terminal: it prints the line and leaves the rc alone', () => {
  const t = sandbox();
  const res = t.run('install', '--yes', '--no-tools');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(block(join(t.home, '.zshrc')), false);
  assert.match(res.stdout, /export PATH=/);
});

test('--path adds the block to the shell\'s rc once, and says to open a new terminal', () => {
  const t = sandbox();
  const first = t.run('install', '--yes', '--no-tools', '--path');
  assert.equal(first.status, 0, first.stderr);
  assert.equal(block(join(t.home, '.zshrc')), true);
  assert.match(first.stdout, /add ~\/\.zshrc/);
  assert.match(first.stdout, /Open a new terminal \(or run: exec zsh\) so `eminzo` resolves to ~\/\.eminzo\/bin/);
  const text = readFileSync(join(t.home, '.zshrc'), 'utf8');
  t.run('install', '--yes', '--no-tools', '--path');
  assert.equal(readFileSync(join(t.home, '.zshrc'), 'utf8'), text, 'a second run changes nothing');
});

test('--path with fish writes conf.d/eminzo.fish; with an unknown shell it says so and writes nothing', () => {
  const fish = sandbox('/usr/bin/fish');
  assert.equal(fish.run('install', '--yes', '--no-tools', '--path').status, 0);
  assert.equal(block(join(fish.home, '.config/fish/conf.d/eminzo.fish')), true);
  const other = sandbox('/bin/tcsh');
  const res = other.run('install', '--yes', '--no-tools', '--path');
  assert.equal(res.status, 0);
  assert.match(res.stdout, /not zsh, bash or fish/);
});

test('--no-path skips the offer and the hint; --path and --no-path together are a usage error', () => {
  const t = sandbox();
  const res = t.run('install', '--yes', '--no-tools', '--no-path');
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stdout, /PATH/);
  assert.equal(t.run('install', '--path', '--no-path').status, 2);
});

test('when ~/.eminzo/bin is already on the PATH nothing is printed about it', () => {
  const t = sandbox();
  t.env.PATH = `${join(t.home, '.eminzo/bin')}${delimiter}${t.env.PATH}`;
  const res = spawnSync(process.execPath, [noSelfInstallBin, 'install', '--yes', '--no-tools'], { env: t.env, encoding: 'utf8' });
  assert.doesNotMatch(res.stdout, /not on your PATH/);
});

test('uninstall removes the block, the launcher and the CLI copy, and keeps the person\'s data', () => {
  const t = sandbox('/bin/zsh', { real: true });
  writeFileSync(join(t.home, '.zshrc'), 'export A=1\n');
  assert.equal(t.run('install', '--yes', '--no-tools', '--path').status, 0);
  for (const f of ['config.json', 'sync.json', 'index.sqlite']) writeFileSync(join(t.home, '.eminzo', f), 'data');
  mkdirSync(join(t.home, '.eminzo/memory'));
  const res = t.run('uninstall');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(join(t.home, '.zshrc'), 'utf8'), 'export A=1\n');
  assert.equal(existsSync(join(t.home, '.eminzo/bin')), false);
  assert.equal(existsSync(join(t.home, '.eminzo/cli')), false);
  for (const f of ['config.json', 'sync.json', 'index.sqlite', 'memory']) assert.ok(existsSync(join(t.home, '.eminzo', f)), f);
  assert.match(res.stdout, /remove the PATH block from ~\/\.zshrc/);
});

test('the installed launcher runs the copied CLI: eminzo --version through ~/.eminzo/bin/eminzo', () => {
  const t = sandbox('/bin/zsh', { real: true });
  assert.equal(t.run('install', '--yes', '--no-tools').status, 0);
  const res = spawnSync(join(t.home, '.eminzo/bin/eminzo'), ['--version'], { env: { ...t.env, EMINZO_DIST: undefined }, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), JSON.parse(readFileSync(join(repo, 'cli/package.json'), 'utf8')).version);
  const show = spawnSync(join(t.home, '.eminzo/bin/eminzo'), ['show', 'roles/builder.md'], { env: { ...t.env, EMINZO_DIST: undefined }, encoding: 'utf8' });
  assert.equal(show.status, 0, show.stderr);
  assert.equal(show.stdout, readFileSync(join(repo, 'factory/roles/builder.md'), 'utf8'));
});
