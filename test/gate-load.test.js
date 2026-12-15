// The gate records how busy the machine was when the checks started (`Machine load: <n> per core`) and, above BUSY_LOAD_PER_CORE, says so
// in checks.md and on its output. Informational: the verdict never changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { gate } from '../factory/lib/gate.js';
import { BUSY_LOAD_PER_CORE, busySentence, durationLine, firstDurationLine, gateExtras, loadLine, loadPerCore } from '../factory/lib/report.js';
import { GATE_RUNS_KEPT, GROWTH_MIN_JOBS, GROWTH_RATIO, GROWTH_WINDOW, flakyJobs, gateGrowth, gateRunFrom, gateSample, gateStats, jobGateSpan, keepGateRuns, medianGateSpan, refList } from '../factory/lib/gate-runs.js';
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
  return { pass, notes, text: t.report(), context: t.report('round-1/context.md') };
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
  assert.match(quiet.text, /^Checks duration: \d+ ms$/m);
  assert.doesNotMatch(quiet.text, /first run duration/);
  assert.match(quiet.context, /## Tests and gate\n\nInformational: nothing here blocks the gate\.\n\n- This gate: \d+s, machine load 0\.4 per core\.\n- Not enough earlier jobs to compare the gate with \(0 of 3\)\./);
  assert.doesNotMatch(quiet.text, /busy/);
  assert.deepEqual(quiet.notes, []);
  const unknown = run(null);
  assert.doesNotMatch(unknown.text, /Machine load|busy/);
});

test('the duration lines round-trip through gateExtras, and only from the head of the report', () => {
  const head = `GATE: PASS\n${durationLine(857000.4)}\n${firstDurationLine(120000)}\n`;
  assert.deepEqual([gateExtras(head).durationMs, gateExtras(head).firstDurationMs], [857000, 120000]);
  assert.equal(gateExtras('GATE: PASS\n').durationMs, null);
  assert.equal(gateExtras('GATE: PASS\n\n## Log\n\n```\nChecks duration: 5 ms\n```\n').durationMs, null, 'a test that prints the line forges nothing');
});

const AT = '2026-12-15T10:00:00.000Z';
const ran = (ms, extra = '') => `GATE: PASS\nChecks exit code: 0\n${durationLine(ms)}\n${extra}`;

test('gateRunFrom: one entry per attempt; nothing when nothing ran; several repositories add up', () => {
  const entry = gateRunFrom([`${ran(5000)}${loadLine(0.8)}\n`], { round: 2, attempt: 2, where: 'gate', result: 'PASS', ranAt: AT });
  assert.deepEqual(entry, { round: 2, attempt: 2, where: 'gate', result: 'PASS', span_ms: 5000, load: 0.8, flaky: false, timed_out: false, ran_at: AT });
  assert.equal(gateRunFrom(['GATE: PASS\nChecks skipped: only documentation changed (1 file)\n'], { round: 1, attempt: 1, where: 'gate', result: 'PASS', ranAt: AT }), null);
  assert.equal(gateRunFrom([null, 'GATE: PASS\n'], { round: 1, attempt: 1, where: 'merge', result: 'PASS', ranAt: AT }), null, 'a reused report has no duration');
  const flaky = gateRunFrom([`${ran(4000, 'Flaky: first run failed (exit 1), second run passed\n')}${firstDurationLine(1000)}\n`, `${ran(6000)}Machine load: 2.5 per core\n`, 'GATE: FAIL\nChecks timed out: yes (30 minutes)\nChecks duration: 1000 ms\n'], { round: 1, attempt: 1, where: 'merge', result: 'FAIL', ranAt: AT });
  assert.deepEqual([flaky.span_ms, flaky.load, flaky.flaky, flaky.timed_out], [11000, 2.5, true, true]);
});

test('keepGateRuns keeps the last entries; medianGateSpan takes each job\'s last normal-load pass and skips the busy ones', () => {
  const runs = Array.from({ length: GATE_RUNS_KEPT + 5 }, (_, i) => ({ round: 1, attempt: i }));
  const kept = keepGateRuns(runs.slice(0, -1), runs.at(-1));
  assert.equal(kept.length, GATE_RUNS_KEPT);
  assert.equal(kept.at(-1).attempt, GATE_RUNS_KEPT + 4);
  const r = (span_ms, extra = {}) => ({ where: 'gate', result: 'PASS', span_ms, load: 0.5, ...extra });
  const jobs = [
    { id: '001-a', gate_runs: [r(100), r(300)] },
    { id: '002-b', gate_runs: [r(500, { load: 3 }), r(900, { result: 'FAIL' })] },
    { id: '003-c', gate_runs: [r(700, { load: null })] },
    { id: '004-d', gate_runs: [r(50, { flaky: true })] },
    { id: '005-e' },
    { id: '006-f', gate_runs: [r(900)] },
    { id: '007-self', gate_runs: [r(99999)] },
  ];
  assert.deepEqual(medianGateSpan(jobs, { exclude: '007-self' }), { median: 700, jobs: 3 }, 'a busy, a failed and a flaky run are left out');
  assert.deepEqual(medianGateSpan(jobs.slice(0, 3), {}), { median: null, jobs: 2 }, 'below 3 jobs there is no median, only the count');
  assert.deepEqual(medianGateSpan([], {}), { median: null, jobs: 0 });
});

