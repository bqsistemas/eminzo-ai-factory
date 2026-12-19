// `eminzo install` also copies the CLI to ~/.eminzo/cli/<version>/ (staged, swapped atomically, recorded in current.json with the
// entry file's sha256, the current and the previous version kept) and writes the launcher ~/.eminzo/bin/eminzo (ADR 0005).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { selfInstall, readCurrent } from '../cli/src/self-install.js';
import { launcherPath } from '../cli/src/launcher.js';
import { tempDir } from './helpers/tmp.js';

/** A fake package folder: bin/eminzo.js, src, dist, tools, assets, package.json. */
function pkg(version, body = 'console.log("hi");') {
  const root = tempDir('eminzo-pkg-');
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, 'dist'));
  mkdirSync(join(root, 'tools'));
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'bin/eminzo.js'), body);
  writeFileSync(join(root, 'src/main.js'), '// main\n');
  writeFileSync(join(root, 'dist/build.json'), JSON.stringify({ version }));
  writeFileSync(join(root, 'tools/manifest.json'), '{}');
  writeFileSync(join(root, 'assets/x.txt'), 'x');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'x', version }));
  return root;
}
const sha = (text) => createHash('sha256').update(text).digest('hex');
const home = () => tempDir('eminzo-home-');
const run = (h, root, version, extra = {}) => selfInstall({ home: h, root, dist: join(root, 'dist'), version, nodeVersion: '22.14.0', ...extra });

