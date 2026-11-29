// Cross-repository tasks: one task is an origin issue whose plan was split across the repositories of a product. The origin
// job (main part), the jobs it delegated to related repositories (delegated parts) and the jobs this checkout runs for
// a related repository that has no factory (hosted parts) are one task. Read from the machine-wide local index
// (index-db.js: cross_repo_task, job, stage_event), read-only, never throws: no index answers `available: false` with a reason.
//
// Everything is "from this computer": the index only knows the factories that run here, and it never carries a path
// (strings with a local path are dropped, as in product-view.js).
// Imports stay literal (the desktop vendors this file's static import closure through lib/mcp.js).
import { costAvailable } from '../../activity.js';
import { indexPath } from '../index-db.js';
import { readIndex } from '../index-read.js';
import { productOf, scrub } from '../product-view.js';

/** The newest finished (done or stopped) tasks listed; every open task is listed. */
export const DONE_TASKS = 30;

// What a person is waited on, as the tasks view counts it. Time in these stages is "wait"; every other non-final stage is "work".
const PARKED = new Set(['needs-info', 'spec-review', 'needs-human', 'awaiting-merge']);
const FINAL = new Set(['merged', 'rejected']);
const MINUTE = 60_000;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ms = (value) => {
  const t = Date.parse(value ?? '');
  return Number.isFinite(t) ? t : null;
};
const SLUG = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const JOB_KEY = /^[\w.-]{1,120}$/;
const WAIT_STATES = new Set(['waiting', 'satisfied', 'failed']);
const parse = (text) => {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
};
const clean = (value) => {
  const out = scrub(value);
  return typeof out === 'string' ? out : null;
};
const cents = (n) => Math.round(n * 100) / 100;
const minutes = (n) => Math.round((n / MINUTE) * 10) / 10;

// --- time: intervals in milliseconds ---------------------------------------------------------------------------------

/** Sorted, non-overlapping intervals covering the same time as `list`. */
function union(list) {
  const sorted = list.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const [a, b] of sorted) {
    if (out.length && a <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    else out.push([a, b]);
  }
  return out;
}
const total = (list) => list.reduce((n, [a, b]) => n + (b - a), 0);
/** The time both lists cover (each is already a union). */
function overlap(xs, ys) {
  let sum = 0;
  for (const [a, b] of xs) for (const [c, d] of ys) sum += Math.max(0, Math.min(b, d) - Math.max(a, c));
  return sum;
}

/**
 * Work and wait of one part, in milliseconds. Wait is the time in parked stages (needs-info, spec-review, needs-human,
 * awaiting-merge) plus the time it waited for another repository inside an active stage; work is the rest of its time in
 * active stages. The open last event runs to `now`, except in merged and rejected, which take no time.
 */
function partTime(events, waits, now) {
  const active = [];
  const parked = [];
  for (const { stage, entered_at: from, left_at: to } of events) {
    const start = ms(from);
    if (start === null || FINAL.has(stage)) continue;
    const end = ms(to) ?? now;
    (PARKED.has(stage) ? parked : active).push([start, Math.max(start, end)]);
  }
  const a = union(active);
  const blocked = union(waits.flatMap((w) => {
    const start = ms(w.since);
    if (start === null) return [];
    const end = w.state === 'satisfied' ? ms(w.until) ?? ms(w.last_activity) ?? start : now;
    return [[start, Math.max(start, end)]];
  }));
  const waitedInActive = overlap(a, blocked);
  return { work: total(a) - waitedInActive, wait: total(union(parked)) + waitedInActive };
}

// --- one part ---------------------------------------------------------------------------------------------------------