test('gateStats skips jobs without gate_runs or tests (never zero), counts flaky and timed-out runs, and says how many jobs each number covers', () => {
  const r = (span_ms, extra = {}) => ({ where: 'gate', result: 'PASS', span_ms, load: 0.5, ...extra });
  const old = { id: '001-old' };
  const jobs = [
    old,
    { id: '002-a', gate_runs: [r(100)], tests: { files_added: 1, files_changed: 0, lines_added: 10 } },
    { id: '003-b', gate_runs: [r(900, { load: 3 }), r(30, { flaky: true }), r(40, { timed_out: true })], tests: { files_added: 3, files_changed: 1, lines_added: 50 } },
    { id: '004-c', gate_runs: [r(300)], tests: { files_added: 0, files_changed: 2, lines_added: 0 } },
    { id: '005-d', gate_runs: [r(500)] },
  ];
  assert.deepEqual(gateStats(jobs), {
    gate_duration: { median_ms: 200, jobs: 4 }, // 100, 40 (the busy and the flaky run of 003 are out), 300, 500
    gate_runs: { jobs: 4, runs: 6, flaky: 1, timed_out: 1 },
    tests_added: { files_median: 1, lines_median: 10, jobs: 3 },
  });
  assert.deepEqual(gateStats([old]), {
    gate_duration: { median_ms: null, jobs: 0 }, gate_runs: { jobs: 0, runs: 0, flaky: 0, timed_out: 0 }, tests_added: { files_median: null, lines_median: null, jobs: 0 },
  });
});

/** Samples with the given durations (ms), ids numbered from `from`, finished one day apart in id order. */
const samples = (spans, from = 1, extra = () => ({})) => spans.map((span_ms, i) => {
  const id = `${String(from + i).padStart(3, '0')}-j`;
  return { id, ref: `#${from + i}`, finished: new Date(Date.UTC(2026, 0, from + i)).toISOString(), span_ms, lines_added: null, flaky: false, flaky_runs: 0, ...extra(i) };
});

test('gateSample takes a job\'s clean gate span, test lines, flaky runs, reference and finish time from its job.json; a job without the fields has none', () => {
  const run = (span_ms, extra = {}) => ({ where: 'gate', result: 'PASS', span_ms, load: 0.5, ...extra });
  assert.deepEqual(gateSample({ id: '001-a', issue: 7, finished: '2026-01-02T00:00:00Z', gate_runs: [run(70), run(80, { flaky: true })], tests: { files_added: 1, files_changed: 0, lines_added: 25 } }),
    { id: '001-a', ref: '#7', finished: '2026-01-02T00:00:00Z', span_ms: 70, lines_added: 25, flaky: true, flaky_runs: 1 });
  assert.deepEqual(gateSample({ id: '002-old' }), { id: '002-old', ref: '002', finished: null, span_ms: null, lines_added: null, flaky: false, flaky_runs: 0 });
});

test('malformed gate_runs and tests in a job.json are skipped by jobGateSpan, gateStats and gateSample, never thrown on', () => {
  const bad = [
    { id: '001-a', gate_runs: 'x', tests: 'y' },
    { id: '002-b', gate_runs: [null, 'x', 5, { where: 'gate', result: 'PASS', span_ms: 'slow' }], tests: null },
    { id: '003-c', gate_runs: { 0: {} }, tests: { files_added: 'a', lines_added: null } },
    { id: '004-d', gate_runs: [], tests: [] },
  ];
  for (const j of bad) {
    assert.equal(jobGateSpan(j), null);
    assert.deepEqual([gateSample(j).span_ms, gateSample(j).lines_added, gateSample(j).flaky], [null, null, false]);
  }
  assert.deepEqual(gateStats(bad), {
    gate_duration: { median_ms: null, jobs: 0 }, gate_runs: { jobs: 1, runs: 1, flaky: 0, timed_out: 0 }, tests_added: { files_median: null, lines_median: null, jobs: 0 },
  }, 'only job 002 has run objects; an empty gate_runs is not a job with runs');
});

