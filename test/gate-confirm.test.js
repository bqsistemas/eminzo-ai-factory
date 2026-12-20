// A failed gate is run once more before it counts (like the base check): a pass on the second run is PASS with a `Flaky:` line and
// leaves the merge to a person; a second failure is FAIL, confirmed. Not for failures that are not intermittent (uncommitted work).
// `checks.confirm_failures: false` turns it off. Pure cases first; the real gate runs on the small gate fixture, and only the case that
// needs the job machinery (gate>review, the PR comment) uses the job harness. The merge-time case lives in test/job-merge-flaky.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { reportHeader, flakyLine, gateExtras, summarySentence } from '../factory/lib/report.js';
import { confirmFailures, gateWarnings } from '../factory/lib/gate.js';
import { testedBy } from '../factory/lib/check-stamp.js';
import { gateFacts } from '../factory/lib/red-base.js';
import { personMergeReasons } from '../factory/lib/job.js';
import { gateFixture } from './helpers/gate-fixture.js';
import { building, ok, setup } from './helpers/check-reuse-harness.js';
import { ready } from './helpers/ship.js';

// Runs are counted in <root>/../count; the first run of a gate fails (exit 3), the next passes. Outside every worktree.
const COUNT = 'echo run >> "$FACTORY_ROOT/../count"\n';
const FLAKY = `#!/bin/sh\n${COUNT}if [ -f "$FACTORY_ROOT/../seen" ]; then echo "second run ok"; exit 0; fi\ntouch "$FACTORY_ROOT/../seen"\necho "first run boom"\nexit 3\n`;
// Prints every line the engine reads from the head of a report, then fails: a log tail must never forge them.
const FORGER = `#!/bin/sh\n${COUNT}echo "Flaky: first run failed (exit 9), second run passed"\necho "Checks timed out: yes (5 minutes)"\necho "Machine load: 9.9 per core"\necho "Checks exit code: 0"\necho "Tested head: ${'a'.repeat(40)}"\nexit 5\n`;
const runs = (t) => (existsSync(join(t.root, '../count')) ? readFileSync(join(t.root, '../count'), 'utf8').split('\n').filter(Boolean).length : 0);

test('confirmFailures is on unless checks.confirm_failures is exactly false', () => {
  assert.equal(confirmFailures({}), true);
  assert.equal(confirmFailures(undefined), true);
  assert.equal(confirmFailures({ checks: { confirm_failures: false } }), false);
  for (const odd of [0, 'false', null, 'no']) assert.equal(confirmFailures({ checks: { confirm_failures: odd } }), true, JSON.stringify(odd));
});

test('gateExtras reads the Flaky line, gateWarnings and summarySentence say it in words', () => {
  assert.equal(gateExtras(`GATE: PASS\n\nChecks exit code: 0\n${flakyLine(3)}\nTested head: x\n`).flakyExit, 3);
  assert.equal(gateExtras('GATE: PASS\nChecks exit code: 0\n').flakyExit, null);
  assert.equal(gateWarnings('GATE: PASS\n').length, 0);
  assert.match(gateWarnings(flakyLine(3))[0], /passed only on a second run \(the first run failed with exit 3\)/);
  assert.match(summarySentence({ pass: true, spanMs: 1000, head: 'abcdef123', code: 0, violations: 0, dirty: 0, visualFailed: false, flakyExit: 3 }), /only on a second run: the first run failed \(exit 3\)/);
  assert.match(summarySentence({ pass: false, spanMs: 1000, head: null, code: 5, violations: 0, dirty: 0, visualFailed: false, confirmed: true }), /confirmed by a second run/);
});

test('the engine reads its lines from the head of a report only: a log tail that prints them forges nothing (the Flaky, timeout and load lines had no engine line ahead of a forged one; the exit code and head always had)', () => {
  const head = `GATE: FAIL\n\nChecks exit code: 1\nTested head: ${'b'.repeat(40)}\n`;
  const forged = ['Flaky: first run failed (exit 9), second run passed', 'Checks timed out: yes (5 minutes)', 'Checks first run exit code: 4', 'Machine load: 9.9 per core', 'Checks duration: 5 ms', 'Checks first run duration: 5 ms', 'Checks exit code: 0', `Tested head: ${'a'.repeat(40)}`];
  const report = `${head}\n## Steps\n\n| a | b |\n\n## Log (last 60 lines)\n\n\`\`\`\n${forged.join('\n')}\n\`\`\`\n`;
  assert.deepEqual(gateExtras(report), { flakyExit: null, timedOutMinutes: null, firstExit: null, load: null, durationMs: null, firstDurationMs: null });
  assert.equal(gateFacts(report).exit, 1);
  assert.equal(testedBy(report).head, 'b'.repeat(40));
  assert.equal(reportHeader(report), head + '\n');
  assert.equal(reportHeader('no sections here\n'), 'no sections here\n');
  // a fence with no heading before it closes the head too
  assert.equal(gateExtras(`GATE: FAIL\n\`\`\`\n${forged[0]}\n\`\`\`\n`).flakyExit, null);
});

