// A failed gate is run once more before it counts (like the base check): a pass on the second run is PASS with a `Flaky:` line and
// leaves the merge to a person; a second failure is FAIL, confirmed. Not for failures that are not intermittent (uncommitted work).
// `checks.confirm_failures: false` turns it off. Real gate and fake-gh harness (test/helpers/check-reuse-harness.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { confirmFailures, gateWarnings } from '../factory/lib/gate.js';
import { personMergeReasons } from '../factory/lib/job.js';
import { flakyLine, gateExtras, summarySentence } from '../factory/lib/report.js';
import { building, ok, setup } from './helpers/check-reuse-harness.js';

// Fails (exit 3) on the first run of a gate, passes on the next: the marker lives next to the checks counter, outside every worktree.
const FLAKY = '#!/bin/sh\necho run >> "$CHECKS_COUNT"\nif [ -f "$CHECKS_COUNT.seen" ]; then echo "second run ok"; exit 0; fi\ntouch "$CHECKS_COUNT.seen"\necho "first run boom"\nexit 3\n';
const BROKEN = '#!/bin/sh\necho run >> "$CHECKS_COUNT"\necho "always boom"\nexit 5\n';

async function atGate(t, checks, config) {
  writeFileSync(join(t.root, 'factory/checks.sh'), checks);
  if (config) {
    const file = join(t.root, 'factory/config.json');
    const cfg = JSON.parse(readFileSync(file, 'utf8'));
    writeFileSync(file, JSON.stringify({ ...cfg, checks: { ...cfg.checks, ...config } }));
  }
  const { id, worktree } = await building(t);
  t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  t.pr(31, `factory/${id}`);
  ok(await t.job(id, 'to', 'gate'));
  return { id, worktree };
}

test('confirmFailures is on unless checks.confirm_failures is exactly false', () => {
  assert.equal(confirmFailures({}), true);
  assert.equal(confirmFailures(undefined), true);
  assert.equal(confirmFailures({ checks: { confirm_failures: false } }), false);
  for (const odd of [0, 'false', null, 'no']) assert.equal(confirmFailures({ checks: { confirm_failures: odd } }), true, JSON.stringify(odd));
});

test('gateExtras reads the Flaky line, gateWarnings and summarySentence say it in words', () => {
  assert.deepEqual(gateExtras(`GATE: PASS\n\nChecks exit code: 0\n${flakyLine(3)}\nTested head: x\n`), { flakyExit: 3 });
  assert.deepEqual(gateExtras('GATE: PASS\nChecks exit code: 0\n'), { flakyExit: null });
  assert.equal(gateWarnings('GATE: PASS\n').length, 0);
  assert.match(gateWarnings(flakyLine(3))[0], /passed only on a second run \(the first run failed with exit 3\)/);
  assert.match(summarySentence({ pass: true, spanMs: 1000, head: 'abcdef123', code: 0, violations: 0, dirty: 0, visualFailed: false, flakyExit: 3 }), /only on a second run: the first run failed \(exit 3\)/);
  assert.match(summarySentence({ pass: false, spanMs: 1000, head: null, code: 5, violations: 0, dirty: 0, visualFailed: false, confirmed: true }), /confirmed by a second run/);
});

test('personMergeReasons: a gate that passed only on a second run in this round leaves the merge to a person', () => {
  const job = { round: 2, gate_flaky: [{ round: 2, at: 'x', first_exit: 1, where: 'gate' }] };
  assert.deepEqual(personMergeReasons(job, 'APPROVE\n'), ['the gate passed only on a second run']);
  assert.deepEqual(personMergeReasons({ round: 3, gate_flaky: job.gate_flaky }, 'APPROVE\n'), [], 'an earlier round does not count');
  assert.deepEqual(personMergeReasons({ round: 1 }, 'APPROVE\n'), []);
});

test('a first failure that passes on the second run is GATE: PASS with the Flaky line, both logs, and to review records it', async () => {
  const t = setup();
  const { id } = await atGate(t, FLAKY);
  const res = await t.bin('gate', [id]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(res.stdout.trim(), `${id} GATE: PASS`);
  assert.match(res.stderr, /only on a second run/);
  const report = t.read(id, 'round-1/checks.md');
  assert.equal(report.split('\n')[0], 'GATE: PASS');
  assert.match(report, /^Checks exit code: 0$/m);
  assert.match(report, /^Flaky: first run failed \(exit 3\), second run passed$/m);
  assert.match(report, /only on a second run: the first run failed \(exit 3\)/);
  assert.equal(t.runs(), 2);
  assert.match(t.read(id, 'round-1/checks.log'), /second run ok/);
  assert.match(t.read(id, 'round-1/checks.first-run.log'), /first run boom/);
  assert.match(t.read(id, 'round-1/context.md'), /passed only on a second run/);

  ok(await t.job(id, 'to', 'review'));
  const job = t.json(id);
  assert.equal(job.gate_flaky.length, 1);
  assert.deepEqual({ round: job.gate_flaky[0].round, first_exit: job.gate_flaky[0].first_exit, where: job.gate_flaky[0].where }, { round: 1, first_exit: 3, where: 'gate' });
});

test('a failure that repeats is FAIL, says it was confirmed, and keeps the first run log', async () => {
  const t = setup();
  const { id } = await atGate(t, BROKEN);
  const res = await t.bin('gate', [id]);
  assert.equal(res.status, 1);
  const report = t.read(id, 'round-1/checks.md');
  assert.equal(report.split('\n')[0], 'GATE: FAIL');
  assert.match(report, /^Checks exit code: 5$/m);
  assert.match(report, /^Failure confirmed: the second run failed too \(first run exit 5, second run exit 5\)$/m);
  assert.match(report, /confirmed by a second run/);
  assert.doesNotMatch(report, /^Flaky:/m);
  assert.equal(t.runs(), 2);
  assert.ok(existsSync(t.path(id, 'round-1/checks.first-run.log')));
});

test('checks.confirm_failures false runs the failed checks once, as before', async () => {
  const t = setup();
  const { id } = await atGate(t, FLAKY, { confirm_failures: false });
  assert.equal((await t.bin('gate', [id])).status, 1);
  assert.equal(t.runs(), 1);
  const report = t.read(id, 'round-1/checks.md');
  assert.doesNotMatch(report, /^Failure confirmed:|^Flaky:/m);
  assert.ok(!existsSync(t.path(id, 'round-1/checks.first-run.log')));
});

test('uncommitted work is not intermittent: the gate fails without a second run', async () => {
  const t = setup();
  const { id, worktree } = await atGate(t, BROKEN);
  writeFileSync(join(worktree, 'stray.txt'), 'x\n');
  assert.equal((await t.bin('gate', [id])).status, 1);
  assert.equal(t.runs(), 1);
  assert.doesNotMatch(t.read(id, 'round-1/checks.md'), /Failure confirmed/);
});

test('a passing run is not repeated and its report has no Flaky line', async () => {
  const t = setup();
  const { id } = await atGate(t, '#!/bin/sh\necho run >> "$CHECKS_COUNT"\n');
  assert.equal((await t.bin('gate', [id])).status, 0);
  assert.equal(t.runs(), 1);
  assert.doesNotMatch(t.read(id, 'round-1/checks.md'), /Flaky/);
});