test('the first install copies the package, records current.json with the entry hash and writes an executable launcher', () => {
  const h = home();
  const root = pkg('1.0.0');
  const res = run(h, root, '1.0.0');
  assert.equal(res.action, 'install');
  for (const f of ['bin/eminzo.js', 'src/main.js', 'dist/build.json', 'tools/manifest.json', 'assets/x.txt', 'package.json']) assert.ok(existsSync(join(h, '.eminzo/cli/1.0.0', f)), f);
  const cur = readCurrent(h);
  assert.equal(cur.version, '1.0.0');
  assert.equal(cur.entry, '1.0.0/bin/eminzo.js');
  assert.equal(cur.entrySha256, sha('console.log("hi");'));
  assert.equal(cur.node, process.execPath);
  assert.equal(cur.previous, null);
  const launcher = launcherPath(h);
  assert.equal(statSync(launcher).mode & 0o777, 0o755);
  assert.match(readFileSync(launcher, 'utf8'), /^#!\/bin\/sh\n/);
  assert.deepEqual(readdirSync(join(h, '.eminzo/cli')).sort(), ['1.0.0', 'current.json'], 'no stage folder is left behind');
});

test('running the same version again is a no-op; --force copies it again', () => {
  const h = home();
  const root = pkg('1.0.0');
  run(h, root, '1.0.0');
  const before = readFileSync(join(h, '.eminzo/cli/current.json'), 'utf8');
  assert.equal(run(h, root, '1.0.0').action, 'same');
  assert.equal(readFileSync(join(h, '.eminzo/cli/current.json'), 'utf8'), before);
  writeFileSync(join(root, 'bin/eminzo.js'), 'console.log("changed");');
  assert.equal(run(h, root, '1.0.0').action, 'same', 'without --force the installed copy is kept');
  assert.equal(run(h, root, '1.0.0', { force: true }).action, 'update');
  assert.equal(readCurrent(h).entrySha256, sha('console.log("changed");'));
});

test('a new version is swapped in, the previous one is kept and older ones are pruned', () => {
  const h = home();
  run(h, pkg('1.0.0'), '1.0.0');
  run(h, pkg('1.1.0'), '1.1.0');
  assert.deepEqual(readdirSync(join(h, '.eminzo/cli')).sort(), ['1.0.0', '1.1.0', 'current.json']);
  assert.equal(readCurrent(h).previous, '1.0.0');
  run(h, pkg('1.2.0'), '1.2.0');
  assert.deepEqual(readdirSync(join(h, '.eminzo/cli')).sort(), ['1.1.0', '1.2.0', 'current.json']);
  const cur = readCurrent(h);
  assert.equal(cur.version, '1.2.0');
  assert.equal(cur.previous, '1.1.0');
});

test('a failing swap leaves the installed version and its record untouched and removes the stage', () => {
  const h = home();
  run(h, pkg('1.0.0'), '1.0.0');
  const before = readFileSync(join(h, '.eminzo/cli/current.json'), 'utf8');
  assert.throws(() => run(h, pkg('1.1.0'), '1.1.0', { rename: () => { throw new Error('disk full'); } }), /disk full/);
  assert.equal(readFileSync(join(h, '.eminzo/cli/current.json'), 'utf8'), before);
  assert.deepEqual(readdirSync(join(h, '.eminzo/cli')).sort(), ['1.0.0', 'current.json']);
});

test('a missing recorded node or a damaged copy is repaired by running install again', () => {
  const h = home();
  const root = pkg('1.0.0');
  run(h, root, '1.0.0');
  const cur = readCurrent(h);
  writeFileSync(join(h, '.eminzo/cli/current.json'), `${JSON.stringify({ ...cur, node: '/gone/node' }, null, 2)}\n`);
  assert.equal(run(h, root, '1.0.0').action, 'repair');
  assert.equal(readCurrent(h).node, process.execPath);
  writeFileSync(join(h, '.eminzo/cli/1.0.0/bin/eminzo.js'), 'tampered');
  assert.equal(run(h, root, '1.0.0').action, 'update', 'the entry no longer matches its hash: copied again');
  assert.equal(readFileSync(join(h, '.eminzo/cli/1.0.0/bin/eminzo.js'), 'utf8'), 'console.log("hi");');
});

test('--dry-run says what it would do and writes nothing', () => {
  const h = home();
  assert.equal(run(h, pkg('1.0.0'), '1.0.0', { dryRun: true }).action, 'install');
  assert.equal(existsSync(join(h, '.eminzo')), false);
});

test('on Windows it also writes eminzo.cmd', () => {
  const h = home();
  run(h, pkg('1.0.0'), '1.0.0', { platform: 'win32' });
  assert.ok(existsSync(join(h, '.eminzo/bin/eminzo.cmd')));
});

test('only stage folders older than ten minutes are pruned; a fresh one may be another install running', () => {
  const h = home();
  run(h, pkg('1.0.0'), '1.0.0');
  const old = join(h, '.eminzo/cli/.stage-1-old');
  const fresh = join(h, '.eminzo/cli/.stage-2-fresh');
  mkdirSync(old);
  mkdirSync(fresh);
  const past = new Date(Date.now() - 20 * 60_000);
  utimesSync(old, past, past);
  run(h, pkg('1.1.0'), '1.1.0');
  assert.equal(existsSync(old), false);
  assert.equal(existsSync(fresh), true);
});

test('the folder the running CLI lives in is never pruned, even when it is neither current nor previous', () => {
  const h = home();
  run(h, pkg('1.0.0'), '1.0.0');
  const running = join(h, '.eminzo/cli/1.0.0');
  run(h, pkg('1.1.0'), '1.1.0');
  run(h, running, '1.2.0', { dist: join(running, 'dist') });
  assert.deepEqual(readdirSync(join(h, '.eminzo/cli')).sort(), ['1.0.0', '1.1.0', '1.2.0', 'current.json']);
});

test('install sets the folders to 0755 and current.json to 0644', () => {
  const h = home();
  mkdirSync(join(h, '.eminzo/bin'), { recursive: true });
  chmodSync(join(h, '.eminzo/bin'), 0o777);
  run(h, pkg('1.0.0'), '1.0.0');
  chmodSync(join(h, '.eminzo/cli/current.json'), 0o666);
  chmodSync(join(h, '.eminzo/cli'), 0o775);
  run(h, pkg('1.0.0'), '1.0.0');
  assert.equal(statSync(join(h, '.eminzo/bin')).mode & 0o777, 0o755);
  assert.equal(statSync(join(h, '.eminzo/cli')).mode & 0o777, 0o755);
  assert.equal(statSync(join(h, '.eminzo/cli/current.json')).mode & 0o777, 0o644);
});

// ---------- the opt-out used by tests, and the guarantee that production never uses it ----------

import { fileURLToPath } from 'node:url';
import { build } from '../cli/build.mjs';
import { install } from '../cli/src/install.js';
import { main } from '../cli/src/main.js';
import { fakeAgentClis } from './helpers/fake-agent-clis.js';

const realVersion = JSON.parse(readFileSync(join(fileURLToPath(new URL('..', import.meta.url)), 'cli/package.json'), 'utf8')).version;
const quiet = { write() {} };
const builtDist = () => { const d = join(tempDir('eminzo-so-dist-'), 'dist'); build({ out: d }); return d; };

test('install({ selfInstall: false }) installs the skills and registers the MCP by the launcher path without copying the CLI', () => {
  const h = home();
  const dist = builtDist();
  const env = { HOME: h, PATH: `${fakeAgentClis(h)}:/usr/bin:/bin` };
  assert.equal(install({ dist, version: realVersion, home: h, env, out: quiet, selfInstall: false }), 0);
  assert.equal(existsSync(join(h, '.eminzo/cli')), false);
  assert.match(readFileSync(join(h, '.claude.json'), 'utf8'), /\.eminzo\/bin\/eminzo/);
});

test('eminzo install always self-installs: main passes it on, text path and TUI path, unless the test-only variable says otherwise', async () => {
  const dist = builtDist();
  const h = home();
  const env = { HOME: h, EMINZO_DIST: dist, PATH: `${fakeAgentClis(h)}:/usr/bin:/bin`, SHELL: '/bin/zsh' };
  assert.equal(await main(['install', '--yes', '--no-tools', '--no-path'], { env, stdout: quiet }), 0);
  assert.ok(existsSync(join(h, '.eminzo/cli/current.json')), 'the text install copied the CLI');

  const seen = [];
  await main(['install'], { env: { ...env, TERM: 'xterm' }, stdin: { isTTY: true }, stdout: { isTTY: true, write() {} }, tui: async (args) => { seen.push(args); return 0; } });
  assert.equal(seen[0].selfInstall, true, 'the TUI path installs the CLI too');

  const h2 = home();
  assert.equal(await main(['install', '--yes', '--no-tools', '--no-path'], { env: { ...env, HOME: h2, EMINZO_TEST_ONLY_SKIP_SELF_INSTALL: '1' }, stdout: quiet }), 0);
  assert.equal(existsSync(join(h2, '.eminzo/cli')), false, 'the test-only variable skips the copy');
});
