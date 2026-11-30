// The base check takes the machine-wide checks slot around its checks run, after its own per-repository lock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { baseFixture } from './helpers/base-harness.js';
import { gateFixture } from './helpers/gate-fixture.js';

const lockFile = () => join(mkdtempSync(join(tmpdir(), 'base-slot-')), 'checks.lock');
const slotEnv = (file) => ({ EMINZO_CHECKS_LOCK: file, EMINZO_CHECKS_WAIT_MS: '300', EMINZO_CHECKS_POLL_MS: '30' });
const busyRecord = () => JSON.stringify({ pid: process.pid, repository: 'other/repo', job: '007-other', kind: 'gate', started: new Date().toISOString() });

test('a free slot: the checks run holding it as the base, and it is released after', () => {
  const file = lockFile();
  const seen = join(mkdtempSync(join(tmpdir(), 'base-slot-')), 'seen');
  const t = baseFixture({ checks: `#!/bin/sh\ncat "${file}" > "${seen}"\nexit 0\n`, config: { checks: { prepare: '' } } });
  const res = t.base([], slotEnv(file));
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const held = JSON.parse(readFileSync(seen, 'utf8'));
  assert.equal(held.kind, 'base');
  assert.equal(held.job, 'base');
  assert.equal(existsSync(file), false, 'released');
  assert.equal(existsSync(join(t.root, 'factory/jobs/.base/lock')), false, 'the repository lock is released too');
});

test('the slot is released when the checks fail', () => {
  const file = lockFile();
  const t = baseFixture({ checks: '#!/bin/sh\nexit 1\n', config: { checks: { prepare: '' } } });
  assert.equal(t.base([], slotEnv(file)).status, 1);
  assert.equal(existsSync(file), false);
});

test('a busy slot makes the check WAITING (not a verdict), runs nothing, records nothing and leaves both locks as they were', () => {
  const file = lockFile();
  const t = baseFixture({ config: { checks: { prepare: '' } } });
  const holder = busyRecord();
  writeFileSync(file, holder);
  const res = t.base([], slotEnv(file));
  assert.equal(res.status, 3, res.stdout + res.stderr);
  assert.match(res.stdout, /^base: WAITING [0-9a-f]{12}: the checks slot is held by other\/repo 007-other since /m);
  assert.equal(t.runs(), 0, 'checks.sh did not run');
  assert.equal(existsSync(join(t.root, 'factory/jobs/.base/state.json')), false, 'nothing recorded or cached');
  assert.equal(readFileSync(file, 'utf8'), holder, 'the holder keeps its slot');
  assert.equal(existsSync(join(t.root, 'factory/jobs/.base/lock')), false, 'the repository lock is released');
});

test('lock order: a gate does not need the repository base lock, so a base check that waits for the slot never blocks it', () => {
  const file = lockFile();
  const t = gateFixture();
  mkdirSync(join(t.root, 'factory/jobs/.base'), { recursive: true, mode: 0o700 });
  writeFileSync(join(t.root, 'factory/jobs/.base/lock'), JSON.stringify({ pid: process.pid, started: new Date().toISOString() }));
  Object.assign(t.env, slotEnv(file));
  assert.equal(t.gate().status, 0);
});

test('a live holder of the repository lock may be as old as its slot wait allows, so one waiting for the slot is never judged too old', async () => {
  const { lockAge } = await import('../factory/lib/base.js');
  const saved = { ...process.env };
  try {
    delete process.env.EMINZO_CHECKS_WAIT_MS;
    delete process.env.FACTORY_BASE_LOCK_WAIT_MS;
    const plain = lockAge({});
    assert.equal(plain, 30 * 60_000 + 20 * 60_000 + 30 * 60_000 + 10 * 60_000, 'prepare + the default 20 minute wait + checks + margin');
    assert.equal(lockAge({ checks: { slot_wait_minutes: 45 } }), plain + 25 * 60_000, 'checks.slot_wait_minutes counts');
    process.env.EMINZO_CHECKS_WAIT_MS = '0';
    assert.equal(lockAge({}), plain - 20 * 60_000);
  } finally {
    for (const k of ['EMINZO_CHECKS_WAIT_MS', 'FACTORY_BASE_LOCK_WAIT_MS']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
});
