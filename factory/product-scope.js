// The dashboard's "Product" scope: the jobs of the open repository and of its related repositories on one board, one
// row per repository, read from /product.json (the local job index; see lib/product-view.js). Pure helpers: they run in
// the browser (imported by dashboard.js) and in Node (the tests). Every value that reaches markup is escaped.
import { laneTone, olderMergedHtml, splitMerged } from './activity.js';

export const SCOPE_KEY = 'eminzo-dashboard-scope';
export const GROUP_KEY = 'eminzo-dashboard-group';
const ALERT = new Set(['needs-human', 'needs-info', 'awaiting-merge']);
const PERSON = new Set(['needs-human', 'needs-info', 'awaiting-merge']);
const FINAL = new Set(['merged', 'rejected']);
const COLLAPSIBLE = FINAL;
const SEPARATOR = '~'; // not part of a job id, so a foreign job id can never equal one of the open repository

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const list = (value) => (Array.isArray(value) ? value : []);
const jobsOf = (view) => list(view?.jobs).filter((j) => j && typeof j === 'object' && typeof j.id === 'string');
const entriesOf = (view) => list(view?.product?.repositories).filter((e) => e && typeof e.repo === 'string');

/** True when the product has more than one repository (otherwise there is nothing to switch to). */
export const hasProduct = (view) => entriesOf(view).length > 1;

/** The scope to show: "product" only when it was asked for and the product has several repositories. */
export const effectiveScope = (stored, view) => (stored === 'product' && hasProduct(view) ? 'product' : 'repo');

/**
 * Where the files of a job are read from, or null when there is no drawer for it:
 * 'own' (the open repository's job: this factory folder), 'hosted' (a part this factory builds in a related repository without a
 * factory: it is indexed under that repository, but its files are in this factory folder) or 'related' (a job of a related
 * repository with its own factory and a checkout that is ok on this computer: read only from that checkout).
 */
export function jobSource(job, view) {
  if (!job || typeof job.repository !== 'string') return null;
  const main = view?.product?.main;
  if (job.repository === main) return 'own';
  if (job.hosted && typeof job.hosted === 'object' && typeof job.executed_by === 'string' && job.executed_by === main) return 'hosted';
  const entry = entriesOf(view).find((e) => e.repo === job.repository);
  return entry?.role === 'related' && entry.checkout === 'ok' && entry.factory === 'installed' ? 'related' : null;
}

/** True when the job has a drawer (see jobSource). */
export const canOpenJob = (job, view) => jobSource(job, view) !== null;

/** The raw job id of a card or a scoped job: the id its files are stored under, never the `name~id` of the flat views. */
export const rawIdOf = (job) => (typeof job?.raw_id === 'string' ? job.raw_id : job?.id);

/** The i18n key of what to say next to a repository's name, or null. */
export function repoNote(entry) {
  if (entry?.checkout && entry.checkout !== 'ok') return 'productNotOnComputer';
  return entry?.factory === 'not-installed' ? 'productNoFactory' : null;
}

/** The GitHub address of a repository slug (owner/name). */
export const githubUrl = (slug) => `https://github.com/${slug}`;

const nameOf = (view, slug) => entriesOf(view).find((e) => e.repo === slug)?.name ?? String(slug).split('/').pop();

/**
 * The product's jobs for the views that take one flat list (the pipeline select, the office, the header stats), labelled
 * with their repository. The open repository's jobs and the parts it hosts keep their id; the others get `<name>~<id>` and no
 * issue number, so ids never collide and the office shows repository and job. `raw_id` is always the id the files are stored under.
 */
export function scopedJobs(view) {
  return jobsOf(view).map((job) => {
    const name = nameOf(view, job.repository);
    const label = `${name} · ${job.title || job.id}`;
    // The open repository's jobs and the parts it hosts keep their id (their files are in this factory folder); the others are prefixed.
    return jobSource(job, view) === 'own' || jobSource(job, view) === 'hosted'
      ? { ...job, raw_id: job.id, title: label }
      : { ...job, raw_id: job.id, id: `${name}${SEPARATOR}${job.id}`, title: label, issue: null };
  });
}

/** One row per repository of the product, in order: `{ entry, note, openable, lanes: { [stage]: job[] }, total }`. `openable`: the repository's own jobs have a drawer. */
export function productRows(view, columns) {
  const known = new Set(columns.map(([key]) => key));
  return entriesOf(view).map((entry) => {
    const lanes = Object.fromEntries(columns.map(([key]) => [key, []]));
    const own = jobsOf(view).filter((j) => j.repository === entry.repo);
    for (const job of own) lanes[known.has(job.stage) ? job.stage : columns[0][0]].push(job);
    return { entry, note: repoNote(entry), openable: jobSource({ repository: entry.repo }, view) !== null, lanes, total: own.length };
  });
}


