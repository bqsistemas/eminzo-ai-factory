// The machine-wide checks slot: one full checks run at a time across every repository on this computer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ChecksBusy, checksLockPath, slotOptions, checksSlotHolder, checksSlotWaitMs, holderSentence, takeChecksSlot, withChecksSlot } from '../factory/lib/checks-lock.js';

const dir = () => mkdtempSync(join(tmpdir(), 'checks-lock-'));
const fast = { waitMs: 150, pollMs: 20 };
const who = (job = 'job-1', kind = 'gate') => ({ repository: 'acme/web', job, kind });

test('take writes the holder record and release removes the file', () => {
  const file = join(dir(), 'checks.lock');
  const slot = takeChecksSlot({ file, ...who(), ...fast });
  assert.equal(slot.ok, true);
  const held = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(held.pid, process.pid);
  assert.equal(held.repository, 'acme/web');
  assert.equal(held.job, 'job-1');
  assert.equal(held.kind, 'gate');
  assert.ok(Number.isFinite(Date.parse(held.started)));
  slot.release();
  assert.equal(existsSync(file), false);
});

test('a second taker is refused while the first holds it, and gets it after the release', () => {
  const file = join(dir(), 'checks.lock');
  const first = takeChecksSlot({ file, ...who('one'), ...fast });
  const second = takeChecksSlot({ file, ...who('two', 'base'), ...fast });
  assert.equal(second.ok, false);
  assert.equal(second.holder.job, 'one');
  assert.equal(second.holder.repository, 'acme/web');
  first.release();
  const third = takeChecksSlot({ file, ...who('two', 'base'), ...fast });
  assert.equal(third.ok, true);
  third.release();
});

