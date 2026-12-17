// What the gate costs, kept so it can be seen: one entry per gate attempt in job.json `gate_runs` (written only by job.js, from the
// head of the report the gate wrote) and the median of the last jobs' gates. Informational: nothing here fails a gate or changes a verdict.
import { compareJobIds } from './lessons.js';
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

/** The duration of a job's gate for the medians: its newest gate that passed under normal load and was not flaky; null when it has none. */
export function jobGateSpan(job) {
  if (!Array.isArray(job?.gate_runs)) return null;
  const pass = job.gate_runs.filter((r) => r?.where === 'gate' && r.result === 'PASS' && !r.flaky && Number.isFinite(r.span_ms) && !(r.load > BUSY_LOAD_PER_CORE));
  return pass.length ? pass.at(-1).span_ms : null;
}

/**
 * The median duration of the gate over `jobs` (job.json objects): each job counts once, by its newest gate that passed under normal load
 * (load below BUSY_LOAD_PER_CORE or unknown); a flaky pass is left out (its span covers only the second run). `exclude` is a job id left
 * out (the one being looked at). The median is null below MIN_MEDIAN_JOBS jobs; `jobs` is how many counted.
 * @returns {{median: number|null, jobs: number}}
 */
export function medianGateSpan(jobs, { exclude = null } = {}) {
  const spans = jobs.filter((job) => job.id !== exclude).map(jobGateSpan).filter((span) => span !== null);
  return { median: spans.length >= MIN_MEDIAN_JOBS ? median(spans) : null, jobs: spans.length };
}

export { median };

/**
 * What `eminzo job metrics` says about the gate and the tests over `jobs` (the finished jobs' job.json). A job from before a field existed
 * is skipped, never counted as zero; every number says how many jobs it covers.
 */
export function gateStats(jobs) {
  const gate = medianGateSpan(jobs);
  const withRuns = jobs.filter((j) => Array.isArray(j.gate_runs) && j.gate_runs.some((r) => r && typeof r === 'object'));
  const runs = withRuns.flatMap((j) => j.gate_runs.filter((r) => r && typeof r === 'object'));
  const tests = jobs.map((j) => j.tests).filter((t) => t && Number.isFinite(t.files_added) && Number.isFinite(t.lines_added));
  return {
    gate_duration: { median_ms: gate.median, jobs: gate.jobs },
    gate_runs: { jobs: withRuns.length, runs: runs.length, flaky: runs.filter((r) => r.flaky).length, timed_out: runs.filter((r) => r.timed_out).length },
    tests_added: { files_median: median(tests.map((t) => t.files_added)), lines_median: median(tests.map((t) => t.lines_added)), jobs: tests.length },
  };
}

// --- trends across jobs --------------------------------------------------------------------------------------------------------------
// A sample is what one finished job says about its gate: { id, ref, finished, span_ms, lines_added, flaky, flaky_runs }. It comes from a
// job.json (`gateSample`) or from a learning record (learnings.js), so the learnings pull request and the diagnosis compare the same numbers.
// `ref` is how a person finds the job in text: its issue number when known, else the number its id starts with. Bare numbers, never `#<n>`: text that reaches a pull request body must not create references.

/** Jobs in each window of the growth comparison: the newest ones against the ones just before them. */
export const GROWTH_WINDOW = 8;
/** Jobs with a normal-load gate pass each window needs. Below it a median is one slow day, not a trend. */
export const GROWTH_MIN_JOBS = 5;
/**
 * How much slower the recent median must be. This value and the two above are chosen, not measured: nobody has measured how much a
 * median of 5 to 8 gates moves by itself (a busy hour, a cold cache). They are meant to be conservative: a gate that takes half as long
 * again, over at least 5 jobs on each side, only on runs under normal load, is a step worth a look; smaller moves stay quiet.
 */
