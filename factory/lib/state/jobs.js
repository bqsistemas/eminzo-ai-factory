// The factory's jobs as people ask about them: one view per job, read from factory/jobs/<id>/job.json and the
// round files beside it. Read-only and local: nothing here writes, runs git or calls GitHub.
// Shared by `eminzo mcp` (Ask Eminzo); job.js stays the only writer of job.json.
import { closeSync, existsSync, openSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { costAvailable } from '../../activity.js';
import { mergeOrder, publicRepos } from '../../job-repos.js';
import { buildGraph } from '../job.js';
import { compareJobIds } from '../lessons.js';
import { JOB_ID, readText } from '../util.js';

/** Stage → group (active, parked, terminal), from the pipeline graph: the one table of stages. */
export const STAGE_GROUPS = Object.freeze(Object.fromEntries(buildGraph().stages.map((s) => [s.id, s.group])));
export const STAGE_NAMES = Object.freeze(Object.keys(STAGE_GROUPS));
export const GROUPS = Object.freeze(['active', 'parked', 'terminal']);

/** What a person has to do for a job in each waiting stage. Every other stage waits for nobody. */
export const WAITING_KINDS = Object.freeze({
  'needs-human': 'decide', // escalated or stopped: a person approves, reworks or closes it
  'needs-info': 'answer', // intake asked a question on the issue
  'spec-review': 'approve-spec', // the spec waits for a developer's approval
  'awaiting-merge': 'merge', // approved, and auto_merge is off
});

const MINUTE = 60_000;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const time = (value) => {
  const ms = Date.parse(value ?? '');
  return Number.isFinite(ms) ? ms : null;
};
const minutesBetween = (from, to) => (from !== null && to !== null && to >= from ? Math.round(((to - from) / MINUTE) * 10) / 10 : null);
const intOrNull = (v) => (Number.isInteger(v) ? v : null);
const textOrNull = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** Every readable job.json under factory/jobs, oldest id first. A broken or missing file is skipped. */
export function readJobs(root) {
  const dir = join(root, 'factory/jobs');
  if (!existsSync(dir)) return [];
  const jobs = [];
  for (const name of readdirSync(dir).filter((n) => JOB_ID.test(n)).sort(compareJobIds)) {
    const text = readText(join(dir, name, 'job.json'));
    if (text === null) continue;
    try {
      const job = JSON.parse(text);
      if (isObject(job)) jobs.push({ ...job, id: name });
    } catch { /* a broken job.json stays out, as on the board */ }
  }
  return jobs;
}

/** What a person must do for this job right now, or null. */
export function waitingFor(job) {
  // Held at the gate because the base branch fails the same checks: a person fixes the base (the fix issue).
  if (job.stage === 'gate' && isObject(job.base_wait)) {
    return { kind: 'fix-base', reason: textOrNull(job.note), since: textOrNull(job.base_wait.since) ?? job.updated ?? null, fix_issue: intOrNull(job.base_wait.fix_issue) };
  }
  const kind = WAITING_KINDS[job.stage];
  if (!kind) return null;
  return { kind, reason: textOrNull(job.note), since: job.updated ?? null };
}

/**
 * The pull requests a person merges for a job waiting at awaiting-merge, in plan order (the next one first): one
 * `{ repo, pr, order }` per repository not merged yet that a person merges. Empty for a single-repository job. With `auto_merge`
 * on (the default) the factory merges the main one; with it off, a person merges every repository, the main one included.
 */
export function mergesFor(job, { autoMerge = true } = {}) {
  return mergeOrder(job, { autoMerge }).filter((r) => r.state === 'open' && r.by === 'person').map((r) => ({ repo: r.name, pr: r.pr, order: r.order }));
}

/**
 * The view of one job a question is answered from: identity, where it is, what it waits for, how long it took
 * and what it cost. Pure: reads only the job object. Times are ISO strings; minutes are rounded to 0.1.
 */
export function jobView(job, now = Date.now()) {
  const started = time(job.started);
  const entered = time(job.approve_entered);
  const finished = time(job.finished);
  const intake = isObject(job.intake) ? job.intake : {};
  return {
    id: job.id,
    issue: intOrNull(job.issue),
    title: textOrNull(job.title),
    pr: intOrNull(job.pr),
    stage: textOrNull(job.stage),
    group: STAGE_GROUPS[job.stage] ?? null,
    lane: job.lane === 'xs' ? 'xs' : 'normal',
    size: textOrNull(intake.size),
    risk: textOrNull(intake.risk),
    surfaces: Array.isArray(intake.surfaces) ? intake.surfaces.filter((s) => typeof s === 'string') : [],
    provider: textOrNull(job.provider),
    round: intOrNull(job.round) ?? 1,
    max_rounds: intOrNull(job.max_rounds),
    gate: textOrNull(job.gate),
    gate_retries: intOrNull(job.gate_retries_total) ?? intOrNull(job.gate_retries) ?? 0,
    reviews: isObject(job.reviews) ? job.reviews : {},
    decision: textOrNull(job.decision),
    note: textOrNull(job.note),
    waiting: waitingFor(job),
    started: job.started ?? null,
    approve_entered: job.approve_entered ?? null,
    finished: job.finished ?? null,
    updated: job.updated ?? null,
    minutes: {
      until_approval: minutesBetween(started, entered),
      after_approval: minutesBetween(entered, finished),
      total: minutesBetween(started, finished ?? now),
    },
    cost_usd: costAvailable(job) ? Math.round(job.cost_usd * 100) / 100 : null,
  };
}

/** The job a reference names: a job id (`161-fix-login`) or an issue number (`161`, `#161`). Null when none. */
export function findJob(jobs, ref) {
  const text = String(ref ?? '').trim();
  if (JOB_ID.test(text)) return jobs.find((j) => j.id === text) ?? null;
  const issue = text.match(/^#?(\d+)$/)?.[1];
  if (!issue) return null;
  const matches = jobs.filter((j) => j.issue === Number(issue));
  return matches.length ? matches[matches.length - 1] : null;
}

/** The first line of a file, or null. */
function headLine(file) {
  const text = readText(file);
  return text === null ? null : text.replace(/^﻿/, '').split(/\r?\n/, 1)[0];
}

/** The first plain sentence after a report's machine lines (status, KEY: value lines), or null. */
function reportSentence(text) {
  if (text === null) return null;
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).slice(1);
  const line = lines.find((l) => l.trim() && !/^[A-Z][A-Z _-]*:\s/.test(l) && !/^[#|>-]/.test(l.trim()));
  return line ? line.trim().slice(0, 300) : null;
}

export const countBlockers = (text) => (text === null ? 0 : (text.match(/^\s*[-*]?\s*\[blocker\]/gim) ?? []).length);

/**
 * The start of a file as text, or null when it cannot be read. Enough for a machine line at the top (`GATE: FAIL`,
 * `VERDICT: CHANGES`), which the readers match at the start of the file: the same match as on the whole text.
 */
function readHead(file) {
  let fd = null;
  try {
    fd = openSync(file, 'r');
    const buffer = Buffer.alloc(32);
    let length = 0;
    while (length < buffer.length) {
      const n = readSync(fd, buffer, length, buffer.length - length, length);
      if (n === 0) break; // end of file
      length += n;
    }
    return buffer.toString('utf8', 0, length);
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * One round as its files tell it: the gate result and each lens's verdict with its number of blockers.
 * `lean` reads only the first line of each file, so there is no gate summary and no blocker count (both null).
 */
function roundFiles(folder, { lean = false } = {}) {
  if (!existsSync(folder)) return { gate: null, gate_summary: null, reviews: {} };
  if (lean) {
    const head = readHead(join(folder, 'checks.md'));
    const reviews = {};
    for (const name of readdirSync(folder).sort()) {
      const lens = name.match(/^review-([a-z][\w-]*)\.md$/)?.[1];
      if (lens) reviews[lens] = { verdict: readHead(join(folder, name))?.match(/^VERDICT: (PASS|CHANGES)\b/)?.[1] ?? null, blockers: null };
    }
    return { gate: head?.match(/^GATE: (PASS|FAIL)\b/)?.[1] ?? null, gate_summary: null, reviews };
  }
  const checks = readText(join(folder, 'checks.md'));
  const gate = checks === null ? null : (checks.match(/^GATE: (PASS|FAIL)\b/)?.[1] ?? null);
  const reviews = {};
  for (const name of readdirSync(folder).sort()) {
    const lens = name.match(/^review-([a-z][\w-]*)\.md$/)?.[1];
    if (!lens) continue;
    const text = readText(join(folder, name));
    const verdict = text?.match(/^VERDICT: (PASS|CHANGES)\b/)?.[1] ?? null;
    reviews[lens] = { verdict, blockers: countBlockers(text) };
  }
  return { gate, gate_summary: reportSentence(checks), reviews };
}

/**
 * Why round `n` (n >= 2) ran, as cause keys, from what round n-1 left behind: `gate` (the gate failed),
 * `pr_comments` (changes requested on the pull request) and `review:<lens>` (a review asked for changes).
 */
export function roundCauses(previous) {
  if (!previous) return [];
  const causes = [];
  if (previous.gate === 'FAIL') causes.push('gate');
  const changes = Object.entries(previous.reviews ?? {}).filter(([, v]) => (isObject(v) ? v.verdict : v) === 'CHANGES').map(([lens]) => lens);
  if (changes.includes('human')) causes.push('pr_comments');
  for (const lens of changes) if (lens !== 'human') causes.push(`review:${lens}`);
  return causes;
}

/** Why round `n` (n >= 2) ran, as one sentence fragment. */
export function roundReason(previous) {
  if (!previous) return null;
  const causes = roundCauses(previous);
  const lenses = causes.filter((c) => c.startsWith('review:')).map((c) => c.slice(7));
  const reasons = [
    ...(causes.includes('gate') ? ['gate failed'] : []),
    ...(causes.includes('pr_comments') ? ['changes requested on the pull request'] : []),
    ...(lenses.length ? [`changes requested by review: ${lenses.join(', ')}`] : []),
  ];
  return reasons.length ? reasons.join('; ') : 'not recorded';
}

/** The rounds of a job: for each, the gate, the reviews and why it ran (`lean`: see roundFiles). */
function jobRounds(folder, job, view, lean) {
  const history = Array.isArray(job.history) ? job.history : [];
  const rounds = [];
  for (let n = 1; n <= view.round; n += 1) {
    const files = roundFiles(join(folder, `round-${n}`), { lean });
    const recorded = n <= history.length ? history[n - 1] : n === view.round ? { gate: job.gate, reviews: job.reviews } : null;
    const reviews = { ...files.reviews };
    for (const [lens, verdict] of Object.entries(isObject(recorded?.reviews) ? recorded.reviews : {})) {
      if (!reviews[lens] && typeof verdict === 'string') reviews[lens] = { verdict, blockers: null };
    }
    rounds.push({
      round: n,
      reason: n === 1 ? 'first build' : roundReason(rounds[n - 2]),
      gate: files.gate ?? textOrNull(recorded?.gate),
      gate_summary: files.gate_summary,
      reviews,
    });
  }
  return rounds;
}

const costByRole = (job) => {
  const byRole = isObject(job.cost_by_agent?.by_role) ? job.cost_by_agent.by_role : {};
  return Object.fromEntries(Object.entries(byRole)
    .filter(([, v]) => Number.isFinite(v))
    .map(([role, v]) => [role.replace(/^eminzo-/, ''), Math.round(v * 100) / 100]));
};

/**
 * A job's view with its rounds and cost per role, from the first line of each round file and nothing else: what
 * the diagnosis counts. Cheaper than jobDetail, and the same in every field the diagnosis reads (the view, the
 * rounds' number, gate, reviews' verdicts and reason, and the cost per role); the rest of jobDetail is not here.
 */
export function jobRoundsView(root, job, now = Date.now()) {
  const view = jobView(job, now);
  return { ...view, rounds: jobRounds(join(root, 'factory/jobs', job.id), job, view, true), cost_by_role: costByRole(job) };
}

/**
 * Everything one job's folder says, for "why is this job in round 3" and "what did security find":
 * the view, one entry per round (gate, reviews, why it ran), the decision and the cost per agent role.
 */
export function jobDetail(root, job, now = Date.now()) {
  const folder = join(root, 'factory/jobs', job.id);
  const view = jobView(job, now);
  const rounds = jobRounds(folder, job, view, false);
  const decisionText = readText(join(folder, 'decision.md'));
  const [decisionLine = '', reasonLine = ''] = decisionText === null ? [] : decisionText.replace(/^﻿/, '').split(/\r?\n/);
  const intakeLine = headLine(join(folder, 'intake.md'));
  return {
    ...view,
    intake: { decision: (intakeLine?.match(/^(ACCEPT|NEEDS-INFO|REJECT|CLARIFY)\b/)?.[1]?.replace('CLARIFY', 'clarify')) ?? textOrNull(job.intake?.decision), rescoped: job.intake?.rescoped === true },
    ...(publicRepos(job).length ? { repos: publicRepos(job) } : {}),
    rounds,
    extra_rounds: Math.max(0, view.round - 1),
    approval: decisionText === null ? null : {
      decision: decisionLine.match(/^(APPROVE|ESCALATE)\b/)?.[1] ?? null,
      reason: textOrNull(reasonLine)?.slice(0, 400) ?? null,
    },
    cost_by_role: costByRole(job),
    files: existsSync(folder) ? readdirSync(folder).filter((n) => !n.startsWith('.') && !n.endsWith('.tmp')).sort() : [],
  };
}
