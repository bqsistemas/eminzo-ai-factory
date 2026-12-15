// What the gate costs, kept so it can be seen: one entry per gate attempt in job.json `gate_runs` (written only by job.js, from the
// head of the report the gate wrote) and the median of the last jobs' gates. Informational: nothing here fails a gate or changes a verdict.
import { BUSY_LOAD_PER_CORE, gateExtras } from './report.js';

/** The newest gate attempts a job keeps. */
export const GATE_RUNS_KEPT = 30;

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * The `gate_runs` entry of one gate attempt, from the report texts of the repositories that ran (one for a single repository). Null when no
 * report says how long the checks took (nothing ran: documentation only, or a reused gate). `span_ms` adds the final runs up, `load` is
 * the busiest repository's, `flaky` and `timed_out` hold when any repository's did. `result` is the verdict the caller read; `attempt` is the 1-based
 * number of the run among the round's recorded runs of that `where`; `ranAt` is when the report was written (ISO).
 */
export function gateRunFrom(reports, { round, attempt, where, result, ranAt }) {
  const extras = reports.filter((t) => typeof t === 'string').map(gateExtras).filter((e) => e.durationMs !== null);
  if (!extras.length) return null;
  const loads = extras.map((e) => e.load).filter((l) => l !== null);
  return {
    round, attempt, where, result,
    span_ms: extras.reduce((sum, e) => sum + e.durationMs, 0),
    load: loads.length ? Math.max(...loads) : null,
    flaky: extras.some((e) => e.flakyExit !== null),
    timed_out: extras.some((e) => e.timedOutMinutes !== null),
    ran_at: ranAt,
  };
}

/** Gate runs the median needs before it is shown. */
export const MIN_MEDIAN_JOBS = 3;

/** `runs` plus `run`, the newest GATE_RUNS_KEPT only. */
export const keepGateRuns = (runs, run) => [...(runs ?? []), run].slice(-GATE_RUNS_KEPT);

/**
 * The median duration of the gate over `jobs` (job.json objects): each job counts once, by its newest gate that passed under normal load
 * (load below BUSY_LOAD_PER_CORE or unknown); a flaky pass is left out (its span covers only the second run). `exclude` is a job id left
 * out (the one being looked at). The median is null below MIN_MEDIAN_JOBS jobs; `jobs` is how many counted.
 * @returns {{median: number|null, jobs: number}}
 */
export function medianGateSpan(jobs, { exclude = null } = {}) {
  const spans = [];
  for (const job of jobs) {
    if (job.id === exclude || !Array.isArray(job.gate_runs)) continue;
    const pass = job.gate_runs.filter((r) => r?.where === 'gate' && r.result === 'PASS' && !r.flaky && Number.isFinite(r.span_ms) && !(r.load > BUSY_LOAD_PER_CORE));
    if (pass.length) spans.push(pass.at(-1).span_ms);
  }
  return { median: spans.length >= MIN_MEDIAN_JOBS ? median(spans) : null, jobs: spans.length };
}
