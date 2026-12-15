// What the gate costs, kept so it can be seen: one entry per gate attempt in job.json `gate_runs` (written only by job.js, from the
// head of the report the gate wrote). Informational: nothing here fails a gate or changes a verdict.
import { gateExtras } from './report.js';

/** The newest gate attempts a job keeps. */
export const GATE_RUNS_KEPT = 30;

/**
 * The `gate_runs` entry of one gate attempt, from the report texts of the repositories that ran (one for a single repository). Null when no
 * report says how long the checks took (nothing ran: documentation only, or a reused gate). `span_ms` adds the final runs up, `load` is
 * the busiest repository's, `flaky` and `timed_out` hold when any repository's did. `result` is the verdict the caller read.
 */
export function gateRunFrom(reports, { round, k, where, result, at }) {
  const extras = reports.filter((t) => typeof t === 'string').map(gateExtras).filter((e) => e.durationMs !== null);
  if (!extras.length) return null;
  const loads = extras.map((e) => e.load).filter((l) => l !== null);
  return {
    round, k, where, result,
    span_ms: extras.reduce((sum, e) => sum + e.durationMs, 0),
    load: loads.length ? Math.max(...loads) : null,
    flaky: extras.some((e) => e.flakyExit !== null),
    timed_out: extras.some((e) => e.timedOutMinutes !== null),
    at,
  };
}

/** `runs` plus `run`, the newest GATE_RUNS_KEPT only. */
export const keepGateRuns = (runs, run) => [...(runs ?? []), run].slice(-GATE_RUNS_KEPT);
