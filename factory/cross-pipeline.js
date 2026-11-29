// "Pipeline for cross-repo task" (design board A): in the Product scope, pick a cross-repo task and see one row of the seven stages per
// repository (done, running, waiting for another repository, waiting for a person, pending). Pure helpers: they run in the browser
// (imported by dashboard.js) and in Node (the tests). Every value that reaches markup is escaped; texts come from the dictionary `T`.
import { formatMinutes, trackOf } from './cross-repo-view.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const list = (value) => (Array.isArray(value) ? value : []);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sentence = (template, values) => String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));
const STAGES = ['intake', 'spec', 'build', 'gate', 'review', 'approve', 'merge'];
const openTasks = (tasks) => list(tasks?.tasks).filter((t) => isObject(t) && isObject(t.origin) && t.status === 'open' && Number.isInteger(t.origin.issue));
const partsOf = (task) => list(task?.parts).filter(isObject);

/** The options of the select: one per open cross-repo task, `{ value: 'task:<issue>', label: '#<issue> <title>', issue }`. */
export const crossChoices = (tasks) => openTasks(tasks).map((t) => ({ value: `task:${t.origin.issue}`, label: `#${t.origin.issue} ${t.origin.title ?? ''}`.trim(), issue: t.origin.issue }));

/** The numbers of the chips: repositories, minutes of the task (work plus waiting, null when unknown), minutes waiting, parts at work, parts. */
export function crossStats(task) {
  const parts = partsOf(task);
  const elapsed = task?.minutes?.elapsed;
  const known = isObject(elapsed) && Number.isFinite(elapsed.work) && Number.isFinite(elapsed.wait);
  return {
    repos: new Set(parts.map((p) => p.repository)).size,
    minutes: known ? elapsed.work + elapsed.wait : null,
    waiting: known ? elapsed.wait : null,
    active: parts.filter((p) => p.working === true).length,
    parts: parts.length,
  };
}

const shortName = (tasks, slug) => list(tasks?.product?.repositories).find((r) => r?.repo === slug)?.name ?? String(slug ?? '').split('/').pop();

/** `{ header, rows }` markup of the task chosen (`value` is `task:<issue>`), or null when there is none. */
export function crossPipelineHtml({ tasks, value, T }) {
  const task = openTasks(tasks).find((t) => `task:${t.origin.issue}` === value);
  if (!task) return null;
  const stats = crossStats(task);
  const chips = [sentence(T.pipelineCrossRepos, { n: stats.repos }),
    stats.minutes !== null ? sentence(T.pipelineCrossTotal, { time: formatMinutes(stats.minutes) }) : '',
    stats.waiting ? sentence(T.tasksWaiting, { time: formatMinutes(stats.waiting) }) : '',
    sentence(T.pipelineCrossActive, { a: stats.active, n: stats.parts })].filter(Boolean);
  const header = `<div class="xp-title"><span class="xp-num">#${esc(task.origin.issue)}</span> ${esc(task.origin.title ?? '')}</div>
    <div class="xp-chips">${chips.map((c) => `<span class="pipeline-chip">${esc(c)}</span>`).join('')}</div>`;
  const order = list(tasks?.product?.repositories).map((r) => r?.repo);
  const rank = (p) => { const i = order.indexOf(p.repository); return i < 0 ? order.length : i; };
  const parts = partsOf(task).map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map(({ p }) => p);
  const word = { done: '✓', now: T.crossNow, wait: T.crossWait, you: T.crossYou, '': '○' };
  const rows = parts.map((part) => {
    const track = trackOf(part);
    const chevs = STAGES.map((key, i) => `<span class="xp-chev" data-stage="${key}" data-state="${track[i]}"><b>${esc(T[`stage${key[0].toUpperCase()}${key.slice(1)}`] ?? key)}</b><small>${esc(word[track[i]] ?? '○')}</small></span>`).join('');
    return `<div class="xp-row" data-repo="${esc(part.repository)}"><span class="xp-name">${esc(shortName(tasks, part.repository))}</span>${chevs}</div>`;
  }).join('');
  return { header, rows };
}