/** The waits of a job as the view shows them: the open ones and the ones that ended, valid entries only. */
function waitsOf(data) {
  const entries = [...(Array.isArray(data.repo_waits) ? data.repo_waits : []), ...(Array.isArray(data.repo_wait) ? data.repo_wait : [])];
  return entries.flatMap((w) => {
    if (!isObject(w) || typeof w.repo !== 'string' || !SLUG.test(w.repo)) return [];
    const target = Number.isSafeInteger(w.issue) && w.issue > 0 ? { issue: w.issue } : typeof w.job === 'string' && JOB_KEY.test(w.job) && w.issue === undefined ? { job: w.job } : null;
    if (!target) return [];
    const state = WAIT_STATES.has(w.state) ? w.state : 'satisfied';
    return [{ repo: w.repo.toLowerCase(), ...target, state, since: clean(w.since), until: clean(w.until), last_activity: clean(w.last_activity) }];
  });
}

function partOf(row, task, events, now) {
  const data = parse(row.data) ?? {};
  const hosted = isObject(data.hosted) && typeof data.hosted.repo === 'string';
  const kind = hosted ? 'hosted' : row.repository_id === task.origin_repository_id && row.issue_number === task.origin_issue ? 'main' : 'delegated';
  const waits = waitsOf(data);
  const options = (Array.isArray(data.needs_human_options) ? data.needs_human_options : []).filter((o) => typeof o === 'string' && /^[a-z-]{1,40}$/.test(o));
  const known = costAvailable(data);
  const part = {
    repository: row.repository_id,
    job: row.job_key,
    title: clean(row.title),
    stage: typeof row.stage === 'string' ? row.stage : null,
    kind,
    ...(hosted && row.executed_by_repository_id ? { executed_by: row.executed_by_repository_id } : {}),
    ...(Number.isSafeInteger(row.pr_number) ? { pr: row.pr_number, pr_repo: hosted ? String(data.hosted.repo).toLowerCase() : row.repository_id } : {}),
    waits: waits.map(({ repo, issue, job, state, since }) => ({ repo, ...(issue !== undefined ? { issue } : { job }), state, since })),
    cost_usd: known ? cents(data.cost_usd) : null,
    cost_status: known ? 'available' : data.cost_status === 'pending' ? 'pending' : 'unavailable',
  };
  return {
    part,
    time: partTime(events, waits, now),
    options,
    spec_approved: isObject(data.spec_approval),
    unverified: Boolean(data.origin_unverified),
    // A part that joined the task from elsewhere (an origin marker, a hosted job) is the only one counted as a cross-repo failure.
    joined: hosted || isObject(data.origin),
    failed: waits.some((w) => w.state === 'failed'),
  };
}

/** What waits on a person for this part, as `{ kind, repository, job, text }`. Texts are built here, never copied from a job. */
function inboxOf({ part, options, spec_approved: approved, unverified }) {
  const at = `${part.repository}/${part.job}`;
  const out = [];
  const add = (kind, text) => out.push({ kind, repository: part.repository, job: part.job, text });
  if (FINAL.has(part.stage)) return out;
  if (part.stage === 'spec-review' && !approved) add('approve-spec', `Approve the spec of ${at}.`);
  if (part.stage === 'awaiting-merge') {
    add('merge', part.kind === 'hosted' ? `Merge the pull request of ${at} in ${part.pr_repo ?? part.repository}; ${part.executed_by ?? 'the main repository'} built it.` : `Merge the pull request of ${at}.`);
  }
  if (part.stage === 'needs-human') {
    if (options.includes('redo-plan')) add('redo-plan', `Redo the plan of ${at}: a wait failed.`);
    else if (options.includes('origin-replans')) add('close-part', `Close ${at}: its plan is redone in the origin issue.`);
    else add('decide', `Decide what happens with ${at}.`);
  }
  if (unverified) add('origin-unverified', `The origin of ${at} could not be verified: check the issue.`);
  return out;
}

function failuresOf({ part, options, joined, failed }) {
  if (!joined) return [];
  const reason = part.stage === 'rejected' ? 'rejected' : failed ? 'a wait failed' : part.stage === 'needs-human' && options.length ? `needs a person (${options[0]})` : null;
  return reason ? [{ repository: part.repository, job: part.job, reason, cross_repo: true }] : [];
}

// --- one task ----------------------------------------------------------------------------------------------------------

