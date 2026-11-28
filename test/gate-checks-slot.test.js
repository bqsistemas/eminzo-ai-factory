// The gate takes the machine-wide checks slot around the full checks. A busy slot is not a failure: the gate runs nothing,
// leaves the job where it is and exits with a status the orchestrator recognizes, so the next run pass tries again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { gateFixture } from './helpers/gate-fixture.js';

const lockFile = () => join(mkdtempSync(join(tmpdir(), 'gate-slot-')), 'checks.lock');
const withSlot = (t, file, extra = {}) => { Object.assign(t.env, { EMINZO_CHECKS_LOCK: file, EMINZO_CHECKS_WAIT_MS: '300', EMINZO_CHECKS_POLL_MS: '30', ...extra }); return t; };
const STARTED = new Date(Date.now() - 60_000).toISOString();
const busyRecord = () => JSON.stringify({ pid: process.pid, repository: 'other/repo', job: '007-other', kind: 'gate', started: STARTED });

test('a busy slot: no checks, no report, the job stays at gate, exit 4 and the waiting line', () => {
  const file = lockFile();
  const marker = join(mkdtempSync(join(tmpdir(), 'gate-slot-')), 'ran');
  const t = withSlot(gateFixture(`#!/bin/sh\necho ran >> "${marker}"\nexit 0\n`), file);
  writeFileSync(file, busyRecord());
  const before = readFileSync(join(t.jobDir, 'job.json'), 'utf8');
  const res = t.gate();
  assert.equal(res.status, 4, res.stderr);
  assert.ok(res.stdout.startsWith(`001-contract GATE: WAITING for the checks slot held by other/repo 007-other since ${STARTED}`), res.stdout);
  assert.equal(existsSync(marker), false, 'checks.sh did not run');
  assert.equal(existsSync(join(t.jobDir, 'round-1/checks.md')), false, 'no report that could be read as an answer');
  assert.equal(readFileSync(join(t.jobDir, 'job.json'), 'utf8'), before, 'job.json untouched');
  assert.equal(readFileSync(file, 'utf8'), busyRecord(), 'the holder\'s lock is still there');
});

test('a free slot: the checks run holding it, and it is released after a pass', () => {
  const file = lockFile();
  const seen = join(mkdtempSync(join(tmpdir(), 'gate-slot-')), 'seen');
  const t = withSlot(gateFixture(`#!/bin/sh\ncat "${file}" > "${seen}"\necho >> "${seen}"\necho "$EMINZO_CHECKS_LOCK" >> "${seen}"\nexit 0\n`), file);
  const res = t.gate();
  assert.equal(res.status, 0, res.stderr);
  const [record, env] = readFileSync(seen, 'utf8').split('\n');
  const held = JSON.parse(record);
  assert.equal(held.kind, 'gate');
  assert.equal(held.job, '001-contract');
  assert.equal(held.pid > 0, true);
  assert.equal(env, 'off', 'a gate started inside the checks must not wait for its parent');
  assert.equal(existsSync(file), false, 'released');
  assert.match(t.report(), /^GATE: PASS$/m);
});

test('the slot is released when the checks fail', () => {
  const file = lockFile();
  const t = withSlot(gateFixture('#!/bin/sh\necho nope\nexit 3\n'), file);
  const res = t.gate();
  assert.equal(res.status, 1, res.stderr);
  assert.equal(existsSync(file), false);
});

test('a dead holder lock does not stop the gate', () => {
  const file = lockFile();
  const t = withSlot(gateFixture(), file, { EMINZO_CHECKS_WAIT_MS: '5000' });
  writeFileSync(file, JSON.stringify({ pid: 2 ** 22 + 99, repository: 'dead/repo', job: 'x', kind: 'gate', started: new Date().toISOString() }));
  const res = t.gate();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(existsSync(file), false);
});

test('with the slot off the gate behaves as before', () => {
  const t = withSlot(gateFixture(), 'off');
  assert.equal(t.gate().status, 0);
});