export const GROWTH_RATIO = 1.5;
/** Jobs a suggestion names before saying `and <n> more` (the jobs that added the most test lines, the jobs with a flaky gate). */
export const GROWTH_NAMED = 3;
/** Jobs with a flaky gate the newest `2 * GROWTH_WINDOW` jobs need before a suggestion names them. */
export const FLAKY_MIN_JOBS = 2;

const finishedMs = (s) => {
  const ms = Date.parse(s.finished ?? '');
  return Number.isFinite(ms) ? ms : -Infinity;
};

/** `samples` oldest first by finish time (ties, and samples with no finish time among themselves, by `compareJobIds`). A new array. */
export const byFinish = (samples) => [...samples].sort((a, b) => {
  const [x, y] = [finishedMs(a), finishedMs(b)];
  return x === y ? compareJobIds(a.id, b.id) : x < y ? -1 : 1;
});

/** How a job is named in text: its issue number, else the number its id starts with (no `#`: see above). */
export const jobRef = (id, issue) => (Number.isInteger(issue) && issue > 0 ? String(issue) : /^\d+/.exec(id ?? '')?.[0] ?? String(id ?? '').slice(0, 20));

/** `refs` as text: the first GROWTH_NAMED, then `and <n> more`. */
export const refList = (refs) => `${refs.slice(0, GROWTH_NAMED).join(', ')}${refs.length > GROWTH_NAMED ? ` and ${refs.length - GROWTH_NAMED} more` : ''}`;

/** The sample of a job.json: the gate duration of the medians, the test lines it added, its flaky gate runs and when it finished. */
export function gateSample(job) {
  const lines = job?.tests?.lines_added;
  const flakyRuns = Array.isArray(job?.gate_runs) ? job.gate_runs.filter((r) => r?.flaky).length : 0;
  return {
    id: job.id, ref: jobRef(job.id, job.issue), finished: job.finished ?? null,
    span_ms: jobGateSpan(job),
    lines_added: Number.isFinite(lines) ? lines : null,
    flaky: flakyRuns > 0, flaky_runs: flakyRuns,
  };
}

/**
 * Whether the gate got slower: the median duration of the newest GROWTH_WINDOW samples with a duration (by finish time) against the
 * GROWTH_WINDOW before them. Null when either window has fewer than GROWTH_MIN_JOBS. `grew` holds at GROWTH_RATIO or more; `top` are the
 * refs of the recent jobs that added the most test lines (all of them, most first, ties by id; see `refList`).
 * @returns {{grew: boolean, ratio: number, recent: {jobs: number, median: number}, before: {jobs: number, median: number}, top: string[]}|null}
 */
export function gateGrowth(samples) {
  const timed = byFinish(samples).filter((s) => Number.isFinite(s.span_ms));
  const recent = timed.slice(-GROWTH_WINDOW);
  const before = timed.slice(-2 * GROWTH_WINDOW, -GROWTH_WINDOW);
  if (recent.length < GROWTH_MIN_JOBS || before.length < GROWTH_MIN_JOBS) return null;
  const now = median(recent.map((s) => s.span_ms));
  const then = median(before.map((s) => s.span_ms));
  if (!(then > 0)) return null;
  const top = recent.filter((s) => Number.isFinite(s.lines_added) && s.lines_added > 0)
    .sort((a, b) => b.lines_added - a.lines_added || compareJobIds(a.id, b.id)).map((s) => s.ref);
  return { grew: now / then >= GROWTH_RATIO, ratio: Math.round((now / then) * 10) / 10, recent: { jobs: recent.length, median: now }, before: { jobs: before.length, median: then }, top };
}

/**
 * The samples with a flaky gate among the newest `2 * GROWTH_WINDOW` (by finish time, any duration), newest first, when there are
 * FLAKY_MIN_JOBS of them; otherwise none. Older ones are history, not a reason to suggest anything now.
 * @returns {object[]}
 */
export function flakyJobs(samples) {
  const flaky = byFinish(samples).slice(-2 * GROWTH_WINDOW).filter((s) => s.flaky).reverse();
  return flaky.length >= FLAKY_MIN_JOBS ? flaky : [];
}
