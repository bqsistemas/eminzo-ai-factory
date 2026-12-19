// The launcher ~/.eminzo/bin/eminzo: a POSIX sh script that reads current.json and runs the entry with a Node that is at least
// 22.13: the one recorded at install time, else the one on the PATH, else a clear error. Run here for real with sh and fake nodes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CliError } from '../cli/src/paths.js';
import { launcherCmd, launcherScript, writeLaunchers } from '../cli/src/launcher.js';
import { tempDir } from './helpers/tmp.js';

/** A fake `node`: answers `-p process.versions.node` with `version`, otherwise prints who it is and its arguments. */
function fakeNode(dir, name, version, exit = 0) {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\nif [ "$1" = "-p" ]; then echo ${version}; exit 0; fi\necho "ran:$0"\nfor a in "$@"; do echo "[$a]"; done\nexit ${exit}\n`);
  chmodSync(file, 0o755);
  return file;
}

function setup({ recorded = null, onPath = null, exit = 0 } = {}) {
  const dir = tempDir('eminzo-launch-');
  const home = join(dir, 'home');
  const base = join(home, '.eminzo/cli');
  mkdirSync(join(base, '1.0.0/bin'), { recursive: true });
  mkdirSync(join(dir, 'pathbin'));
  mkdirSync(join(dir, 'nodes'));
  const node = recorded ? fakeNode(join(dir, 'nodes'), 'node-recorded', recorded, exit) : '/gone/node';
  if (onPath) fakeNode(join(dir, 'pathbin'), 'node', onPath, exit);
  writeFileSync(join(base, 'current.json'), `${JSON.stringify({ version: '1.0.0', entry: '1.0.0/bin/eminzo.js', entrySha256: 'x', node, nodeVersion: '22.14.0', previous: null }, null, 2)}\n`);
  writeLaunchers({ home, entry: join(base, '1.0.0/bin/eminzo.js'), node, platform: 'linux' });
  const launcher = join(home, '.eminzo/bin/eminzo');
  const path = `${join(dir, 'pathbin')}:/usr/bin:/bin`;
  const go = (...args) => spawnSync('/bin/sh', [launcher, ...args], { encoding: 'utf8', env: { PATH: path, HOME: home } });
  return { dir, home, base, node, launcher, go };
}

test('the recorded node runs the entry, with every argument passed through untouched', () => {
  const t = setup({ recorded: '22.14.0', onPath: '22.14.0' });
  const res = t.go('job', 'a b', `it's "q"`, '', '$HOME');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, new RegExp(`ran:${t.node}`));
  assert.equal(res.stdout.split('\n').filter((l) => l.startsWith('[')).join('|'), `[${join(t.base, '1.0.0/bin/eminzo.js')}]|[job]|[a b]|[it's "q"]|[]|[$HOME]`);
});

test('the exit code of the entry is the exit code of the launcher', () => {
  assert.equal(setup({ recorded: '22.14.0', exit: 7 }).go('x').status, 7);
});

test('a recorded node that is gone falls back to the node on the PATH', () => {
  const t = setup({ recorded: null, onPath: '23.1.0' });
  const res = t.go('x');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /ran:.*pathbin\/node/);
});

test('a recorded node that is too old falls back to the PATH node', () => {
  const t = setup({ recorded: '20.11.0', onPath: '22.13.0' });
  assert.match(t.go('x').stdout, /ran:.*pathbin\/node/);
});

test('22.12 is too old, 22.13 and 24.0 are fine', () => {
  assert.equal(setup({ onPath: '22.12.9' }).go('x').status, 1);
  assert.equal(setup({ onPath: '22.13.0' }).go('x').status, 0);
  assert.equal(setup({ onPath: '24.0.0' }).go('x').status, 0);
});

test('with no usable node the launcher says what it found and exits 1', () => {
  const old = setup({ recorded: '18.0.0', onPath: '20.5.0' }).go('x');
  assert.equal(old.status, 1);
  assert.match(old.stderr, /eminzo needs Node 22\.13 or newer; found 20\.5\.0 at .*pathbin\/node/);
  assert.equal(old.stdout, '');
  const none = setup({ recorded: null, onPath: null }).go('x');
  assert.equal(none.status, 1);
  assert.match(none.stderr, /eminzo needs Node 22\.13 or newer; found none/);
});

test('a missing or unreadable current.json is an error that names the fix', () => {
  const t = setup({ recorded: '22.14.0' });
  writeFileSync(join(t.base, 'current.json'), '');
  const res = t.go('x');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /run: eminzo install/);
});

test('the script is POSIX sh, and the Windows one covers the recorded node and the PATH node', () => {
  const text = launcherScript({ cliDir: '/h/.eminzo/cli' });
  assert.match(text, /^#!\/bin\/sh\n/);
  assert.match(text, /exec "\$node" "\$entry" "\$@"/);
  const cmd = launcherCmd({ entry: 'C:\\Users\\a\\.eminzo\\cli\\1.0.0\\bin\\eminzo.js', node: 'C:\\node\\node.exe' });
  assert.match(cmd, /^@echo off\r?\n/);
  assert.match(cmd, /C:\\node\\node\.exe/);
  assert.match(cmd, /where node/);
  assert.match(cmd, /eminzo needs Node 22\.13 or newer/);
  assert.match(cmd, /exit \/b %ERRORLEVEL%/);
});

test('an entry with .. or an absolute path is refused with a clear error', () => {
  for (const entry of ['../../evil.js', '1.0.0/../../evil.js', '/etc/evil.js']) {
    const t = setup({ recorded: '22.14.0' });
    writeFileSync(join(t.base, 'current.json'), `${JSON.stringify({ entry, node: t.node }, null, 2)}\n`);
    const res = t.go('x');
    assert.equal(res.status, 1, entry);
    assert.match(res.stderr, /entry .* is not inside/);
    assert.equal(res.stdout, '');
  }
});

test('on Windows a home or node path with % or ! is refused, because cmd would expand it', () => {
  const home = tempDir('eminzo-win-');
  for (const node of ['C:\\a%b\\node.exe', 'C:\\a!b\\node.exe']) {
    assert.throws(() => writeLaunchers({ home, entry: 'C:\\h\\e.js', node, platform: 'win32' }), (e) => e instanceof CliError && /%|!/.test(e.message) && /cmd/.test(e.message));
  }
  assert.throws(() => writeLaunchers({ home: 'C:\\Users\\50%', entry: 'C:\\h\\e.js', node: 'C:\\n\\node.exe', platform: 'win32' }), CliError);
});
