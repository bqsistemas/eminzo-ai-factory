// `checks.gate_timeout_minutes` (opt-in): checks that run past it are stopped, the gate says GATE: FAIL with `Checks timed out:`,
// nothing is run again, and the job goes to a person: `to build` is refused with the command to run instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { gateTimeoutMinutes } from '../factory/lib/gate.js';
import { gateExtras, summarySentence } from '../factory/lib/report.js';
import { building, ok, setup } from './helpers/check-reuse-harness.js';

// `exec` so the kill reaches the sleep itself: a grandchild would keep the output pipe open.
const HANGS = '#!/bin/sh\necho run >> "$CHECKS_COUNT"\nexec sleep 30\n';

test('gateTimeoutMinutes: a positive number, else no limit', () => {
  assert.equal(gateTimeoutMinutes({}), null);
  assert.equal(gateTimeoutMinutes(undefined), null);
  assert.equal(gateTimeoutMinutes({ checks: { gate_timeout_minutes: 45 } }), 45);
  assert.equal(gateTimeoutMinutes({ checks: { gate_timeout_minutes: 0.5 } }), 0.5);
  for (const bad of [0, -1, '30', null, true, NaN, [], {}]) assert.equal(gateTimeoutMinutes({ checks: { gate_timeout_minutes: bad } }), null, JSON.stringify(bad));
});

test('gateExtras reads the timeout line and summarySentence says it in words', () => {
  assert.equal(gateExtras('GATE: FAIL\nChecks timed out: yes (30 minutes)\n').timedOutMinutes, '30');
  assert.equal(gateExtras('GATE: FAIL\nChecks timed out: yes (1 minute)\n').timedOutMinutes, '1');
  assert.equal(gateExtras('GATE: FAIL\n').timedOutMinutes, null);
  const f = { pass: false, spanMs: 1000, head: null, code: 1, violations: 0, dirty: 0, visualFailed: false, timedOutMinutes: 30 };
  assert.match(summarySentence(f), /did not finish in 30 minutes .* a person looks at it/);
});

test('a gate past the limit fails once with Checks timed out, and to build is refused with the command to run instead', async () => {
  const t = setup();
  writeFileSync(join(t.root, 'factory/checks.sh'), HANGS);
  const file = join(t.root, 'factory/config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...cfg, checks: { ...cfg.checks, gate_timeout_minutes: 0.02 } }));
  const { id } = await building(t);
  t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  t.pr(31, `factory/${id}`);
  ok(await t.job(id, 'to', 'gate'));

  const res = await t.bin('gate', [id]);
  assert.equal(res.status, 1);
  assert.equal(res.stdout.trim(), `${id} GATE: FAIL`);
  assert.match(res.stderr, /did not finish in 0\.02 minutes .* needs a person/);
  const report = t.read(id, 'round-1/checks.md');
  assert.equal(report.split('\n')[0], 'GATE: FAIL');
  assert.match(report, /^Checks timed out: yes \(0\.02 minutes\)$/m);
  assert.match(report, /did not finish in 0\.02 minutes/);
  assert.doesNotMatch(report, /Failure confirmed|Flaky/);
  assert.equal(t.runs(), 1, 'a timeout is not run again');

  const back = await t.job(id, 'to', 'build');
  assert.notEqual(back.status, 0);
  assert.match(back.stderr, /gate timed out after 0\.02 minutes/);
  assert.match(back.stderr, /to needs-human --note "gate timed out after 0\.02 minutes"/);
  assert.equal(t.json(id).stage, 'gate', 'nothing moved');
  assert.ok(!('gate_retries' in t.json(id)) || t.json(id).gate_retries === 0, 'no retry was used');
  ok(await t.job(id, 'to', 'needs-human', '--note', 'gate timed out after 0.02 minutes'));
  assert.equal(t.json(id).stage, 'needs-human');
});