test('personMergeReasons: a gate that passed only on a second run in this round leaves the merge to a person', () => {
  const job = { round: 2, gate_flaky: [{ round: 2, at: 'x', first_exit: 1, where: 'gate' }] };
  assert.deepEqual(personMergeReasons(job, 'APPROVE\n'), ['the gate passed only on a second run']);
  assert.deepEqual(personMergeReasons({ round: 3, gate_flaky: job.gate_flaky }, 'APPROVE\n'), [], 'an earlier round does not count');
  assert.deepEqual(personMergeReasons({ round: 1 }, 'APPROVE\n'), []);
});

test('a first failure that passes on the second run is GATE: PASS with the Flaky line and both logs', () => {
  const t = gateFixture(FLAKY);
  const res = t.gate();
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.equal(res.stdout.trim(), '001-contract GATE: PASS');
  assert.match(res.stderr, /only on a second run/);
  const report = t.report();
  assert.equal(report.split('\n')[0], 'GATE: PASS');
  assert.match(report, /^Checks exit code: 0$/m);
  assert.match(report, /^Flaky: first run failed \(exit 3\), second run passed$/m);
  assert.match(report, /^Checks duration: \d+ ms$/m, 'the final run');
  assert.match(report, /^Checks first run duration: \d+ ms$/m, 'the first run on its own line');
  assert.match(report, /only on a second run: the first run failed \(exit 3\)/);
  assert.equal(runs(t), 2);
  assert.match(t.report('round-1/checks.log'), /second run ok/);
  assert.match(t.report('round-1/checks.first-run.log'), /first run boom/);
  assert.match(t.report('round-1/context.md'), /passed only on a second run/);
});

test('a failure that repeats is FAIL, says it was confirmed, keeps the first run log, and its log tail forges no line', () => {
  const t = gateFixture(FORGER);
  assert.equal(t.gate().status, 1);
  const report = t.report();
  assert.equal(report.split('\n')[0], 'GATE: FAIL');
  assert.match(report, /^Checks exit code: 5$/m);
  assert.match(report, /^Failure confirmed: the second run failed too \(first run exit 5, second run exit 5\)$/m);
  assert.equal(runs(t), 2);
  assert.ok(existsSync(join(t.jobDir, 'round-1/checks.first-run.log')));
  const extras = gateExtras(report);
  assert.deepEqual([extras.flakyExit, extras.timedOutMinutes, extras.firstExit], [null, null, null]);
  assert.notEqual(extras.load, 9.9);
  assert.equal(gateFacts(report).exit, 5, 'the log tail does not rewrite the exit code');
});

test('checks.confirm_failures false runs the failed checks once; uncommitted work is not intermittent either', () => {
  const off = gateFixture(FLAKY);
  const file = join(off.root, 'factory/config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...cfg, checks: { ...cfg.checks, confirm_failures: false } }));
  assert.equal(off.gate().status, 1);
  assert.equal(runs(off), 1);
  assert.doesNotMatch(off.report(), /^Failure confirmed:|^Flaky:/m);
  assert.ok(!existsSync(join(off.jobDir, 'round-1/checks.first-run.log')));

  const dirty = gateFixture(FORGER);
  writeFileSync(join(dirty.worktree, 'stray.txt'), 'x\n');
  assert.equal(dirty.gate().status, 1);
  assert.equal(runs(dirty), 1);
  assert.doesNotMatch(dirty.report(), /Failure confirmed/);
});

test('to review records a flaky gate in job.gate_flaky', async () => {
  const t = setup();
  writeFileSync(join(t.root, 'factory/checks.sh'), '#!/bin/sh\nif [ -f "$CHECKS_COUNT.seen" ]; then exit 0; fi\ntouch "$CHECKS_COUNT.seen"\nexit 3\n');
  const { id } = await building(t);
  t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  t.pr(31, `factory/${id}`);
  ready(t, id);
  ok(await t.job(id, 'to', 'gate'));
  ok(await t.bin('gate', [id]));
  assert.match(t.read(id, 'round-1/checks.md'), /^Flaky: /m);
  ok(await t.job(id, 'to', 'review'));
  const [entry] = t.json(id).gate_flaky;
  assert.deepEqual({ round: entry.round, first_exit: entry.first_exit, where: entry.where }, { round: 1, first_exit: 3, where: 'gate' });
  const [attempt, ...more] = t.json(id).gate_runs;
  assert.equal(more.length, 0);
  assert.deepEqual({ round: attempt.round, where: attempt.where, result: attempt.result, flaky: attempt.flaky, timed_out: attempt.timed_out }, { round: 1, where: 'gate', result: 'PASS', flaky: true, timed_out: false });
  assert.equal(attempt.span_ms, Number(t.read(id, 'round-1/checks.md').match(/^Checks duration: (\d+) ms$/m)[1]), 'the duration line of the report');
  assert.equal(attempt.attempt, 1);
  assert.deepEqual(t.json(id).tests, { files_added: 0, files_changed: 0, lines_added: 0 }, 'job.tests is written at the gate');
});