/** The stages no row has a job in: their lane stays narrow. */
export const emptyLanes = (rows, columns) => new Set(columns.map(([key]) => key).filter((key) => rows.every((r) => r.lanes[key].length === 0)));

export const unavailableText = (T) => T.productNeedsIndex;

// --- what a card and a row head say beyond the job itself (design boards A and A2) ----------------------------------------------

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const tasksOf = (tasks) => list(tasks?.tasks).filter((t) => isObject(t) && isObject(t.origin));
const partsOf = (task) => list(task?.parts).filter(isObject);
const rawOf = (job) => (typeof job?.raw_id === 'string' ? job.raw_id : job?.id);
const isWait = (w) => isObject(w) && typeof w.repo === 'string' && w.state !== 'satisfied';

/** The cross-repo task a job is a part of (by repository and raw job id): `{ issue, tone, title, repos }` or null for a loose job. `tone` is `a` or `b` by the order of the tasks. */
function taskFound(tasks, job) {
  const all = tasksOf(tasks);
  for (let i = 0; i < all.length; i++) {
    if (partsOf(all[i]).some((p) => p.repository === job?.repository && p.job === rawOf(job))) {
      return { issue: all[i].origin.issue, tone: i % 2 === 0 ? 'a' : 'b', title: all[i].origin.title, repos: new Set(partsOf(all[i]).map((p) => p.repository)).size };
    }
  }
  return null;
}

/** The label of a card: the number of its cross-repo task and a tone (two alternate, so neighbouring tasks differ). Null for a loose job. */
export function taskLabelOf(tasks, job) {
  const found = taskFound(tasks, job);
  return found && Number.isInteger(found.issue) ? { issue: found.issue, tone: found.tone } : null;
}

/** What the job still waits for in other repositories: `[{ name, ref, since }]` with the repository's short name, `#issue` (or the job id) and since when (or null). */
export function waitsOf(job, view) {
  return list(job?.repo_wait).filter(isWait).map((w) => ({ name: nameOf(view, w.repo), ref: Number.isInteger(w.issue) ? `#${w.issue}` : String(w.job ?? ''), since: typeof w.since === 'string' ? w.since : null }));
}

/** True when a person has to act on the job: it is in needs-info, awaiting-merge or needs-human, or in a spec review nobody approved yet (and that waits for no repository). */
export function waitingForPerson(job) {
  if (!isObject(job)) return false;
  if (PERSON.has(job.stage)) return true;
  return job.stage === 'spec-review' && !job.spec_approved && !list(job.repo_wait).some(isWait);
}

/** How many parts of other repositories wait for this job (its pull request being merged). A hosted part has nobody waiting for it. */
export function unblocksOf(tasks, job) {
  if (!isObject(job) || job.hosted) return 0;
  const id = rawOf(job);
  const item = tasksOf(tasks).flatMap((t) => list(t.inbox)).find((i) => isObject(i) && i.repository === job.repository && i.job === id && Number.isInteger(i.unblocks));
  if (item) return item.unblocks;
  return tasksOf(tasks).flatMap(partsOf).filter((p) => p.repository !== job.repository
    && list(p.waits).some((w) => isObject(w) && w.state === 'waiting' && w.repo === job.repository && (w.issue !== undefined ? w.issue === job.issue : w.job === id))).length;
}

/** The extras of a card: its task label, its waits, who runs it (hosted), whether a person has to act, and (awaiting merge) how many parts its merge unblocks. */
export function cardExtras(job, view, tasks) {
  const runBy = job?.hosted && typeof job.executed_by === 'string' ? nameOf(view, job.executed_by) : null;
  const task = taskLabelOf(tasks, job);
  // "Loose": a job in progress that belongs to no cross-repo task (only said when the tasks answered, so a missing answer stays silent).
  const loose = tasksOf(tasks).length > 0 && task === null && !FINAL.has(job?.stage);
  return { task, waits: waitsOf(job, view), runBy, person: waitingForPerson(job), unblocks: job?.stage === 'awaiting-merge' ? unblocksOf(tasks, job) : 0, loose };
}

/** The jobs of the product the user sees waiting, by kind, for the orange pill. */
export function parkedCounts(jobs) {
  const stage = (s) => list(jobs).filter((j) => j?.stage === s).length;
  return { human: stage('needs-human'), info: stage('needs-info'), merge: stage('awaiting-merge') };
}

