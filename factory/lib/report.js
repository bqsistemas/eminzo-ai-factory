// The readable face of the gate reports (checks.md, merge-checks.md): the machine status line and the
// lines other tools parse stay exactly as they were; a plain summary sentence, a step table and a
// bounded log tail are added around them. Written by gate.js and by job.js (a reused gate).

import { cpus, loadavg } from 'node:os';

export const LOG_LINES = 60;
export const LOG_FILE_LINES = 5000;
export const LOG_FILE_BYTES = 5 * 1024 * 1024;

/**
 * The text kept in checks.log / merge-checks.log: the last 5000 lines and at most 5 MB. The log stays in the
 * job folder (gitignored); the dashboard never serves it and no PR gets it attached. checks.md itself is not
 * redacted anywhere in the engine, so neither is this file.
 */
export function capLog(text, { lines = LOG_FILE_LINES, bytes = LOG_FILE_BYTES } = {}) {
  let out = String(text ?? '');
  const all = out.split('\n');
  if (all.length > lines + 1) out = all.slice(-(lines + 1)).join('\n');
  const buf = Buffer.from(out, 'utf8');
  if (buf.length > bytes) out = buf.subarray(buf.length - bytes).toString('utf8').replace(/^\uFFFD+/, '');
  return out;
}

/** A span as a person reads it: `8s`, `2m 14s`, `1h 3m`. */
export function formatSpan(ms) {
  const total = Math.max(1, Math.round((Number.isFinite(ms) ? ms : 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}h ${m}m`;
  return m ? `${m}m ${s}s` : `${s}s`;
}

/** The ENGINE header line (a KEY: value field right under the status line), or [] when the version is unknown. */
export const engineLines = (version) => (version ? [`ENGINE: ${version}`] : []);

/**
 * The one sentence under the status line.
 * @param {{pass: boolean, spanMs: number, head: string|null, code: number, violations: number, dirty: number, visualFailed: boolean,
 *   flakyExit?: number|null, confirmed?: boolean, timedOutMinutes?: string|number|null, firstExit?: number|null}} f
 */
export function summarySentence(f) {
  const commit = f.head ? ` on commit ${f.head.slice(0, 7)}` : '';
  if (f.pass && f.flakyExit != null) return `The checks passed in ${formatSpan(f.spanMs)}${commit}, but only on a second run: the first run failed (exit ${f.flakyExit}), so a person merges this job.`;
  if (f.pass) return `The checks passed in ${formatSpan(f.spanMs)}${commit}.`;
  const why = [];
  if (f.timedOutMinutes) why.push(`the checks did not finish in ${minutesWord(f.timedOutMinutes)} (checks.gate_timeout_minutes) and were stopped${f.firstExit != null ? ` (the first run had failed with exit ${f.firstExit}; the second one hung)` : ''}; a person looks at it, it does not go back to the builder`);
  else if (f.code !== 0) why.push(`the checks command exited with code ${f.code}${f.confirmed ? ' and the failure was confirmed by a second run' : ''}`);
  if (f.violations) why.push(f.violations === 1 ? 'a protected test was changed' : `${f.violations} protected test problems were found`);
  if (f.dirty) why.push('the worktree has uncommitted changes');
  if (f.visualFailed) why.push('the visual check failed');
  return `The checks failed: ${why.join('; ') || 'see the sections below'}.`;
}

/** `Flaky: first run failed (exit 1), second run passed` (a machine line of checks.md). */
export const flakyLine = (firstExit) => `Flaky: first run failed (exit ${firstExit}), second run passed`;

/** 1-minute load average per core above which the machine counts as busy when the checks start. Informational: it never changes a verdict. */
export const BUSY_LOAD_PER_CORE = 2;

/** The 1-minute load average per core, or null where the platform has none (Windows reports 0). */
export function loadPerCore({ load = loadavg()[0], cores = cpus().length } = {}) {
  return Number.isFinite(load) && load > 0 && cores > 0 ? load / cores : null;
}

/** `Machine load: 3.4 per core` (a machine line of checks.md). */
export const loadLine = (load) => `Machine load: ${load.toFixed(1)} per core`;

/** The sentence a busy machine adds to the report and to the gate's output; '' when the machine was not busy (or the load is unknown). */
export const busySentence = (load) => (load !== null && load !== undefined && load > BUSY_LOAD_PER_CORE
  ? `The machine was busy when the checks started (load ${load.toFixed(1)} per core): results may be slow or intermittent. This never changes the verdict.`
  : '');

/**
 * The machine-readable head of a report: everything before the first `## ` heading or code fence. The log tail of the checks sits in a
 * fence below, and a test or tool can print any line at all there (`Flaky: ...`, `Checks timed out: ...`): only the head is the engine's.
 */
export function reportHeader(text) {
  const t = String(text ?? '');
  const cut = t.search(/^(?:## |```)/m);
  return cut < 0 ? t : t.slice(0, cut);
}

/** `1 minute`, `30 minutes`, `0.5 minutes`. */
export const minutesWord = (n) => `${n} minute${Number(n) === 1 ? '' : 's'}`;

/** `Checks timed out: yes (30 minutes)` (a machine line of checks.md). */
export const timedOutLine = (minutes) => `Checks timed out: yes (${minutesWord(minutes)})`;

/** `Checks first run exit code: 3` (a machine line of checks.md): the first run failed for real and the second one hung. */
export const firstRunLine = (exit) => `Checks first run exit code: ${exit}`;

/** `Checks duration: 857000 ms` (a machine line of checks.md): how long the checks ran. After a second run it covers that run, the one that decided. */
export const durationLine = (ms) => `Checks duration: ${Math.round(ms)} ms`;

/** `Checks first run duration: 120000 ms` (a machine line of checks.md): only when the checks ran twice, the first run on its own. */
export const firstDurationLine = (ms) => `Checks first run duration: ${Math.round(ms)} ms`;

/** What the gate says about a failed run it ran once more, about a time limit and about how long the checks took; every field null when the report says nothing. */
export function gateExtras(text) {
  const t = reportHeader(text);
  const flaky = t.match(/^Flaky: first run failed \(exit (\d+)\), second run passed$/m)?.[1];
  const timedOut = t.match(/^Checks timed out: yes \(([\d.]+) minutes?\)$/m)?.[1];
  const load = t.match(/^Machine load: ([\d.]+) per core$/m)?.[1];
  const first = t.match(/^Checks first run exit code: (\d+)$/m)?.[1];
  const span = t.match(/^Checks duration: (\d+) ms$/m)?.[1];
  const firstSpan = t.match(/^Checks first run duration: (\d+) ms$/m)?.[1];
  return {
    flakyExit: flaky === undefined ? null : Number(flaky), timedOutMinutes: timedOut ?? null, firstExit: first === undefined ? null : Number(first), load: load === undefined ? null : Number(load),
    durationMs: span === undefined ? null : Number(span), firstDurationMs: firstSpan === undefined ? null : Number(firstSpan),
  };
}

/** A markdown table; cells are plain text. */
export function table(head, rows) {
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)];
}

/** merge-checks.md when the sync with the base brought nothing and the round's gate still stands. */
export function reusedReport({ round, base, head, inputs, engine }) {
  return [
    'GATE: PASS',
    ...engineLines(engine),
    '',
    `The checks passed: the round-${round} gate is reused for commit ${head.slice(0, 7)}.`,
    '',
    `Reused the round-${round} gate: the sync with ${base} brought no changes, so ${head}`,
    `is the commit round-${round}/checks.md tested, with the same checks.sh and config.json.`,
    `Tested head: ${head}`,
    `Checks inputs: ${inputs}`,
    '',
  ].join('\n');
}
