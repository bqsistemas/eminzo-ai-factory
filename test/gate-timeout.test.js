// `checks.gate_timeout_minutes` (opt-in): checks that run past it are stopped, the gate says GATE: FAIL with `Checks timed out:`,
// nothing is run again, and the job goes to a person: `to build` is refused with the command to run instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { aggregateReport, gateTimeoutMinutes } from '../factory/lib/gate.js';
import { gateExtras, summarySentence } from '../factory/lib/report.js';
import { building, ok, setup } from './helpers/check-reuse-harness.js';
import { gateFixture } from './helpers/gate-fixture.js';
import { ready } from './helpers/ship.js';

// `exec` so the kill reaches the sleep itself: a grandchild would keep the output pipe open.
const HANGS = '#!/bin/sh\necho run >> "$FACTORY_ROOT/../count"\nexec sleep 30\n';
// A real failure on the first run (exit 3), then a hang: the second run is the one that times out.
const FAILS_THEN_HANGS = '#!/bin/sh\necho run >> "$CHECKS_COUNT"\nif [ -f "$CHECKS_COUNT.seen" ]; then exec sleep 30; fi\ntouch "$CHECKS_COUNT.seen"\nexit 3\n';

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

test('a hung first run is stopped and not run again: one run, Checks timed out, no first-run line', () => {
  const t = gateFixture(HANGS);
  const file = join(t.root, 'factory/config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...cfg, checks: { ...cfg.checks, gate_timeout_minutes: 0.02 } }));
  const res = t.gate();
  assert.equal(res.status, 1);
  const report = t.report();
  assert.match(report, /^Checks timed out: yes \(0\.02 minutes\)$/m);
  assert.doesNotMatch(report, /Checks first run exit code|Failure confirmed/);
  assert.equal(readFileSync(join(t.root, '../count'), 'utf8').split('\n').filter(Boolean).length, 1, 'a timeout is not run again');
});

test('a real failure followed by a hang: both facts are in the report, to build is refused naming the first exit and the command to run instead', async () => {
  const t = setup();
  writeFileSync(join(t.root, 'factory/checks.sh'), FAILS_THEN_HANGS);
  const file = join(t.root, 'factory/config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...cfg, checks: { ...cfg.checks, gate_timeout_minutes: 0.02 } }));
  const { id } = await building(t);
  t.write(id, 'build.md', 'STATUS: READY\n\n# Build\n\n## Spec deviations\nNone\n');
  t.pr(31, `factory/${id}`);
  ready(t, id);
  ok(await t.job(id, 'to', 'gate'));

  const res = await t.bin('gate', [id]);
  assert.equal(res.status, 1);
  assert.equal(res.stdout.trim(), `${id} GATE: FAIL`);
  assert.match(res.stderr, /did not finish in 0\.02 minutes .* needs a person/);
  assert.match(t.read(id, 'round-1/checks.md'), /^Checks first run exit code: 3$/m);
  const report = t.read(id, 'round-1/checks.md');
  assert.equal(report.split('\n')[0], 'GATE: FAIL');
  assert.match(report, /^Checks timed out: yes \(0\.02 minutes\)$/m);
  assert.match(report, /did not finish in 0\.02 minutes/);
  assert.doesNotMatch(report, /Failure confirmed|Flaky/);
  assert.equal(t.runs(), 2, 'the failed first run was confirmed; the hang itself is not run again');

  const back = await t.job(id, 'to', 'build');
  assert.notEqual(back.status, 0);
  assert.match(back.stderr, /gate timed out after 0\.02 minutes \(its first run failed with exit 3 and the second one hung\)/);
  assert.match(back.stderr, /to needs-human --note "gate timed out after 0\.02 minutes"/);
  assert.equal(t.json(id).stage, 'gate', 'nothing moved');
  assert.ok(!('gate_retries' in t.json(id)) || t.json(id).gate_retries === 0, 'no retry was used');
  assert.equal(t.json(id).gate_runs, undefined, 'a refusal records nothing');
  ok(await t.job(id, 'to', 'needs-human', '--note', 'gate timed out after 0.02 minutes'));
  assert.equal(t.json(id).stage, 'needs-human');
  const [hung, ...more] = t.json(id).gate_runs;
  assert.equal(more.length, 0, 'one entry for the one report');
  assert.deepEqual({ attempt: hung.attempt, where: hung.where, result: hung.result, timed_out: hung.timed_out, round: hung.round }, { attempt: 1, where: 'gate', result: 'FAIL', timed_out: true, round: 1 });
  assert.equal(hung.span_ms, Number(report.match(/^Checks duration: (\d+) ms$/m)[1]), 'the duration line of the report');
});

test('the aggregate report of several repositories carries the first-run line of the first hung repository that had one', () => {
  const row = (name, extra) => ({ t: { name, main: false, kind: 'generated' }, pass: false, flakyExit: null, timedOutMinutes: null, firstExit: null, file: `checks-${name}.md`, head: null, skipped: false, ...extra });
  const text = aggregateReport([row('api', { timedOutMinutes: '0.02' }), row('docs', { timedOutMinutes: '0.02', firstExit: 3 }), row('web', { pass: true })], false);
  const extras = gateExtras(text);
  assert.equal(extras.timedOutMinutes, '0.02');
  assert.equal(extras.firstExit, 3);
  assert.match(text, /first run of docs had failed for real/);
  assert.equal(gateExtras(aggregateReport([row('api', { timedOutMinutes: '0.02' })], false)).firstExit, null);
});