test('gateGrowth: the newest window against the one before; it says grew at the ratio, not below, and not with too few jobs in either window', () => {
  const before = Array(GROWTH_WINDOW).fill(100);
  const at = (factor) => gateGrowth(samples([...before, ...Array(GROWTH_WINDOW).fill(100 * factor)]));
  assert.equal(at(GROWTH_RATIO).grew, true, 'exactly the ratio counts');
  assert.equal(at(GROWTH_RATIO - 0.1).grew, false, 'below the ratio does not');
  assert.deepEqual([at(2).recent, at(2).before, at(2).ratio], [{ jobs: GROWTH_WINDOW, median: 200 }, { jobs: GROWTH_WINDOW, median: 100 }, 2]);
  // The recent window takes the newest 8, so the window before is what is left: exactly the minimum is enough, one less is no answer.
  const sized = (older, newer) => gateGrowth(samples([...Array(older).fill(100), ...Array(newer).fill(300)]));
  assert.equal(sized(GROWTH_MIN_JOBS, GROWTH_WINDOW).grew, true);
  assert.equal(sized(GROWTH_MIN_JOBS - 1, GROWTH_WINDOW), null, 'the window before holds fewer than the minimum');
  assert.equal(sized(0, GROWTH_WINDOW), null, 'one window only');
  assert.equal(gateGrowth(samples([...Array(GROWTH_WINDOW).fill(0), ...Array(GROWTH_WINDOW).fill(300)])), null, 'a before-median of 0 gives no ratio');
  // Jobs without a duration (old, busy, flaky) are skipped, not counted as fast: they do not fill a window or move the medians.
  const gaps = [...samples(before), { id: '009-gap', finished: '2026-01-09T12:00:00Z', span_ms: null }, ...samples(Array(GROWTH_WINDOW).fill(300), 10)];
  assert.deepEqual(gateGrowth(gaps).recent, { jobs: GROWTH_WINDOW, median: 300 });
  assert.equal(gateGrowth(gaps).before.median, 100);
});

test('the windows follow the finish time, not the job number: an old issue finished yesterday is recent, a new one finished long ago is not', () => {
  const day = (n) => new Date(Date.UTC(2026, 5, n)).toISOString();
  const list = [
    ...samples(Array(GROWTH_WINDOW).fill(100), 100, (i) => ({ finished: day(1 + i) })), // high numbers, finished first
    ...samples(Array(GROWTH_WINDOW).fill(300), 1, (i) => ({ finished: day(10 + i) })), // low numbers, finished last
  ];
  const g = gateGrowth(list);
  assert.deepEqual([g.grew, g.recent.median, g.before.median], [true, 300, 100]);
  assert.deepEqual(gateGrowth([...list].reverse()), g, 'the order of the list does not matter');
  // No finish time: sorts among the oldest, by job number.
  const undated = samples([...Array(GROWTH_MIN_JOBS).fill(100), ...Array(GROWTH_WINDOW).fill(300)], 1, () => ({ finished: null }));
  assert.equal(gateGrowth(undated).grew, true);
});

test('gateGrowth names the refs of the recent jobs that added the most test lines, most first, ties by job number; none for jobs that added none', () => {
  const lines = [5, 0, 90, 40, 90, null, 10, 70];
  const recent = samples(Array(GROWTH_WINDOW).fill(300), GROWTH_WINDOW + 1, (i) => ({ lines_added: lines[i] }));
  const g = gateGrowth([...samples(Array(GROWTH_WINDOW).fill(100), 1, () => ({ lines_added: 999 })), ...recent]);
  assert.deepEqual(g.top, ['#11', '#13', '#16', '#12', '#15', '#9'], 'the older window is ignored');
  assert.equal(refList(g.top), '#11, #13, #16 and 3 more');
  assert.deepEqual(gateGrowth([...samples(Array(GROWTH_WINDOW).fill(100)), ...samples(Array(GROWTH_WINDOW).fill(300), GROWTH_WINDOW + 1)]).top, []);
});

test('flakyJobs: only the newest 16 jobs count, two are needed, one is not enough, newest first', () => {
  const flaky = (...at) => samples(Array(5).fill(100), 1, (i) => ({ flaky: at.includes(i) }));
  assert.deepEqual(flakyJobs(flaky(1)), []);
  assert.deepEqual(flakyJobs(flaky(1, 3)).map((s) => s.id), ['004-j', '002-j']);
  assert.deepEqual(flakyJobs(flaky()), []);
  const old = samples(Array(2 * GROWTH_WINDOW + 2).fill(100), 1, (i) => ({ flaky: i < 2 }));
  assert.deepEqual(flakyJobs(old), [], 'two flaky jobs long ago, then sixteen clean ones: nothing');
  assert.equal(flakyJobs(samples(Array(2 * GROWTH_WINDOW).fill(100), 1, (i) => ({ flaky: i < 2 }))).length, 2, 'the same two inside the window fire');
  assert.equal(refList(['#1', '#2', '#3']), '#1, #2, #3');
  assert.equal(refList(['#1', '#2', '#3', '#4']), '#1, #2, #3 and 1 more');
});

test('a malformed job.json in the history changes no verdict: the block falls back to its no-history line', () => {
  const t = gateFixture();
  mkdirSync(join(t.root, 'factory/jobs/002-broken'), { recursive: true });
  writeFileSync(join(t.root, 'factory/jobs/002-broken/job.json'), '{ not json');
  mkdirSync(join(t.root, 'factory/jobs/003-odd'), { recursive: true });
  writeFileSync(join(t.root, 'factory/jobs/003-odd/job.json'), JSON.stringify({ id: '003-odd', gate_runs: 'nope' }));
  const job = JSON.parse(readFileSync(join(t.jobDir, 'job.json'), 'utf8'));
  assert.equal(gate(t.root, job, join(t.jobDir, 'round-1/checks.md'), { load: 0.4 }), true);
  assert.match(t.report('round-1/context.md'), /Not enough earlier jobs to compare the gate with \(0 of 3\)/);
});
