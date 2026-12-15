// The checks the engine launches (gate, merge, base check, nudge: every runChecks call) run at a lowered CPU priority so the
// person's computer stays responsive. `checks.nice` of factory/config.json is the niceness: an integer 0-19, default 10, 0 = off.
// Children inherit it, so checks.sh and the tools it starts need no change. Windows has no `nice`: it runs as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { DEFAULT_NICE, checksCommand, checksNice, runChecks } from '../factory/lib/gate.js';
import { tempDir } from './helpers/tmp.js';

const hasNice = process.platform !== 'win32' && spawnSync('nice', ['-n', '0', 'true']).status === 0;

test('checksNice: default 10 when unset, any integer 0-19 when set', () => {
  assert.equal(DEFAULT_NICE, 10);
  assert.equal(checksNice({}), 10);
  assert.equal(checksNice(undefined), 10);
  assert.equal(checksNice({ checks: {} }), 10);
  assert.equal(checksNice({ checks: { nice: 5 } }), 5);
  assert.equal(checksNice({ checks: { nice: 19 } }), 19);
  assert.equal(checksNice({ checks: { nice: 0 } }), 0);
});

test('checksNice: a value that is not an integer from 0 to 19 falls back to the default', () => {
  for (const bad of [-1, 20, 3.5, '10', null, true, NaN, [], {}]) assert.equal(checksNice({ checks: { nice: bad } }), 10, JSON.stringify(bad));
});

test('checksCommand wraps the shell with nice -n <N> by default', () => {
  const c = checksCommand(['-c', 'exec sh "$0" 2>&1', '/x/checks.sh'], { nice: 10, platform: 'linux', niceAvailable: true });
  assert.deepEqual(c, { cmd: 'nice', args: ['-n', '10', 'sh', '-c', 'exec sh "$0" 2>&1', '/x/checks.sh'] });
});

test('checksCommand uses a custom niceness', () => {
  assert.deepEqual(checksCommand(['-c', 'x'], { nice: 3, platform: 'darwin', niceAvailable: true }).args.slice(0, 3), ['-n', '3', 'sh']);
});

test('checksCommand with nice 0 runs sh exactly as before', () => {
  assert.deepEqual(checksCommand(['-c', 'x'], { nice: 0, platform: 'linux', niceAvailable: true }), { cmd: 'sh', args: ['-c', 'x'] });
});

test('checksCommand on win32 or without a nice binary runs sh exactly as before', () => {
  assert.deepEqual(checksCommand(['-c', 'x'], { nice: 10, platform: 'win32', niceAvailable: true }), { cmd: 'sh', args: ['-c', 'x'] });
  assert.deepEqual(checksCommand(['-c', 'x'], { nice: 10, platform: 'linux', niceAvailable: false }), { cmd: 'sh', args: ['-c', 'x'] });
});

function checkout(config) {
  const root = tempDir('checks-nice-');
  mkdirSync(join(root, 'factory'), { recursive: true });
  if (config) writeFileSync(join(root, 'factory/config.json'), JSON.stringify(config));
  writeFileSync(join(root, 'factory/checks.sh'), '#!/bin/sh\nps -o ni= -p "$$"\n');
  return root;
}
const niceOfSelf = () => Number(spawnSync('ps', ['-o', 'ni=', '-p', String(process.pid)], { encoding: 'utf8' }).stdout.trim());
const base = (checks) => ({ repo: 'x/y', base: 'origin/main', checks });

test('runChecks: the checks and their children run with the configured niceness', { skip: !hasNice }, () => {
  const current = niceOfSelf();
  const out = (checks) => Number(runChecks(checkout(base(checks)), tmpdir()).output.trim());
  assert.equal(out(undefined), current + 10, 'default');
  assert.equal(out({ nice: 4 }), current + 4, 'custom');
  assert.equal(out({ nice: 0 }), current, 'off');
});

test('runChecks: an unreadable config keeps the default niceness and still runs', { skip: !hasNice }, () => {
  const current = niceOfSelf();
  assert.equal(Number(runChecks(checkout(null), tmpdir()).output.trim()), current + 10);
});