test('a waiting taker gets the slot as soon as another process releases it', async () => {
  const file = join(dir(), 'checks.lock');
  const holder = spawn(process.execPath, ['-e', `
    const fs = require('node:fs');
    fs.writeFileSync(${JSON.stringify(file)}, JSON.stringify({ pid: process.pid, repository: 'other/repo', job: 'x', kind: 'gate', started: new Date().toISOString() }), { flag: 'wx' });
    process.stdout.write('held\\n');
    setTimeout(() => { fs.unlinkSync(${JSON.stringify(file)}); }, 400);
    setTimeout(() => {}, 800);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => holder.stdout.once('data', resolve));
  const slot = takeChecksSlot({ file, ...who(), waitMs: 5000, pollMs: 20 });
  assert.equal(slot.ok, true, 'it waited for the release');
  slot.release();
  holder.kill();
});

test('a lock whose process is gone is taken over', () => {
  const file = join(dir(), 'checks.lock');
  writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 12345, repository: 'dead/repo', job: 'x', kind: 'gate', started: new Date().toISOString() }));
  const slot = takeChecksSlot({ file, ...who(), ...fast });
  assert.equal(slot.ok, true);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).repository, 'acme/web');
  slot.release();
});

test('a live holder is never robbed before its lock is too old, and is once it is', () => {
  const file = join(dir(), 'checks.lock');
  const record = (ageMs) => JSON.stringify({ pid: process.pid, repository: 'live/repo', job: 'x', kind: 'gate', started: new Date(Date.now() - ageMs).toISOString() });
  writeFileSync(file, record(30 * 60_000));
  assert.equal(takeChecksSlot({ file, ...who(), ...fast, maxAgeMs: 60 * 60_000 }).ok, false);
  writeFileSync(file, record(2 * 3_600_000));
  const slot = takeChecksSlot({ file, ...who(), ...fast, maxAgeMs: 60 * 60_000 });
  assert.equal(slot.ok, true, 'older than the max age: a reused pid');
  slot.release();
});

test('an empty lock is somebody starting up, and ages out after a minute', () => {
  const file = join(dir(), 'checks.lock');
  writeFileSync(file, '');
  assert.equal(takeChecksSlot({ file, ...who(), ...fast }).ok, false);
  const old = new Date(Date.now() - 5 * 60_000);
  utimesSync(file, old, old);
  const slot = takeChecksSlot({ file, ...who(), ...fast });
  assert.equal(slot.ok, true);
  slot.release();
});

test('release by a non-owner does nothing', () => {
  const file = join(dir(), 'checks.lock');
  const slot = takeChecksSlot({ file, ...who(), ...fast });
  writeFileSync(file, JSON.stringify({ pid: process.pid + 1, repository: 'else/where', job: 'y', kind: 'base', started: new Date().toISOString() }));
  slot.release();
  assert.equal(existsSync(file), true, 'it is somebody else\'s now');
});

test('the path: EMINZO_CHECKS_LOCK, off, the test runner, else the home folder', () => {
  assert.equal(checksLockPath({ EMINZO_CHECKS_LOCK: '/tmp/x.lock' }), '/tmp/x.lock');
  assert.equal(checksLockPath({ EMINZO_CHECKS_LOCK: 'off' }), null);
  assert.equal(checksLockPath({ NODE_TEST_CONTEXT: 'child-v8', HOME: '/h' }), null);
  assert.equal(checksLockPath({ EMINZO_CHECKS_LOCK: '/tmp/x.lock', NODE_TEST_CONTEXT: 'child-v8' }), '/tmp/x.lock');
  assert.equal(checksLockPath({ HOME: '/h' }), '/h/.eminzo/checks.lock');
});

test('a disabled lock is always free and writes nothing', () => {
  const slot = takeChecksSlot({ file: null, ...who(), ...fast });
  assert.equal(slot.ok, true);
  slot.release();
  assert.deepEqual(checksSlotHolder({ file: null }), { status: 'off' });
});

test('the folder of the lock file is created', () => {
  const file = join(dir(), 'nested', '.eminzo', 'checks.lock');
  const slot = takeChecksSlot({ file, ...who(), ...fast });
  assert.equal(slot.ok, true);
  slot.release();
});

test('withChecksSlot runs the work holding the slot and releases it when the work throws', () => {
  const file = join(dir(), 'checks.lock');
  assert.throws(() => withChecksSlot({ file, ...who(), ...fast }, () => {
    assert.equal(existsSync(file), true);
    throw new Error('boom');
  }), /boom/);
  assert.equal(existsSync(file), false);
  assert.equal(withChecksSlot({ file, ...who(), ...fast }, () => 42), 42);
  assert.equal(existsSync(file), false);
});

test('withChecksSlot throws ChecksBusy with the holder when the slot stays busy, and does not run the work', () => {
  const file = join(dir(), 'checks.lock');
  const held = takeChecksSlot({ file, repository: 'other/repo', job: '007-x', kind: 'gate', ...fast });
  let ran = false;
  try {
    withChecksSlot({ file, ...who(), ...fast }, () => { ran = true; });
    assert.fail('it should have thrown');
  } catch (err) {
    assert.ok(err instanceof ChecksBusy);
    assert.equal(err.holder.repository, 'other/repo');
    assert.match(err.message, /waiting for the checks slot held by other\/repo 007-x since /);
  }
  assert.equal(ran, false);
  held.release();
});

test('holder status: free, busy with who and since when, or stale', () => {
  const file = join(dir(), 'checks.lock');
  assert.deepEqual(checksSlotHolder({ file }), { status: 'free' });
  const slot = takeChecksSlot({ file, repository: 'acme/web', job: 'base', kind: 'base', ...fast });
  const busy = checksSlotHolder({ file });
  assert.equal(busy.status, 'busy');
  assert.equal(busy.holder.kind, 'base');
  assert.match(holderSentence(busy.holder), /acme\/web base since /);
  slot.release();
  writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 12345, repository: 'dead/repo', job: 'x', kind: 'gate', started: new Date().toISOString() }));
  assert.equal(checksSlotHolder({ file }).status, 'stale');
});

test('how long a caller waits: the env var, then checks.slot_wait_minutes, then the default', () => {
  assert.equal(checksSlotWaitMs(null, {}), 5 * 60_000);
  assert.equal(checksSlotWaitMs({ checks: { slot_wait_minutes: 2 } }, {}), 2 * 60_000);
  assert.equal(checksSlotWaitMs({ checks: { slot_wait_minutes: 2 } }, { EMINZO_CHECKS_WAIT_MS: '1500' }), 1500);
  assert.equal(checksSlotWaitMs({ checks: { slot_wait_minutes: 'many' } }, {}), 5 * 60_000);
  assert.equal(checksSlotWaitMs(null, {}, 20 * 60_000), 20 * 60_000);
});

test('slotOptions: the poll never goes under 50 ms and the caller can bound the age of a live holder', () => {
  const base = { root: '/r', config: {}, job: 'j', kind: 'base' };
  assert.equal(slotOptions({ ...base, env: { EMINZO_CHECKS_POLL_MS: '0' } }).pollMs, 50);
  assert.equal(slotOptions({ ...base, env: {} }).pollMs, 2000);
  assert.equal(slotOptions({ ...base, env: {}, maxAgeMs: 123 }).maxAgeMs, 123);
  assert.equal(slotOptions({ ...base, env: { EMINZO_CHECKS_LOCK_MAX_AGE_MS: '9' }, maxAgeMs: 123 }).maxAgeMs, 9);
  assert.equal(slotOptions({ ...base, env: {} }).maxAgeMs, 4 * 60 * 60 * 1000, 'the gate keeps four hours');
});
