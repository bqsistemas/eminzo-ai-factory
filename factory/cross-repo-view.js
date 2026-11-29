// The dashboard's second view, "Cross-repo tasks": the tasks that span several repositories, read from /tasks.json (the local
// job index; see lib/state/cross-repo.js). Pure helpers: they run in the browser (imported by dashboard.js) and in Node
// (the tests). Every value that reaches markup is escaped; texts come from the dictionary `T`, never from the engine's
// English sentences.
import { githubUrl } from './product-scope.js';

export const VIEW_KEY = 'eminzo-dashboard-view';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const list = (value) => (Array.isArray(value) ? value : []);
const SLUG = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const text = (T, key, fallback = '') => (Object.hasOwn(T, key) ? T[key] : fallback);
/** A dictionary sentence with its `{name}` slots filled with escaped values. The sentence is ours, the values are not: the result is markup-safe. */
const fill = (template, values) => String(template).replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? esc(values[k]) : m));
const tasksOf = (view) => list(view?.tasks).filter((t) => t && typeof t === 'object' && t.origin && typeof t.origin.repo === 'string');

/** True when the view applies: the index answers and the product has a related repository with a checkout on this computer (only those contribute; otherwise there is nothing to cross). */
export const hasTasksView = (view) => view?.index?.available === true
  && list(view?.product?.repositories).filter((r) => r?.role === 'main' || r?.checkout === 'ok').length > 1;

/** The view to show: "tasks" only when it was asked for and the view applies; anything else is the board. */
export const effectiveView = (stored, view) => (stored === 'tasks' && hasTasksView(view) ? 'tasks' : 'board');

/** `45 min`, `2 h 5 min`. */
export function formatMinutes(value) {
  const n = Math.max(0, Math.round(Number(value) || 0));
  return n < 60 ? `${n} min` : `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ''}`;
}

const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const link = (url, label) => `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>`;
const repoLink = (slug, path, label) => (SLUG.test(String(slug)) ? link(`${githubUrl(slug)}${path}`, label) : esc(label));
const waitTarget = (w) => (Number.isInteger(w.issue) ? `${w.repo}#${w.issue}` : `${w.repo} · ${w.job}`);

function partHtml(part, T) {
  const kind = ['main', 'delegated', 'hosted'].includes(part.kind) ? part.kind : 'delegated';
  const runBy = kind === 'hosted' && part.executed_by ? `<span class="tpart-run">${fill(T.tasksRunBy, { main: part.executed_by })}</span>` : '';
  const pr = Number.isInteger(part.pr) ? `<span class="tpart-pr">${repoLink(part.pr_repo ?? part.repository, `/pull/${part.pr}`, `PR #${part.pr}`)}</span>` : '';
  const waits = list(part.waits).map((w) => `<span class="twait" data-state="${esc(w.state)}">${fill(text(T, `tasksWait_${w.state}`, T.tasksWait_waiting), { target: waitTarget(w) })}</span>`).join('');
  const cost = part.cost_usd === null || part.cost_usd === undefined
    ? `<span class="tpart-cost muted">${esc(T.tasksCostUnknown)}</span>` : `<span class="tpart-cost">${esc(money(part.cost_usd))}</span>`;
  return `<li class="tpart" data-kind="${kind}" data-repo="${esc(part.repository)}" data-job="${esc(part.job)}">
    <span class="tpart-kind">${esc(T[`tasksKind_${kind}`])}</span>
    <span class="tpart-name"><b>${esc(part.repository)}</b> · ${esc(part.job)}</span>
    <span class="tpart-stage">${esc(part.stage)}</span>${runBy}${pr}${waits}${cost}</li>`;
}

function inboxItemHtml(item, task, T) {
  const part = list(task.parts).find((p) => p.repository === item.repository && p.job === item.job);
  const label = item.kind === 'merge' && part?.kind === 'hosted'
    ? fill(T.tasksInbox_merge_hosted, { repo: part.pr_repo ?? part.repository, main: part.executed_by ?? '' })
    : esc(text(T, `tasksInbox_${item.kind}`, item.kind));
  return `<li class="tinbox-item" data-kind="${esc(item.kind)}"><span class="tinbox-label">${label}</span>
    <span class="tinbox-where"><b>${esc(item.repository)}</b> · ${esc(item.job)}</span>
    <span class="tinbox-task">${esc(`${task.origin.repo}#${task.origin.issue}`)}</span></li>`;
}