/** `main`, `factory` (related, with its own factory), `none` (related, no factory) or `unknown`. */
const roleOf = (entry) => (entry?.role === 'main' ? 'main' : entry?.factory === 'installed' ? 'factory' : entry?.factory === 'not-installed' ? 'none' : 'unknown');

/**
 * What a row head says about a repository: its role chip, how many of its jobs wait for a person, and its capacity. `slots` is the
 * jobs holding a slot out of its limit (and how many are hosted parts, with the names of the repositories they change); `parts`,
 * for a repository without a factory, is how many of its parts are being run for it and by whom. Null when the answer has no data.
 */
export function rowHead(entry, jobs, view, tasks) {
  const own = list(jobs).filter((j) => j?.repository === entry?.repo);
  const role = roleOf(entry);
  const person = own.filter(waitingForPerson).length;
  const cap = list(tasks?.capacity).find((c) => isObject(c) && c.repo === entry?.repo);
  let slots = null;
  if (cap && Number.isInteger(cap.active) && cap.active > 0 && Number.isInteger(cap.limit)) {
    const names = [...new Set(list(jobs).filter((j) => j?.hosted && j.executed_by === entry.repo && !FINAL.has(j.stage) && !PERSON.has(j.stage)).map((j) => String(j.hosted.name ?? '')).filter(Boolean))];
    const hostedCount = Number.isInteger(cap.hosted) ? cap.hosted : 0;
    slots = { active: cap.active, limit: cap.limit, hosted: hostedCount, names: hostedCount > 0 ? names : [] };
  }
  let parts = null;
  if (role === 'none') {
    const running = own.filter((j) => j.hosted && typeof j.executed_by === 'string' && !FINAL.has(j.stage) && !PERSON.has(j.stage));
    if (running.length) parts = { n: running.length, main: nameOf(view, running[0].executed_by) };
  }
  return { role, person, slots, parts };
}

/** The stored grouping applies only when the tasks answered; anything else groups by repository. */
export const effectiveGroup = (stored, tasks) => (stored === 'task' && tasksOf(tasks).length > 0 ? 'task' : 'repo');

/**
 * The rows of the board. By repository (default): one per repository of the product, as `productRows`, with a `key`. By task: one per
 * cross-repo task that has a job here, then the loose jobs (`key: 'loose'`), each `{ key, task, lanes, total }` (`task` is null for the loose row).
 */
export function groupedRows(view, columns, tasks, group = 'repo') {
  if (group !== 'task' || !tasksOf(tasks).length) return productRows(view, columns).map((row) => ({ ...row, key: row.entry.repo, task: null }));
  const known = new Set(columns.map(([key]) => key));
  const make = (key, task) => ({ key, entry: null, note: null, openable: true, task, lanes: Object.fromEntries(columns.map(([k]) => [k, []])), total: 0 });
  const rows = new Map(tasksOf(tasks).map((t) => [`task:${t.origin.issue}`, make(`task:${t.origin.issue}`, { issue: t.origin.issue, title: t.origin.title ?? '', repos: new Set(partsOf(t).map((p) => p.repository)).size })]));
  const loose = make('loose', null);
  for (const job of jobsOf(view)) {
    const found = taskFound(tasks, job);
    const row = found ? rows.get(`task:${found.issue}`) ?? loose : loose;
    row.lanes[known.has(job.stage) ? job.stage : columns[0][0]].push(job);
    row.total += 1;
  }
  return [...rows.values(), loose].filter((r) => r.total > 0);
}

const fillText = (template, values) => String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));
const chip = (tone, label) => `<span class="chip t-${tone}">${esc(label)}</span>`;

function headHtml(row, jobs, view, tasks, T, openable, hint) {
  if (!row.entry) {
    const body = row.task
      ? `<b class="prow-name">${esc(fillText(T.tasksWhere, { task: row.task.issue }))}</b><span class="prow-note">${esc(row.task.title)}</span>${chip('info', fillText(T.groupRepos, { n: row.task.repos }))}`
      : `<b class="prow-name">${esc(T.groupLoose)}</b>`;
    return `<div class="prow-head"${row.task ? ` data-task="${esc(row.task.issue)}"` : ' data-task=""'}>${body}</div>`;
  }
  const info = rowHead(row.entry, jobs, view, tasks);
  const role = info.role === 'main' ? chip('info', T.rowMain) : info.role === 'factory' ? chip('ok', T.rowFactory) : info.role === 'none' ? chip('warn', T.productNoFactory) : '';
  const person = info.person ? chip('alert', fillText(info.person === 1 ? T.tasksChipPersonOne : T.tasksChipPerson, { n: info.person })) : '';
  const note = row.note && row.note !== 'productNoFactory' ? `<span class="prow-note">${esc(T[row.note])}</span>` : '';
  let capacity = '';
  if (info.slots) capacity = fillText(info.slots.hosted > 0 && info.slots.names.length ? T.rowSlotsHosted : T.rowSlots, { ...info.slots, names: info.slots.names.join(', ') });
  else if (info.parts) capacity = fillText(info.parts.n === 1 ? T.rowPartsOne : T.rowParts, info.parts);
  return `<div class="prow-head" data-repo="${esc(row.entry.repo)}" data-openable="${openable}"${hint}><b class="prow-name">${esc(row.entry.name)}</b>${role}${person}${note}${capacity ? `<span class="prow-note">${esc(capacity)}</span>` : ''}</div>`;
}

