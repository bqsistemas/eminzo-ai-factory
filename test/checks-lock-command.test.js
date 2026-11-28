// `job checks-lock`: read-only view of the machine-wide checks slot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gateFixture } from './helpers/gate-fixture.js';
import { repo } from './helpers/base-harness.js';

const view = (t, file, ...args) => spawnSync(join(repo, 'factory/bin/job'), ['checks-lock', ...args], { cwd: t.root, env: { ...t.env, EMINZO_CHECKS_LOCK: file }, encoding: 'utf8' });
const lockFile = () => join(mkdtempSync(join(tmpdir(), 'checks-cmd-')), 'checks.lock');
const record = (pid) => JSON.stringify({ pid, repository: 'acme/web', job: '012-x', kind: 'gate', started: new Date().toISOString() });

test('free, busy and a leftover lock, and it never changes the lock', () => {
  const t = gateFixture();
  const file = lockFile();
  assert.match(view(t, file).stdout, /^checks slot: free$/m);
  writeFileSync(file, record(process.pid));
  const busy = view(t, file);
  assert.equal(busy.status, 0, busy.stderr);
  assert.match(busy.stdout, /^checks slot: busy, held by acme\/web 012-x since .* \(gate, pid \d+\)$/m);
  assert.match(busy.stdout, new RegExp(`remove ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  writeFileSync(file, record(2 ** 22 + 777));
  assert.match(view(t, file).stdout, /^checks slot: free \(a leftover lock of acme\/web 012-x since/m);
  assert.equal(existsSync(file), true, 'read-only');
});

test('off, and --json for the desktop', () => {
  const t = gateFixture();
  assert.match(view(t, 'off').stdout, /^checks slot: off/m);
  const file = lockFile();
  writeFileSync(file, record(process.pid));
  const json = JSON.parse(view(t, file, '--json').stdout);
  assert.equal(json.status, 'busy');
  assert.equal(json.holder.repository, 'acme/web');
  assert.equal(json.holder.kind, 'gate');
  assert.equal(json.file, file);
  assert.equal(JSON.parse(view(t, lockFile(), '--json').stdout).status, 'free');
});