const reasonText = (reason, T) => (reason === 'rejected' ? T.tasksReasonRejected : reason === 'a wait failed' ? T.tasksReasonWait
  : String(reason).startsWith('needs a person') ? T.tasksReasonPerson : reason);
const HOSTED_NOTE = /^built by a hosted job of /;
const noteHtml = (note, T) => (HOSTED_NOTE.test(String(note)) ? fill(T.tasksHostedNote, { main: String(note).replace(HOSTED_NOTE, '') }) : esc(note));

function taskHtml(task, T) {
  const { repo, issue, title } = task.origin;
  const status = ['open', 'done', 'stopped'].includes(task.status) ? task.status : 'open';
  const failures = list(task.failures);
  const costs = list(task.cost_by_repository)
    .map((c) => `<li><b>${esc(c.repository)}</b> ${esc(money(c.cost_usd))}${c.note ? ` <span class="muted">${noteHtml(c.note, T)}</span>` : ''}</li>`).join('');
  const failure = (f) => `<li data-cross-repo="${f.cross_repo === true}"><b>${esc(f.repository)}</b> · ${esc(f.job)} <span class="muted">${esc(reasonText(f.reason, T))}</span>${f.cross_repo === true ? ` <span class="chip">${esc(T.tasksCrossRepo)}</span>` : ''}</li>`;
  return `<article class="task" data-repo="${esc(repo)}" data-issue="${esc(issue)}" data-status="${status}">
    <header class="task-head"><h3>${repoLink(repo, `/issues/${Number(issue)}`, `${repo}#${issue}`)}${title ? ` <span class="task-title">${esc(title)}</span>` : ''}</h3>
      <span class="task-status">${esc(T[`tasksStatus_${status}`])}</span>
      <span class="task-minutes" title="${fill(T.tasksEffort, { work: formatMinutes(task.minutes?.effort?.work), wait: formatMinutes(task.minutes?.effort?.wait) })}"><span>${fill(T.tasksWork, { time: formatMinutes(task.minutes?.elapsed?.work) })}</span> <span>${fill(T.tasksWaiting, { time: formatMinutes(task.minutes?.elapsed?.wait) })}</span></span>
      <span class="task-effort muted">${fill(T.tasksEffort, { work: formatMinutes(task.minutes?.effort?.work), wait: formatMinutes(task.minutes?.effort?.wait) })}</span></header>
    <ol class="task-parts">${list(task.parts).map((p) => partHtml(p, T)).join('')}</ol>
    ${costs ? `<div class="task-cost"><h4>${esc(T.tasksCost)}</h4><ul>${costs}</ul></div>` : ''}
    ${failures.length ? `<div class="task-failures"><h4>${esc(T.tasksFailures)}</h4><ul>${failures.map(failure).join('')}</ul></div>` : ''}
  </article>`;
}

/**
 * The whole view: the inbox first (what waits on a person, across every task), then one track per task, then a note that says
 * the data is from this computer and how minutes are counted.
 */
export function tasksViewHtml({ view, T }) {
  const tasks = tasksOf(view);
  const inbox = tasks.flatMap((task) => list(task.inbox).map((item) => inboxItemHtml(item, task, T)));
  const head = `<section class="tasks-inbox" aria-label="${esc(T.tasksInboxTitle)}"><h2>${esc(T.tasksInboxTitle)} <span class="count">${inbox.length}</span></h2>
    ${inbox.length ? `<ul>${inbox.join('')}</ul>` : `<p class="muted">${esc(T.tasksInboxEmpty)}</p>`}</section>`;
  const body = tasks.length ? tasks.map((t) => taskHtml(t, T)).join('') : `<p class="empty">${esc(T.tasksEmpty)}</p>`;
  return `${head}<section class="tasks-list" aria-label="${esc(T.viewTasks)}">${body}</section><p class="tasks-note muted">${esc(T.tasksFromComputer)} ${esc(T.tasksHow)}</p>`;
}
