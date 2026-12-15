// The gate records how busy the machine was when the checks started (`Machine load: <n> per core`) and, above BUSY_LOAD_PER_CORE, says so
// in checks.md and on its output. Informational: the verdict never changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { gate } from '../factory/lib/gate.js';
import { BUSY_LOAD_PER_CORE, busySentence, gateExtras, loadLine, loadPerCore } from '../factory/lib/report.js';
import { gateFixture } from './helpers/gate-fixture.js';

test('loadPerCore: the 1-minute average over the cores, null where the platform has none', () => {
  assert.equal(loadPerCore({ load: 6, cores: 4 }), 1.5);
  assert.equal(loadPerCore({ load: 0, cores: 4 }), null, 'Windows reports 0');
  assert.equal(loadPerCore({ load: 3, cores: 0 }), null);
  const now = loadPerCore();
  assert.ok(now === null || now > 0, 'the real machine gives a number or nothing');
});

test('busySentence only speaks above the threshold; loadLine and gateExtras round-trip', () => {
  assert.equal(busySentence(BUSY_LOAD_PER_CORE), '');
  assert.equal(busySentence(null), '');
  assert.match(busySentence(3.44), /busy when the checks started \(load 3\.4 per core\): results may be slow or intermittent/);
  assert.equal(loadLine(3.44), 'Machine load: 3.4 per core');
  assert.equal(gateExtras(`GATE: PASS\n${loadLine(3.44)}\n`).load, 3.4);
  assert.equal(gateExtras('GATE: PASS\n').load, null);
});

function run(load) {
  const t = gateFixture();
  const job = JSON.parse(readFileSync(join(t.jobDir, 'job.json'), 'utf8'));
  const notes = [];
  const pass = gate(t.root, job, join(t.jobDir, 'round-1/checks.md'), { load, notes });
  return { pass, notes, text: t.report() };
}

test('a busy machine: the load line, the sentence and an output note, and the gate still passes', () => {
  const { pass, notes, text } = run(3.4);
  assert.equal(pass, true);
  assert.match(text, /^Machine load: 3\.4 per core$/m);
  assert.match(text, /^The machine was busy when the checks started/m);
  assert.equal(text.split('\n')[0], 'GATE: PASS');
  assert.ok(notes.some((n) => /busy/.test(n)));
});

test('a quiet machine has the load line and no sentence; an unknown load has neither', () => {
  const quiet = run(0.4);
  assert.match(quiet.text, /^Machine load: 0\.4 per core$/m);
  assert.doesNotMatch(quiet.text, /busy/);
  assert.deepEqual(quiet.notes, []);
  const unknown = run(null);
  assert.doesNotMatch(unknown.text, /Machine load|busy/);
});
