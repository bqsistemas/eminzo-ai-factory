// `job metrics [--last N]`: numbers about the last N jobs, read from their folders. Read-only.
//   - the share of jobs whose round-1 checks.md starts `GATE: PASS`, and rounds per job (median of job.json `round`):
//     both over jobs in a terminal stage (merged, rejected) only
//   - the share of reviews that said `VERDICT: CHANGES`, per lens
//   - minutes per kind of work, summed from job.json `time_by_kind` (jobs without it count for the rest)
//   - what the gate and the tests cost, over finished jobs that recorded them (job.json `gate_runs` and `tests`): the median gate duration
//     on normal load, flaky and timed-out gate runs, and the median test files and lines a job added. A job from before those fields
//     existed is skipped, not counted as zero, and each number says how many jobs it covers. Local jobs only: records do not carry them.
//   - lessons repeated in two or more decision.md files (see lessons.js)
// With `records` (the learning records committed in the repo) the team's jobs count too, deduplicated by job id with the
// local ones: the round-1 gate, rounds per job and lessons come from the record; per-lens rates and minutes stay local,
// because a record keeps only what went wrong. A record with no `round 1: FAIL` line counts as a round-1 pass, and only
// merged records feed the gate rate (merged and rejected feed rounds). The dashboard (`board.json`) reads local jobs only.
import { closeSync, existsSync, openSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { MIN_MEDIAN_JOBS, gateStats, median } from './gate-runs.js';
import { DEFAULT_LAST, collectLessons, compareJobIds } from './lessons.js';
import { formatSpan } from './report.js';
import { JOB_ID, readText } from './util.js';
import { continuityOf } from './worker-session.js';

const TERMINAL = new Set(['merged', 'rejected']);

/** The first line of a file read from its first bytes only; null when the file is missing. */
function headLine(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(256);
    const n = readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('utf8', 0, n).replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0];
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export const METRICS_SCHEMA_VERSION = 1;

const rate = (n, total) => (total ? Math.round((n / total) * 1000) / 1000 : null);
const round1 = (n) => Math.round(n * 10) / 10;

export { median };

/** The local job ids, oldest first. */
function localNames(root) {
  const dir = join(root, 'factory/jobs');
  return existsSync(dir) ? readdirSync(dir).filter((n) => JOB_ID.test(n)).sort(compareJobIds) : [];
}

/** The jobs of `names` (numeric order) that have a readable job.json; only those files are read. */
function readJobs(root, names) {
  const dir = join(root, 'factory/jobs');
  const jobs = [];
  for (const name of names) {
    const text = readText(join(dir, name, 'job.json'));
    if (text === null) continue;
    try {
      jobs.push({ ...JSON.parse(text), id: name });
    } catch { /* a broken job.json is skipped */ }
  }
  return jobs;
}

/** The job.json of the newest `last` local jobs, oldest first. Read-only. */
export const recentLocalJobs = (root, last = DEFAULT_LAST) => readJobs(root, localNames(root).slice(-last));

/** @returns the metrics object printed by `job metrics --json`. */
export function computeMetrics(root, last = DEFAULT_LAST, { records = [] } = {}) {
  const local = localNames(root);
  const mine = new Set(local);
  const team = records.filter((r) => r.id && !mine.has(r.id));
  const window = [...local, ...team.map((r) => r.id)].sort(compareJobIds).slice(-last);
  const inWindow = new Set(window);
  const jobs = readJobs(root, local.filter((n) => inWindow.has(n)));
  const theirs = team.filter((r) => inWindow.has(r.id));
  let passed = 0;
  let gated = 0;
  const rounds = [];
  const lenses = {};
  const minutes = {};
  const finished = [];
  // Worker recreations (attempt, worker_sessions): only a job that started a worker counts; local jobs only.
  const continuity = { jobs: 0, recreations: 0, by_reason: {} };
  for (const job of jobs) {
    const worker = continuityOf(job);
    if (worker && worker.attempts >= 1) {
      continuity.jobs += 1;
      continuity.recreations += worker.recreations;
      for (const [reason, n] of Object.entries(worker.reasons)) continuity.by_reason[reason] = (continuity.by_reason[reason] ?? 0) + n;
    }
    const folder = join(root, 'factory/jobs', job.id);
    // Round counts and the round-1 gate are only final for a finished job; a running one would skew both.
    if (TERMINAL.has(job.stage)) {
      finished.push(job);
      // A gate that failed and was retried inside round 1 left round-1/gate-fail-1.md: the first gate did not pass.
      const gate = existsSync(join(folder, 'round-1/gate-fail-1.md')) ? 'FAIL' : headLine(join(folder, 'round-1/checks.md'))?.match(/^GATE: (PASS|FAIL)\b/)?.[1];
      if (gate) { gated += 1; if (gate === 'PASS') passed += 1; }
      if (Number.isInteger(job.round) && job.round >= 1) rounds.push(job.round);
    }
    for (const entry of existsSync(folder) ? readdirSync(folder).filter((n) => /^round-\d+$/.test(n)) : []) {
      for (const f of readdirSync(join(folder, entry))) {
        const lens = f.match(/^review-([a-z][\w-]*)\.md$/)?.[1];
        if (!lens || lens === 'human') continue;
        const verdict = headLine(join(folder, entry, f))?.match(/^VERDICT: (PASS|CHANGES)\b/)?.[1];
        if (!verdict) continue;
        const l = (lenses[lens] ??= { changes: 0, total: 0 });
        l.total += 1;
        if (verdict === 'CHANGES') l.changes += 1;
      }
    }
    if (job.time_by_kind && typeof job.time_by_kind === 'object') {
      for (const [kind, value] of Object.entries(job.time_by_kind)) {
        if (!Number.isFinite(value) || value < 0) continue;
        const m = (minutes[kind] ??= { total: 0, jobs: 0 });
        m.total += value;
        m.jobs += 1;
      }
    }
  }
  for (const rec of theirs) {
    if (!TERMINAL.has(rec.outcome)) continue;
    if (rec.outcome === 'merged') { gated += 1; if (!rec.gate.some((l) => l.startsWith('round 1: FAIL'))) passed += 1; }
    if (rec.rounds >= 1) rounds.push(rec.rounds);
  }
  return {
    version: METRICS_SCHEMA_VERSION,
    last,
    jobs: jobs.length + theirs.length,
    gate_pass_round1: { passed, total: gated, rate: rate(passed, gated) },
    rounds_per_job: { median: median(rounds), jobs: rounds.length },
    ...gateStats(finished),
    changes_by_lens: Object.fromEntries(Object.entries(lenses).sort(([a], [b]) => a.localeCompare(b))
      .map(([lens, { changes, total }]) => [lens, { changes, total, rate: rate(changes, total) }])),
    minutes_by_kind: Object.fromEntries(Object.entries(minutes).sort(([a], [b]) => a.localeCompare(b))
      .map(([kind, { total, jobs: n }]) => [kind, { total: round1(total), jobs: n }])),
    worker_continuity: { ...continuity, by_reason: Object.fromEntries(Object.entries(continuity.by_reason).sort(([a], [b]) => a.localeCompare(b))) },
    repeated_lessons: collectLessons(root, last, theirs).filter((e) => e.count >= 2)
      .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key)).map((e) => ({ text: e.text, count: e.count })),
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const pct = (r) => (r === null ? 'n/a' : `${Math.round(r * 1000) / 10}%`);

/** The text form of `computeMetrics`. */
export function metricsText(m) {
  const lines = [`metrics: last ${m.last} jobs (${m.jobs} found)`];
  lines.push(`GATE: PASS in round 1: ${m.gate_pass_round1.passed}/${m.gate_pass_round1.total} (${pct(m.gate_pass_round1.rate)})`);
  lines.push(`rounds per job (median): ${m.rounds_per_job.median ?? 'n/a'}`);
  const lenses = Object.entries(m.changes_by_lens);
  const { gate_duration: gd, gate_runs: gr, tests_added: ta } = m;
  lines.push(`gate duration on normal load (median): ${gd.median_ms === null ? `n/a (${plural(gd.jobs, 'finished job')} with a clean pass, ${MIN_MEDIAN_JOBS} needed)` : `${formatSpan(gd.median_ms)} (${plural(gd.jobs, 'finished job')})`}`);
  lines.push(`gate runs flaky / timed out: ${gr.jobs ? `${gr.flaky} / ${gr.timed_out} in ${plural(gr.runs, 'run')} (${plural(gr.jobs, 'finished job')})` : 'n/a (no finished job has gate_runs)'}`);
  lines.push(`tests added per job (median): ${ta.jobs ? `${ta.files_median} files, ${ta.lines_median} lines (${plural(ta.jobs, 'finished job')})` : 'n/a (no finished job has tests)'}`);
  lines.push(`CHANGES rate per lens: ${lenses.length ? lenses.map(([l, v]) => `${l} ${v.changes}/${v.total} (${pct(v.rate)})`).join(', ') : 'n/a'}`);
  const kinds = Object.entries(m.minutes_by_kind);
  lines.push(`minutes per kind: ${kinds.length ? kinds.map(([k, v]) => `${k} ${v.total} (${v.jobs} job${v.jobs === 1 ? '' : 's'})`).join(', ') : 'n/a (no job has time_by_kind)'}`);
  const wc = m.worker_continuity;
  if (wc?.jobs) lines.push(`worker recreations: ${wc.recreations} in ${plural(wc.jobs, 'job')}${Object.keys(wc.by_reason).length ? ` (${Object.entries(wc.by_reason).map(([r, n]) => `${r} ${n}`).join(', ')})` : ''}`);
  lines.push(m.repeated_lessons.length ? 'repeated lessons:' : 'repeated lessons: none');
  for (const l of m.repeated_lessons) lines.push(`  ${l.count}x ${l.text}`);
  return lines.join('\n');
}