function taskOf(row, jobs, eventsOf, now) {
  const built = jobs.map((job) => partOf(job, row, eventsOf(job.id), now));
  const rank = { main: 0, delegated: 1, hosted: 2 };
  built.sort((a, b) => rank[a.part.kind] - rank[b.part.kind] || a.part.repository.localeCompare(b.part.repository) || a.part.job.localeCompare(b.part.job));
  const costs = new Map();
  for (const { part } of built) {
    const entry = costs.get(part.repository) ?? { cost_usd: 0, hosted: 0, parts: 0 };
    entry.cost_usd += part.cost_usd ?? 0;
    entry.parts += 1;
    entry.hosted += part.kind === 'hosted' ? 1 : 0;
    entry.by = entry.by ?? part.executed_by;
    costs.set(part.repository, entry);
  }
  const work = built.reduce((n, p) => n + p.time.work, 0);
  const wait = built.reduce((n, p) => n + p.time.wait, 0);
  return {
    origin: { repo: row.origin_repository_id, issue: row.origin_issue, title: clean(row.title) },
    status: row.status,
    parts: built.map((p) => p.part),
    inbox: built.flatMap(inboxOf),
    minutes: { work: minutes(work), wait: minutes(wait) },
    cost_by_repository: [...costs].map(([repository, e]) => ({
      repository, cost_usd: cents(e.cost_usd), ...(e.hosted === e.parts && e.by ? { note: `built by a hosted job of ${e.by}` } : {}),
    })),
    failures: built.flatMap(failuresOf),
    from_this_computer: true,
  };
}

const EMPTY = (product, index) => ({ schema: 1, product, index, tasks: [] });

/** The tasks of the product `root` belongs to; see the header. `env` picks the index, `now` is a number or a function. */
export function crossRepoTasks(root, { env = process.env, now = Date.now } = {}) {
  const at = typeof now === 'function' ? now() : now;
  const product = productOf(root, { now: () => at });
  const found = readIndex(indexPath(env), (db) => readTasks(db, product, at));
  return found.available
    ? { schema: 1, product, index: { available: true }, tasks: found.value }
    : EMPTY(product, { available: false, reason: found.reason });
}

/** One task by its origin repository and issue, or `{ task: null }` when this computer has none. */
export function crossRepoTask(root, { repo, issue }, { env = process.env, now = Date.now } = {}) {
  const at = typeof now === 'function' ? now() : now;
  const product = productOf(root, { now: () => at });
  const slug = String(repo ?? '').toLowerCase();
  const found = readIndex(indexPath(env), (db) => readTasks(db, product, at, { repo: slug, issue }));
  return found.available
    ? { schema: 1, product, index: { available: true }, task: found.value[0] ?? null }
    : { schema: 1, product, index: { available: false, reason: found.reason }, task: null };
}

function readTasks(db, product, now, only = null) {
  const repos = product.repositories.map((r) => r.repo);
  const marks = repos.map(() => '?').join(', ');
  const rows = db.prepare(`SELECT id, origin_repository_id, origin_issue, title, status, created_at, closed_at FROM cross_repo_task
    WHERE origin_repository_id IN (${marks}) ${only ? 'AND origin_repository_id = ? AND origin_issue = ?' : ''}
    ORDER BY (status = 'open') DESC, COALESCE(closed_at, created_at) DESC, id DESC`).all(...repos, ...(only ? [only.repo, only.issue] : []));
  const open = rows.filter((r) => r.status === 'open');
  const shown = only ? rows : [...open, ...rows.filter((r) => r.status !== 'open').slice(0, DONE_TASKS)];
  const jobsOf = db.prepare(`SELECT id, repository_id, executed_by_repository_id, job_key, issue_number, pr_number, stage, title, data FROM job
    WHERE cross_repo_task_id = ? ORDER BY id`);
  const eventsOf = db.prepare('SELECT stage, entered_at, left_at FROM stage_event WHERE job_id = ? ORDER BY id');
  return shown.map((row) => taskOf(row, jobsOf.all(row.id), (id) => eventsOf.all(id), now));
}