/**
 * The board of the Product scope, as design boards A and A2 draw it: ONE grid with a column of row heads and the same lanes as the
 * repository board, each lane spanning every row with a cell per row. A lane no row has a job in stays thin (no cells).
 * `card(job, { openable, source, repoUrl, repoName, offline, extras, showRepo })` renders one card: `source` is where its drawer reads
 * from (see jobSource), `offline` is true when its repository has no usable checkout on this computer, `extras` is `cardExtras`.
 * `tasks` is the answer of /tasks.json (or null); `group` is `repo` or `task`.
 */
export function productBoardHtml({ view, columns, T, card, olderOpen = false, now = Date.now(), tasks = null, group = 'repo', expanded = new Set() }) {
  const rows = groupedRows(view, columns, tasks, effectiveGroup(group, tasks));
  const quiet = emptyLanes(rows, columns);
  const all = jobsOf(view);
  const byTask = rows.some((r) => !r.entry);
  const anyPerson = all.some(waitingForPerson); // the board then says which cards do NOT wait for a person
  const heads = rows.map((row) => {
    const openable = !row.entry || row.openable || all.some((j) => j.repository === row.entry.repo && canOpenJob(j, view));
    return headHtml(row, all, view, tasks, T, openable, openable ? '' : ` title="${esc(T.productOpenRepo)}"`);
  }).join('');
  // The history lanes stay thin with their count (as in the boards) until the person opens them.
  const shut = (key, total) => quiet.has(key) || (COLLAPSIBLE.has(key) && !expanded.has(key) && total > 0);
  const totalOf = (key) => rows.reduce((n, r) => n + r.lanes[key].length, 0);
  const lanes = columns.map(([key, label]) => {
    const total = totalOf(key);
    const thin = shut(key, total);
    const toggle = COLLAPSIBLE.has(key) && total > 0 ? ` data-expand="${esc(key)}" aria-expanded="${!thin}"` : '';
    const tone = laneTone(key);
    const open = (j, row) => {
      const source = jobSource(j, view);
      const entry = row.entry ?? entriesOf(view).find((e) => e.repo === j.repository);
      return card(j, { openable: source !== null, source, repoUrl: githubUrl(j.repository), repoName: entry?.name ?? nameOf(view, j.repository), offline: entry ? entry.checkout !== 'ok' : false, extras: { ...cardExtras(j, view, tasks), repoWaitHint: anyPerson }, showRepo: byTask });
    };
    const cells = thin ? '' : rows.map((row) => {
      const jobs = row.lanes[key];
      let body = jobs.map((j) => open(j, row)).join('');
      if (key === 'merged') {
        const { recent, older } = splitMerged(jobs);
        body = recent.map((j) => open(j, row)).join('') + olderMergedHtml(older, T.olderMerged.replace('{n}', older.length), olderOpen, now, T);
      }
      return `<div class="pcell">${body}</div>`;
    }).join('');
    return `<section class="col tone-${tone} ${ALERT.has(key) && total ? 'alert' : ''} ${thin ? 'quiet' : ''}${thin && toggle ? ' collapsed' : ''}" data-stage="${esc(key)}"${toggle} aria-label="${esc(label)}">
      <h2${toggle ? ' role="button" tabindex="0"' : ''}><span class="dot" aria-hidden="true"></span><span class="lane-title">${esc(label)}</span><span class="count">${total}</span></h2>${cells}</section>`;
  }).join('');
  const template = columns.map(([key]) => (shut(key, totalOf(key)) ? '30px' : 'minmax(180px, 1fr)')).join(' ');
  return `<div class="pgrid" style="grid-template-columns: 132px ${template}; grid-template-rows: auto repeat(${rows.length}, minmax(150px, auto))">
    <div class="prows">${'<div></div>'}${heads}</div>${lanes}</div>`;
}
