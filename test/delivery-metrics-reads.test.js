// `deliveryMetrics` reads each job once per call: job.json once, each round file at most once, and nothing
// is kept between two calls. The fixture is the one the state queries use (jobs with round files).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { deliveryMetrics } from '../factory/lib/state/delivery.js';
import { diagnosis } from '../factory/lib/state/diagnosis.js';
import { jobDetail, jobRoundsView, readJobs } from '../factory/lib/state/jobs.js';
import { periodSummary } from '../factory/lib/state/queries.js';
import { stateFixture } from './helpers/factory-state-fixture.js';

const NOW = Date.parse('2026-11-12T15:00:00Z');
const { root } = stateFixture({ now: NOW });

/** Runs `fn` while counting the files read with readFileSync, by path. */
function countReads(fn) {
  const reads = new Map();
  const original = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    reads.set(String(file), (reads.get(String(file)) ?? 0) + 1);
    return original.call(this, file, ...rest);
  };
  syncBuiltinESMExports();
  try {
    return { result: fn(), reads };
  } finally {
    fs.readFileSync = original;
    syncBuiltinESMExports();
  }
}
const readsOf = (reads, suffix) => [...reads].filter(([file]) => file.endsWith(suffix));

test('one deliveryMetrics call reads each job.json once', () => {
  const { reads } = countReads(() => deliveryMetrics(root, { now: NOW }));
  const jobs = readsOf(reads, '/job.json');
  assert.ok(jobs.length >= readJobs(root).length);
  for (const [file, n] of jobs) assert.equal(n, 1, file);
});

test('one deliveryMetrics call reads each round and job file at most once', () => {
  const { reads } = countReads(() => deliveryMetrics(root, { now: NOW, days: 30, weeks: 4 }));
  for (const [file, n] of reads) assert.ok(n <= 1, `${file} read ${n} times`);
});

test('periodSummary and diagnosis use the jobs they are given and do not read job.json', () => {
  const jobs = readJobs(root);
  const { result, reads } = countReads(() => ({ s: periodSummary(root, { now: NOW, jobs }), d: diagnosis(root, { now: NOW, jobs }) }));
  assert.equal(readsOf(reads, '/job.json').length, 0);
  assert.deepEqual(result.s, periodSummary(root, { now: NOW }));
  assert.deepEqual(result.d, diagnosis(root, { now: NOW }));
});

test('diagnosis counts the same from the lean round reads as from the full job detail', () => {
  const full = diagnosis(root, { now: NOW, from: '2020-01-01', to: '2027-01-01', detailOf: (job) => jobDetail(root, job, NOW) });
  assert.deepEqual(diagnosis(root, { now: NOW, from: '2020-01-01', to: '2027-01-01' }), full);
  assert.ok(full.jobs > 0);
});

test('two calls in a row see a job.json that changed between them', () => {
  const first = deliveryMetrics(root, { now: NOW });
  const file = join(root, 'factory/jobs/158-merged-recent/job.json');
  const job = JSON.parse(fs.readFileSync(file, 'utf8'));
  try {
    writeFileSync(file, JSON.stringify({ ...job, stage: 'rejected' }));
    const second = deliveryMetrics(root, { now: NOW });
    assert.notDeepEqual(second.current.finished, first.current.finished);
    assert.equal(second.current.finished.rejected, first.current.finished.rejected + 1);
  } finally {
    writeFileSync(file, JSON.stringify(job));
  }
  assert.deepEqual(deliveryMetrics(root, { now: NOW }), first);
});

// The lean round reads must agree with the full jobDetail on what the diagnosis counts: gate, reasons, verdicts.
const EDGE_NOW = Date.parse('2026-11-12T15:00:00Z');
const EDGE_CASES = {
  'a UTF-8 BOM': { checks: '﻿GATE: PASS\n', review: '﻿VERDICT: CHANGES\n' },
  'CRLF line endings': { checks: 'GATE: FAIL\r\n\r\nFailed.\r\n', review: 'VERDICT: CHANGES\r\n\r\n- [blocker] x\r\n' },
  'files shorter than 32 bytes': { checks: 'GATE: PASS', review: 'VERDICT: PASS' },
  'empty files': { checks: '', review: '' },
  'a multi-byte character cut at byte 32': { checks: `GATE: FAIL${'é'.repeat(11)}\n`, review: `VERDICT: PASS ${'é'.repeat(8)}\n` },
  'a longer word after the keyword': { checks: 'GATE: FAILED\n', review: 'VERDICT: CHANGESX\n' },
  'directories named like the files': { checksDir: true, reviewDir: true },
};

for (const [name, c] of Object.entries(EDGE_CASES)) {
  test(`lean and full round reads agree on ${name}`, () => {
    const dir = fs.mkdtempSync(join(tmpdir(), 'factory-lean-'));
    const folder = join(dir, 'factory/jobs/401-edge');
    const round = (n) => join(folder, `round-${n}`);
    fs.mkdirSync(round(1), { recursive: true });
    fs.mkdirSync(round(2), { recursive: true });
    for (const n of [1, 2]) {
      if (c.checksDir) fs.mkdirSync(join(round(n), 'checks.md'));
      else writeFileSync(join(round(n), 'checks.md'), c.checks);
      if (c.reviewDir) fs.mkdirSync(join(round(n), 'review-x.md'));
      else writeFileSync(join(round(n), 'review-x.md'), c.review);
    }
    const job = { issue: 401, title: 'Edge', stage: 'merged', lane: 'normal', round: 2, max_rounds: 3, history: [{ gate: 'PASS', reviews: { x: 'PASS' } }], gate: 'PASS', reviews: { x: 'PASS' }, started: '2026-11-12T10:00:00Z', finished: '2026-11-12T11:00:00Z', id: '401-edge' };
    const full = jobDetail(dir, job, EDGE_NOW);
    const lean = jobRoundsView(dir, job, EDGE_NOW);
    const pick = (rounds) => rounds.map((r) => ({ round: r.round, reason: r.reason, gate: r.gate, verdicts: Object.fromEntries(Object.entries(r.reviews).map(([lens, v]) => [lens, v.verdict])) }));
    assert.deepEqual(pick(lean.rounds), pick(full.rounds));
    assert.deepEqual(lean.cost_by_role, full.cost_by_role);
  });
}
