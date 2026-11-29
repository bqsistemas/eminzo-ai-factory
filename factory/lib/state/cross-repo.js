// Cross-repository tasks: one task is an origin issue whose plan was split across the repositories of a product. The origin
// job (main part), the jobs it delegated to related repositories (delegated parts) and the jobs this checkout runs for
// a related repository that has no factory (hosted parts) are one task. Read from the machine-wide local index
// (index-db.js: cross_repo_task, job, stage_event), read-only, never throws: no index answers `available: false` with a reason.
//
// Everything is "from this computer": the index only knows the factories that run here, and it never carries a path
// (strings with a local path are dropped, as in product-view.js).
// Imports stay literal (the desktop vendors this file's static import closure through lib/mcp.js).
import { activeAgents, costAvailable } from '../../activity.js';
import { indexPath } from '../index-db.js';
import { readIndex } from '../index-read.js';
import { machineActivity, productLimits, productOf, scrub } from '../product-view.js';

/** The newest finished (done or stopped) tasks listed; every open task is listed. */
export const DONE_TASKS = 30;

// What a person is waited on, as the tasks view counts it. Time in these stages is "wait"; every other non-final stage is "work".
const PARKED = new Set(['needs-info', 'spec-review', 'needs-human', 'awaiting-merge']);
const FINAL = new Set(['merged', 'rejected']);
// The stages that hold a concurrency slot while the job is not waiting (docs/guide.md: a job parked for a person or held by a wait uses none).
const SLOT = new Set(['intake', 'spec', 'build', 'gate', 'review', 'approve', 'merging']);
const WORD = /^[a-z][a-z-]{0,39}$/;
const LENS = /^[a-z][a-z-]{0,19}$/;
const VERDICTS = new Set(['PASS', 'CHANGES', 'pending']);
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
/** `xs` without the time `ys` covers (both are unions). */
function subtract(xs, ys) {
  return xs.flatMap(([a, b]) => {
    const out = [];
    let from = a;
    for (const [c, d] of ys) {
      if (d <= from || c >= b) continue;
      if (c > from) out.push([from, c]);
      from = Math.max(from, d);
    }
    return from < b ? [...out, [from, b]] : out;
  });
}
const intersect = (xs, ys) => subtract(xs, subtract(xs, ys));

/**
 * The time of one part as intervals. `work`: active stages while it does not wait for another repository. `wait`: parked stages
 * (needs-info, spec-review, needs-human, awaiting-merge) plus the time it waited for another repository inside an active stage.
 * The open last event runs to `until` (now, or the moment the task closed: a part left open never grows after its task ended),
 * except in merged and rejected, which take no time.
 */
function partTime(events, waits, until) {
  const active = [];
  const parked = [];
  for (const { stage, entered_at: from, left_at: to } of events) {
    const start = ms(from);
    if (start === null || FINAL.has(stage)) continue;
    const end = Math.min(ms(to) ?? until, until);
    (PARKED.has(stage) ? parked : active).push([start, Math.max(start, end)]);
  }
  const a = union(active);
  const blocked = union(waits.flatMap((w) => {
    const start = ms(w.since);
    if (start === null) return [];
    const end = Math.min(w.state === 'satisfied' ? ms(w.until) ?? ms(w.last_activity) ?? start : until, until);
    return [[start, Math.max(start, end)]];
  }));
  return { work: subtract(a, blocked), wait: union([...union(parked), ...intersect(a, blocked)]) };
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

/** The repository a hosted part's pull request is in (hosted.repo), as a valid name; anything else falls back to the part's own repository. */
function prRepo(data, hosted, row) {
  const repo = hosted ? clean(data.hosted.repo) : null;
  return repo && SLUG.test(repo) ? repo.toLowerCase() : row.repository_id;
}

/** The reviews of a job as `{ lens: verdict }`: known verdicts only. */
function reviewsOf(data) {
  if (!isObject(data.reviews)) return undefined;
  const entries = Object.entries(data.reviews).filter(([lens, verdict]) => LENS.test(lens) && VERDICTS.has(verdict));
  return entries.length ? Object.fromEntries(entries) : undefined;
}

/** When the part entered the stage it is in now (the open stage event of that stage), or null. */
function sinceOf(events, stage) {
  const open = [...events].reverse().find((e) => e.stage === stage && (e.left_at === null || e.left_at === undefined));
  return open ? clean(open.entered_at) : null;
}

/** Whether the job is doing work now: an active stage, not held by a wait on another repository or on the base branch. */
const isWorking = (stage, waits, data) => SLOT.has(stage) && !waits.some((w) => w.state === 'waiting') && !data.base_wait;

function partOf(row, task, events, until) {
  const data = parse(row.data) ?? {};
  const hosted = isObject(data.hosted) && typeof data.hosted.repo === 'string';
  const kind = task === null ? 'loose' : hosted ? 'hosted' : row.repository_id === task.origin_repository_id && row.issue_number === task.origin_issue ? 'main' : 'delegated';
  const waits = waitsOf(data);
  const time = partTime(events, waits, until);
  const working = isWorking(row.stage, waits, data);
  const reviews = reviewsOf(data);
  const integer = (n) => (Number.isSafeInteger(n) && n > 0 ? n : null);
  const options = (Array.isArray(data.needs_human_options) ? data.needs_human_options : []).filter((o) => typeof o === 'string' && /^[a-z-]{1,40}$/.test(o));
  const known = costAvailable(data);
  const part = {
    repository: row.repository_id,
    job: row.job_key,
    title: clean(row.title),
    stage: typeof row.stage === 'string' ? row.stage : null,
    kind,
    issue: hosted ? null : integer(row.issue_number),
    hosted,
    ...(hosted && row.executed_by_repository_id ? { executed_by: row.executed_by_repository_id } : {}),
    ...(Number.isSafeInteger(row.pr_number) ? { pr: row.pr_number, pr_repo: prRepo(data, hosted, row) } : {}),
    waits: waits.map(({ repo, issue, job, state, since }) => ({ repo, ...(issue !== undefined ? { issue } : { job }), state, since })),
    cost_usd: known ? cents(data.cost_usd) : null,
    cost_status: known ? 'available' : data.cost_status === 'pending' ? 'pending' : 'unavailable',
    round: integer(data.round),
    max_rounds: integer(data.max_rounds),
    working,
    agents: working ? activeAgents({ ...data, stage: row.stage }) : [],
    stage_since: sinceOf(events, row.stage),
    ...(typeof data.parked_from === 'string' && WORD.test(data.parked_from) ? { parked_from: data.parked_from } : {}),
    minutes: { work: minutes(total(time.work)), wait: minutes(total(time.wait)) },
    approved: isObject(data.spec_approval),
    ...(reviews ? { reviews } : {}),
    ...(data.gate_verification === 'none' ? { gate_verification: 'none' } : {}),
  };
  return {
    part,
    time,
    options,
    spec_approved: isObject(data.spec_approval),
    unverified: Boolean(data.origin_unverified),
    // (a part's waits come from repo_waits, the history of the ones that ended, and repo_wait, the pending ones: the product view's
    // chips show only the pending ones, the minutes need both)
    // A part that joined the task from elsewhere (an origin marker, a hosted job) is the only one counted as a cross-repo failure.
    joined: hosted || isObject(data.origin),
    failed: waits.some((w) => w.state === 'failed'),
  };
}

/** The parts of `built` that wait (state waiting) for `part`: the issue of a delegated part or the job of a hosted one. */
const dependents = (part, built) => built.filter(({ part: other }) => other !== part
  && other.waits.some((w) => w.state === 'waiting' && w.repo === part.repository && (w.issue !== undefined ? w.issue === part.issue : w.job === part.job)));

/** What waits on a person for this part, as `{ kind, repository, job, since, unblocks, text }`. Texts are built here, never copied from a job. */
function inboxOf({ part, options, spec_approved: approved, unverified }, built) {
  const at = `${part.repository}/${part.job}`;
  const out = [];
  const unblocks = dependents(part, built).length;
  const add = (kind, text) => out.push({ kind, repository: part.repository, job: part.job, since: part.stage_since, unblocks, text });
  if (FINAL.has(part.stage)) return out;
  if (part.stage === 'needs-info') add('answer', `Answer the question of ${at}.`);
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

/** What unblocks more parts comes first, then what has waited longest (an item with no date goes last); equal items keep their order. */
const byImpact = (a, b) => b.unblocks - a.unblocks || (ms(a.since) ?? Infinity) - (ms(b.since) ?? Infinity);

/**
 * The step of each part in the plan and its role, from who waits for whom. A part with no wait is on step 1; one that waits is one step
 * after the last of its providers. A plan whose waits make a cycle puts every part on step 1. `role`: main for the origin part, else
 * consumes (it waits for a part), provides (a part waits for it) or independent.
 */
function planOf(built) {
  const providers = new Map(built.map((b) => [b.part, built.filter((o) => o !== b && b.part.waits.some((w) => (w.issue !== undefined ? w.issue === o.part.issue : w.job === o.part.job) && w.repo === o.part.repository)).map((o) => o.part)]));
  // provides: some part has (or had) a wait on it, whatever the state of that wait, so the role survives the merge.
  const provided = new Set([...providers.values()].flat());
  const level = new Map();
  let cyclic = false;
  const visit = (part, path) => {
    if (level.has(part)) return level.get(part);
    if (path.has(part)) { cyclic = true; return 1; }
    const above = providers.get(part).map((p) => visit(p, new Set([...path, part])));
    level.set(part, 1 + Math.max(0, ...above));
    return level.get(part);
  };
  for (const b of built) visit(b.part, new Set());
  const steps = cyclic ? 1 : Math.max(1, ...level.values());
  for (const { part } of built) {
    part.step = cyclic ? 1 : level.get(part);
    part.steps = steps;
    part.role = part.kind === 'main' ? 'main' : providers.get(part).length ? 'consumes' : provided.has(part) ? 'provides' : 'independent';
  }
}

function failuresOf({ part, options, joined, failed }) {
  if (!joined) return [];
  const reason = part.stage === 'rejected' ? 'rejected' : failed ? 'a wait failed' : part.stage === 'needs-human' && options.length ? `needs a person (${options[0]})` : null;
  return reason ? [{ repository: part.repository, job: part.job, reason, cross_repo: true }] : [];
}

// --- one task ----------------------------------------------------------------------------------------------------------

function taskOf(row, jobs, eventsOf, now, hidden) {
  // A task that closed stops the clock of every part at its closing time.
  const closed = row.status === 'open' ? null : ms(row.closed_at);
  const until = closed === null ? now : Math.min(now, closed);
  const built = jobs.map((job) => partOf(job, row, eventsOf(job.id), until));
  planOf(built);
  const rank = { main: 0, delegated: 1, hosted: 2 };
  built.sort((a, b) => a.part.step - b.part.step || rank[a.part.kind] - rank[b.part.kind] || a.part.repository.localeCompare(b.part.repository) || a.part.job.localeCompare(b.part.job));
  const costs = new Map();
  for (const { part } of built) {
    const entry = costs.get(part.repository) ?? { cost_usd: 0, hosted: 0, parts: 0 };
    entry.cost_usd += part.cost_usd ?? 0;
    entry.parts += 1;
    entry.hosted += part.kind === 'hosted' ? 1 : 0;
    entry.by = entry.by ?? part.executed_by;
    costs.set(part.repository, entry);
  }
  // Effort adds the parts together (parts that run at the same time count twice); elapsed is the union of their time: work while
  // at least one part works, wait while some part is parked or waiting and none is working.
  const effort = { work: built.reduce((n, p) => n + total(p.time.work), 0), wait: built.reduce((n, p) => n + total(p.time.wait), 0) };
  const working = union(built.flatMap((p) => p.time.work));
  const waiting = subtract(union(built.flatMap((p) => p.time.wait)), working);
  return {
    origin: { repo: row.origin_repository_id, issue: row.origin_issue, title: clean(row.title) },
    status: row.status,
    parts: built.map((p) => p.part),
    parts_hidden: hidden,
    inbox: built.flatMap((b) => inboxOf(b, built)).sort(byImpact),
    minutes: { elapsed: { work: minutes(total(working)), wait: minutes(total(waiting)) }, effort: { work: minutes(effort.work), wait: minutes(effort.wait) } },
    cost_by_repository: [...costs].map(([repository, e]) => ({
      repository, cost_usd: cents(e.cost_usd), ...(e.hosted === e.parts && e.by ? { note: `built by a hosted job of ${e.by}` } : {}),
    })),
    failures: built.flatMap(failuresOf),
    from_this_computer: true,
  };
}

/** `now` (a number or a function) floored to the minute: minutes are shown to 0.1 and a changing answer every request would never answer 304. */
const minuteOf = (now) => Math.floor((typeof now === 'function' ? now() : now) / MINUTE) * MINUTE;

const EMPTY = (product, index) => ({ schema: 1, product, index, tasks: [] });
const LOOSE_JOBS = 50;

/** The tasks of the product `root` belongs to; see the header. `env` picks the index, `now` is a number or a function. */
export function crossRepoTasks(root, { env = process.env, now = Date.now } = {}) {
  const at = minuteOf(now);
  const product = productOf(root, { now: () => at });
  const found = readIndex(indexPath(env), (db) => ({ tasks: readTasks(db, product, at), ...readBoard(db, product, root, at) }));
  if (!found.available) return EMPTY(product, { available: false, reason: found.reason });
  const { tasks, capacity, loose_jobs: looseJobs } = found.value;
  return { schema: 1, product, index: { available: true }, as_of: new Date(at).toISOString(), tasks, capacity, machine: machineOf(product, env), loose_jobs: looseJobs };
}

/** One task by its origin repository and issue, or `{ task: null }` when this computer has none. */
export function crossRepoTask(root, { repo, issue }, { env = process.env, now = Date.now } = {}) {
  const at = minuteOf(now);
  const product = productOf(root, { now: () => at });
  const slug = String(repo ?? '').toLowerCase();
  const found = readIndex(indexPath(env), (db) => readTasks(db, product, at, { repo: slug, issue }));
  return found.available
    ? { schema: 1, product, index: { available: true }, task: found.value[0] ?? null }
    : { schema: 1, product, index: { available: false, reason: found.reason }, task: null };
}

/** The repositories whose jobs the view shows: the main one and the related ones with a checkout here. */
const shownOf = (product) => new Set(product.repositories.filter((r) => r.role === 'main' || r.checkout === 'ok').map((r) => r.repo));

/**
 * `capacity`: for each repository with a factory (the main one and the related ones that have it installed) its job limit, the jobs
 * that hold a slot now (counted for the repository that RUNS them, so a hosted job uses the slot of its executor) and how many of those
 * are hosted. `loose_jobs`: the open jobs of the shown repositories that belong to no cross-repo task, as parts without a step.
 */
function readBoard(db, product, root, now) {
  const shown = shownOf(product);
  const limits = productLimits(root, { now: () => now });
  const jobs = db.prepare("SELECT id, repository_id, executed_by_repository_id, job_key, issue_number, pr_number, stage, title, data, cross_repo_task_id FROM job WHERE state != 'done' ORDER BY id").all();
  const eventsOf = db.prepare('SELECT stage, entered_at, left_at FROM stage_event WHERE job_id = ? ORDER BY id');
  const held = (job) => {
    const data = parse(job.data) ?? {};
    return SLOT.has(job.stage) && !data.base_wait && !waitsOf(data).some((w) => w.state === 'waiting');
  };
  const capacity = product.repositories.filter((r) => limits.has(r.repo)).map(({ repo }) => {
    const mine = jobs.filter((j) => (j.executed_by_repository_id ?? j.repository_id) === repo && held(j));
    return { repo, limit: limits.get(repo), active: mine.length, hosted: mine.filter((j) => j.repository_id !== repo).length };
  });
  const loose = jobs.filter((j) => j.cross_repo_task_id === null && shown.has(j.repository_id)).reverse().slice(0, LOOSE_JOBS).reverse()
    .map((j) => partOf(j, null, eventsOf.all(j.id), now));
  for (const { part } of loose) { part.step = null; part.steps = null; part.role = null; }
  return { capacity, loose_jobs: loose.map((l) => l.part) };
}

/**
 * The agents running on this computer, by the repository whose factory runs them, over the repositories of the product. `agents_total`
 * counts the whole computer (the same number as machine_activity); an agent of a hosted job is listed under its executor with
 * `hosted` naming the repository it changes. Missing when the index cannot say.
 */
function machineOf(product, env) {
  const activity = machineActivity({ env });
  if (!activity.index.available) return undefined;
  const shown = shownOf(product);
  const groups = new Map();
  for (const { repository, agents } of activity.by_repository) {
    for (const { role, job, executed_by: executor } of agents) {
      const runner = executor ?? repository;
      if (!shown.has(runner)) continue;
      groups.set(runner, [...(groups.get(runner) ?? []), { role, job, ...(executor && executor !== repository ? { hosted: repository } : {}) }]);
    }
  }
  const by = [...groups].sort(([a], [b]) => a.localeCompare(b))
    .map(([repository, agents]) => ({ repository, agents: agents.sort((a, b) => a.role.localeCompare(b.role) || a.job.localeCompare(b.job)) }));
  return { agents_total: activity.agents_total, by_repository: by, checks: activity.checks };
}

function readTasks(db, product, now, only = null) {
  // Only the main repository and the related ones with a checkout on this computer contribute (the rule of the product view): a shared
  // related_repos entry must not pull in the tasks, or the parts, of any other repository whose factory runs here.
  const shown = shownOf(product);
  const repos = [...shown];
  const marks = repos.map(() => '?').join(', ');
  const rows = db.prepare(`SELECT id, origin_repository_id, origin_issue, title, status, created_at, closed_at FROM cross_repo_task
    WHERE origin_repository_id IN (${marks}) ${only ? 'AND origin_repository_id = ? AND origin_issue = ?' : ''}
    ORDER BY (status = 'open') DESC, COALESCE(closed_at, created_at) DESC, id DESC`).all(...repos, ...(only ? [only.repo, only.issue] : []));
  const open = rows.filter((r) => r.status === 'open');
  const picked = only ? rows : [...open, ...rows.filter((r) => r.status !== 'open').slice(0, DONE_TASKS)];
  const jobsOf = db.prepare(`SELECT id, repository_id, executed_by_repository_id, job_key, issue_number, pr_number, stage, title, data FROM job
    WHERE cross_repo_task_id = ? ORDER BY id`);
  const eventsOf = db.prepare('SELECT stage, entered_at, left_at FROM stage_event WHERE job_id = ? ORDER BY id');
  return picked.map((row) => {
    // A part of a repository that does not contribute is left out of everything (parts, inbox, minutes, cost, failures) and only counted.
    const all = jobsOf.all(row.id);
    const jobs = all.filter((j) => shown.has(j.repository_id));
    return taskOf(row, jobs, (id) => eventsOf.all(id), now, all.length - jobs.length);
  });
}
