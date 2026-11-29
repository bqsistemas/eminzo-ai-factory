// The dashboard's second view, "Cross-repo tasks": the tasks that span several repositories, read from /tasks.json (the local
// job index; see lib/state/cross-repo.js). Pure helpers: they run in the browser (imported by dashboard.js) and in Node (the
// tests). Every value that reaches markup is escaped; texts come from the dictionary `T`, never from the engine's English
// sentences (inbox[].text, notes). Layout follows design boards B (agents at work) and B2 (parts that wait for a person).
import { STAGE_COLUMNS } from './activity.js';
import { githubUrl } from './product-scope.js';

export const VIEW_KEY = 'eminzo-dashboard-view';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const list = (value) => (Array.isArray(value) ? value : []);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const SLUG = { test: (v) => /^[\w.-]{1,100}\/[\w.-]{1,100}$/.test(v) && v.split('/').every((part) => /[^.]/.test(part)) }; // owner/name with no dots-only segment
const text = (T, key, fallback = '') => (isObject(T) && Object.hasOwn(T, key) ? T[key] : fallback);
/** A dictionary sentence with its `{name}` slots filled. Plain text: escape it (or build markup from escaped parts) before it reaches the page. */
const sentence = (template, values) => String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));
/** `sentence` for markup: the sentence is ours, the values are not, so they are escaped. */
const fill = (template, values) => String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? esc(values[k]) : m));
const tasksOf = (view) => list(view?.tasks).filter((t) => isObject(t) && isObject(t.origin) && typeof t.origin.repo === 'string');
const partsOf = (task) => list(task?.parts).filter(isObject);
const reposOf = (view) => list(view?.product?.repositories).filter((r) => isObject(r) && typeof r.repo === 'string');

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
const link = (url, label, cls = '') => `<a${cls ? ` class="${cls}"` : ''} href="${esc(url)}" target="_blank" rel="noopener">${esc(label)}</a>`;
const repoLink = (slug, path, label, cls) => (SLUG.test(String(slug)) ? link(`${githubUrl(slug)}${path}`, label, cls) : esc(label));
const plural = (n, one, many) => (n === 1 ? one : many);

/** The short name of a repository of the product (`name`), else the part of the slug after the slash. */
export function shortName(view, slug) {
  const entry = reposOf(view).find((r) => r.repo === slug);
  const name = typeof entry?.name === 'string' && entry.name ? entry.name : String(slug ?? '').split('/').pop();
  return name || String(slug ?? '');
}

/** The moment the answer was computed for (a minute), which every "since" is measured against; the clock of this browser when the answer has none. */
const asOf = (view, now = Date.now) => {
  const t = Date.parse(view?.as_of ?? '');
  return Number.isFinite(t) ? t : (typeof now === 'function' ? now() : now);
};
const minutesSince = (view, since, now) => {
  const t = Date.parse(since ?? '');
  return Number.isFinite(t) ? Math.max(0, (asOf(view, now) - t) / 60_000) : null;
};

// --- the track and the status -----------------------------------------------------------------------------------------------

const STAGE_INDEX = { intake: 0, 'needs-info': 0, spec: 1, 'spec-review': 1, build: 2, gate: 3, review: 4, approve: 5, merging: 6, 'awaiting-merge': 6 };
const TRACK_LABELS = ['Intake', 'Spec', 'Build', 'Gate', 'Review', 'Approve', 'Merge'];
const PEOPLE = new Set(['needs-info', 'needs-human', 'awaiting-merge']);
const FINAL = new Set(['merged', 'rejected']);
const stageLabel = (stage) => STAGE_COLUMNS.find(([key]) => key === stage)?.[1] ?? String(stage ?? '');
const waitingOn = (part) => list(part?.waits).some((w) => isObject(w) && w.state === 'waiting');

/**
 * The seven segments of a part: `done` before its stage, then the stage itself as `now` (an agent or the checks work), `wait`
 * (held by another repository) or `you` (a person has to act), and empty after. Merged is all done; rejected is all empty.
 */
export function trackOf(part) {
  const track = Array(7).fill('');
  if (!isObject(part)) return track;
  if (part.stage === 'merged') return track.fill('done');
  const at = (stage) => (Object.hasOwn(STAGE_INDEX, stage) ? STAGE_INDEX[stage] : undefined);
  const index = part.stage === 'needs-human' ? (at(part.parked_from) ?? 2) : at(part.stage);
  if (index === undefined) return track;
  track.fill('done', 0, index);
  const person = PEOPLE.has(part.stage) || (part.stage === 'spec-review' && part.approved !== true);
  track[index] = person ? 'you' : waitingOn(part) || part.working === false ? 'wait' : 'now';
  return track;
}

const AGENT_LABELS = {
  intake: 'Intake', 'spec-writer': 'Spec writer', builder: 'Builder', approver: 'Approver',
  'review-security': 'Security reviewer', 'review-ux': 'UX reviewer', 'review-ui': 'UI reviewer', 'review-code': 'Code reviewer',
};
const agentLabel = (role) => (Object.hasOwn(AGENT_LABELS, role) ? AGENT_LABELS[role] : String(role));
const LENSES = ['code', 'security', 'ux', 'ui'];
const failedLens = (part) => LENSES.find((lens) => part?.reviews?.[lens] === 'CHANGES') ?? null;

/** The part (of the same task) a wait points at. */
function providerOf(wait, task) {
  return partsOf(task).find((p) => p.repository === wait.repo && (wait.issue !== undefined ? p.issue === wait.issue : p.job === wait.job)) ?? null;
}

/**
 * The two lines of the Status column: a bold `title` and a small `sub`, and a `tone` that colours the title (`wait` amber for another
 * repository, `you` orange for a person, `decide` red, empty otherwise). All words come from `T`.
 * @param {object} part a part of cross_repo_tasks, or a loose job
 * @param {{ task?: object|null, view?: object|null, T: object, now?: Function|number }} ctx
 */
export function statusOf(part, { task = null, view = null, T = {}, now } = {}) {
  const t = (key, values = {}) => sentence(text(T, key), values);
  if (!isObject(part)) return { title: '', sub: '', tone: '' };
  const { stage } = part;
  const since = minutesSince(view, part.stage_since, now);
  const time = since === null ? '' : formatMinutes(since);
  const round = Number.isInteger(part.round) && Number.isInteger(part.max_rounds) ? { n: part.round, m: part.max_rounds } : null;
  const pr = Number.isInteger(part.pr) ? part.pr : null;
  if (stage === 'merged') return { title: t('tasksSt_merged'), sub: '', tone: '' };
  if (stage === 'rejected') return { title: t('tasksSt_rejected'), sub: '', tone: '' };
  if (stage === 'needs-info') return { title: t('tasksSt_answer'), sub: t('tasksSt_answerSub', { issue: part.issue ?? '' }), tone: 'you' };
  if (stage === 'awaiting-merge') {
    const ago = since === null ? '' : t('tasksAgo', { time });
    const sub = part.hosted === true
      ? t('tasksSt_mergeHostedSub', { repo: shortName(view, part.repository) })
      : t('tasksSt_mergeSub', { ago });
    return { title: pr === null ? t('tasksSt_mergeNoPr') : t('tasksSt_merge', { pr }), sub: sub.replace(/ ·\s*$/, ''), tone: 'you' };
  }
  if (stage === 'needs-human') {
    const lens = failedLens(part);
    const base = round ? t('tasksSt_humanSub', round) : stageLabel(stage);
    return { title: t('tasksSt_decide'), sub: lens ? `${base} · ${t(`tasksLens_${lens}`, {})}` : base, tone: 'decide' };
  }
  if (stage === 'spec-review' && part.approved !== true) return { title: t('tasksSt_approve'), sub: stageLabel(stage), tone: 'you' };
  if (waitingOn(part)) {
    const wait = list(part.waits).find((w) => isObject(w) && w.state === 'waiting');
    const provider = task ? providerOf(wait, task) : null;
    const minutes = formatMinutes(part.minutes?.wait ?? since);
    const title = provider && Number.isInteger(provider.step) ? t('tasksSt_waitStep', { n: provider.step }) : t('tasksSt_waitOther');
    const sub = provider?.stage === 'awaiting-merge' && Number.isInteger(provider.pr) ? t('tasksSt_waitPr', { pr: provider.pr })
      : part.approved === true ? t('tasksSt_waitApproved', { time: minutes }) : t('tasksSt_waitIdle', { time: minutes });
    return { title, sub, tone: 'wait' };
  }
  const head = round ? t('tasksSt_stage', { stage: stageLabel(stage), ...round }) : stageLabel(stage);
  if (list(part.agents).length) return { title: head, sub: t('tasksSt_working', { agents: list(part.agents).map(agentLabel).join(', '), time }).replace(/ · $/, ''), tone: '' };
  if (stage === 'gate' && part.working !== false) return { title: head, sub: t('tasksSt_checks', { time }).replace(/ · $/, ''), tone: '' };
  return { title: head, sub: part.working === false ? t('tasksSt_idle') : t('tasksSt_running', { time }).replace(/ · $/, ''), tone: part.working === false ? 'wait' : '' };
}

// --- numbers ----------------------------------------------------------------------------------------------------------------

const openTasks = (view) => tasksOf(view).filter((t) => t.status === 'open');
const allParts = (view) => [...openTasks(view).flatMap(partsOf), ...list(view?.loose_jobs).filter(isObject)];
const costOf = (task) => (list(task.cost_by_repository).length
  ? list(task.cost_by_repository).reduce((n, c) => n + (Number(c.cost_usd) || 0), 0)
  : partsOf(task).reduce((n, p) => n + (Number(p.cost_usd) || 0), 0));

/** The five numbers of the KPI strip. `agents` is null when the answer has no machine block (the cell is then hidden, never a zero). */
export function kpisOf(view) {
  const parts = allParts(view);
  const own = openTasks(view).flatMap(partsOf);
  const agents = view?.machine?.agents_total;
  return {
    tasks: openTasks(view).length,
    working: parts.filter((p) => p.working === true && !FINAL.has(p.stage)).length,
    repoWait: own.filter((p) => waitingOn(p) && !FINAL.has(p.stage) && PEOPLE.has(p.stage) === false).length,
    person: openTasks(view).reduce((n, t) => n + list(t.inbox).length, 0),
    agents: Number.isInteger(agents) ? agents : null,
  };
}

/** What waits on a person, over every open task: `{ item, task, part }` ordered by impact. */
export function impactOrder(view) {
  const rows = openTasks(view).flatMap((task) => list(task.inbox).filter(isObject).map((item) => ({
    item, task, part: partsOf(task).find((p) => p.repository === item.repository && p.job === item.job) ?? null,
  })));
  // What unblocks more parts first; then what blocks a part from going on at all (an answer, a decision) before a merge nobody waits
  // for; then what has waited longest. Equal rows keep their order.
  const rank = (r) => (r.item.kind === 'merge' ? 1 : 0);
  const since = (r) => { const t = Date.parse(r.item.since ?? ''); return Number.isFinite(t) ? t : Infinity; };
  return rows.map((r, i) => ({ r, i }))
    .sort((a, b) => (b.r.item.unblocks ?? 0) - (a.r.item.unblocks ?? 0) || rank(a.r) - rank(b.r) || since(a.r) - since(b.r) || a.i - b.i).map(({ r }) => r);
}

/** The banners: a repository at its limit of jobs, and a repository without a factory whose parts are running in the main one. */
export function attentionOf(view) {
  const out = [];
  for (const c of list(view?.capacity).filter(isObject)) {
    if (Number.isInteger(c.limit) && Number.isInteger(c.active) && c.active >= c.limit) out.push({ kind: 'limit', repo: c.repo, active: c.active, limit: c.limit });
  }
  const main = view?.product?.main;
  const limit = list(view?.capacity).find((c) => c?.repo === main)?.limit ?? null;
  for (const r of reposOf(view)) {
    if (r.role !== 'related' || r.checkout !== 'ok' || r.factory !== 'not-installed') continue;
    const holding = allParts(view).some((p) => p.hosted === true && p.repository === r.repo && p.working === true);
    if (holding) out.push({ kind: 'no-factory', repo: r.repo, main, limit: Number.isInteger(limit) ? limit : null });
  }
  return out;
}

// --- markup -----------------------------------------------------------------------------------------------------------------

const seg = (aria, buttons) => `<div class="tseg" role="group" aria-label="${esc(aria)}">${buttons.map(([attr, name, pressed]) => `<button type="button" ${attr} aria-pressed="${pressed}">${esc(name)}</button>`).join('')}</div>`;

function headHtml(view, T, live) {
  const main = view?.product?.main;
  const related = reposOf(view).filter((r) => r.role === 'related' && r.checkout === 'ok').length;
  const sub = fill(related === 1 ? text(T, 'tasksSubtitleOne') : text(T, 'tasksSubtitle'), { main: shortName(view, main), n: related });
  return `<div class="tasks-head"><div class="tasks-title"><div class="tasks-name">${esc(shortName(view, main))}</div><div class="muted">${sub}</div></div>
    ${seg(text(T, 'scopeAria'), [['data-scope="repo"', text(T, 'scopeRepo'), 'false'], ['data-scope="product"', sentence(text(T, 'scopeProduct'), { n: reposOf(view).length }), 'true']])}
    ${seg(text(T, 'viewAria'), [['data-view="board"', text(T, 'viewBoard'), 'false'], ['data-view="tasks"', text(T, 'viewTasks'), 'true']])}
    <span class="muted tasks-live"><span class="live-dot" aria-hidden="true">●</span> <span id="tasks-live-text">${esc(live || '')}</span></span></div>`;
}

function kpiHtml(view, T) {
  const k = kpisOf(view);
  const cell = (value, label, cls = '') => `<div><b${cls ? ` class="${cls}"` : ''}>${esc(value)}</b><small>${esc(text(T, label))}</small></div>`;
  return `<div class="kpi">${cell(k.tasks, 'tasksKpiOpen')}${cell(k.working, 'tasksKpiWorking')}${cell(k.repoWait, 'tasksKpiRepoWait', k.repoWait ? 'k-wait' : '')}${cell(k.person, 'tasksKpiPerson', k.person ? 'k-person' : '')}${k.agents === null ? '' : cell(k.agents, 'tasksKpiAgents')}</div>`;
}

function attentionHtml(view, T) {
  const items = attentionOf(view).map((a) => (a.kind === 'limit'
    ? `<div class="attn"><b>${fill(text(T, 'tasksLimitTitle'), { repo: shortName(view, a.repo) })}</b><span>${fill(text(T, 'tasksLimitText'), { active: a.active, limit: a.limit })}</span><a class="lnk" href="#tasks-capacity">${esc(text(T, 'tasksLimitLink'))}</a></div>`
    : `<div class="attn"><b>${fill(text(T, 'tasksNoFactoryTitle'), { repo: shortName(view, a.repo) })}</b><span>${fill(text(a.limit === null ? { ...T, tasksNoFactoryText: text(T, 'tasksNoFactoryTextFree') } : T, 'tasksNoFactoryText'), { main: shortName(view, a.main), limit: a.limit })}</span><a class="lnk" href="#tasks-repos">${esc(text(T, 'tasksNoFactoryLink'))}</a></div>`));
  return items.length ? `<section aria-label="${esc(text(T, 'tasksAttnAria'))}">${items.join('')}</section>` : '';
}

const KIND_CLASS = { merge: 'k-merge', answer: 'k-info', 'approve-spec': 'k-info', decide: 'k-human', 'redo-plan': 'k-human', 'close-part': 'k-human', 'origin-unverified': 'k-human' };

function inboxHtml(view, T, now) {
  const rows = impactOrder(view);
  if (!rows.length) return '';
  const html = rows.map(({ item, task, part }, i) => {
    const kind = String(item.kind);
    const taskNo = task.origin.issue;
    const issue = part?.issue ?? taskNo;
    const title = part?.title ?? item.job;
    const since = minutesSince(view, item.since, now);
    const ago = since === null ? '' : ` · ${fill(text(T, 'tasksAgo'), { time: formatMinutes(since) })}`;
    const hosted = part?.hosted === true;
    const unblocks = Number.isInteger(item.unblocks) ? item.unblocks : 0;
    let head;
    let sub;
    let action;
    const repoSlug = item.repository;
    const prRepo = SLUG.test(String(part?.pr_repo)) ? part.pr_repo : repoSlug;
    if (kind === 'merge') {
      head = Number.isInteger(part?.pr) ? fill(text(T, 'tasksItemMerge'), { pr: part.pr, title }) : esc(title);
      sub = unblocks > 0 ? fill(unblocks === 1 ? text(T, 'tasksSubMergeOne') : text(T, 'tasksSubMerge'), { n: unblocks, task: taskNo })
        : hosted ? fill(text(T, 'tasksSubMergeHosted'), { main: shortName(view, part.executed_by ?? view?.product?.main), repo: shortName(view, prRepo) })
          : fill(text(T, 'tasksSubMergeNone'), {});
      action = Number.isInteger(part?.pr) ? { href: `${githubUrl(prRepo)}/pull/${part.pr}`, label: fill(text(T, 'tasksActMerge'), { pr: part.pr }) } : null;
    } else if (kind === 'answer') {
      head = fill(text(T, 'tasksItemAnswer'), { issue, title });
      sub = fill(text(T, 'tasksSubAnswer'), { repo: shortName(view, repoSlug) });
      action = Number.isInteger(part?.issue) ? { href: `${githubUrl(repoSlug)}/issues/${part.issue}`, label: fill(text(T, 'tasksActIssue'), { issue: part.issue }) } : null;
    } else {
      const lens = failedLens(part);
      const maxed = part && Number.isInteger(part.round) && Number.isInteger(part.max_rounds) && part.round >= part.max_rounds;
      head = kind === 'decide' && maxed && lens ? fill(text(T, 'tasksItemRounds'), { issue, n: part.round, lens: text(T, `tasksLens_${lens}`) }) : fill(text(T, 'tasksItemJob'), { issue, title });
      sub = fill(text(T, ({ decide: maxed ? 'tasksSubDecideMax' : 'tasksSubDecide', 'redo-plan': 'tasksSubRedo', 'close-part': 'tasksSubClose', 'approve-spec': 'tasksSubApprove', 'origin-unverified': 'tasksSubOrigin' })[kind] ?? 'tasksSubDecide'), {});
      action = null;
    }
    const act = action && SLUG.test(String(repoSlug))
      ? `<a class="act${i === 0 ? ' pri' : ''}" href="${esc(action.href)}" target="_blank" rel="noopener">${action.label}</a>`
      : `<button type="button" class="act${i === 0 ? ' pri' : ''}" data-open-job data-repo="${esc(item.repository)}" data-job="${esc(item.job)}">${esc(text(T, 'tasksActJob'))}</button>`;
    return `<div class="it" data-kind="${esc(kind)}"><span class="kind ${KIND_CLASS[kind] ?? 'k-human'}">${esc(text(T, `tasksChip_${kind}`, kind))}</span>
      <div class="what"><b>${head}</b><small>${sub}</small></div>
      <span class="mono muted where">${esc(shortName(view, repoSlug))}<br>${fill(text(T, 'tasksWhere'), { task: taskNo })}${ago}</span>${act}</div>`;
  }).join('');
  return `<section class="inbox" aria-label="${esc(text(T, 'tasksInboxTitle'))}"><div class="ih"><h2>${esc(text(T, 'tasksInboxTitle'))} · ${rows.length}</h2><span>${esc(text(T, 'tasksInboxHint'))}</span></div>${html}</section>`;
}

/** The small line under the repository name: role, issue, pull request; or "Run by <main>" for a hosted part. */
function repoLine(view, part, T) {
  const bits = [];
  if (part.hosted === true) {
    bits.push(fill(text(T, 'tasksRunBy'), { main: shortName(view, part.executed_by ?? view?.product?.main) }));
    if (!Number.isInteger(part.pr)) bits.push(esc(text(T, 'tasksNoIssue')));
  } else {
    if (part.role === 'main' || part.role === 'provides' || part.role === 'consumes') bits.push(esc(text(T, `tasksRole_${part.role}`)));
    if (Number.isInteger(part.issue)) bits.push(repoLink(part.repository, `/issues/${part.issue}`, sentence(text(T, 'tasksIssue'), { n: part.issue })));
  }
  if (Number.isInteger(part.pr)) bits.push(repoLink(part.pr_repo ?? part.repository, `/pull/${part.pr}`, sentence(text(T, 'tasksPr'), { n: part.pr })));
  return bits.join(' · ');
}

/** False for a part whose files are on no disk of this computer: a repository with no usable checkout (a hosted part is read from this factory's folder). */
const readable = (view, part) => {
  if (part.hosted === true) return true;
  const entry = reposOf(view).find((r) => r.repo === part.repository);
  return !entry || entry.checkout === 'ok';
};

function rowHtml(view, part, ctx, T, { ordinal }) {
  const { task } = ctx;
  const status = statusOf(part, { ...ctx, view, T });
  const track = trackOf(part).map((s) => `<i${s ? ` class="${s}"` : ' class=""'}></i>`).join('');
  const cost = part.cost_usd === null || part.cost_usd === undefined
    ? `<span class="cst muted" title="${esc(text(T, 'tasksCostUnknown'))}">–</span>` : `<span class="cst">${esc(money(part.cost_usd))}</span>`;
  const loose = part.kind === 'loose';
  const line = loose
    ? [Number.isInteger(part.issue) ? repoLink(part.repository, `/issues/${part.issue}`, sentence(text(T, 'tasksIssue'), { n: part.issue })) : '', part.title ? esc(part.title) : ''].filter(Boolean).join(' · ')
    : repoLine(view, part, T);
  if (!readable(view, part)) {
    return `<div class="grid part offline" data-openable="false" data-repo="${esc(part.repository)}" data-job="${esc(part.job)}" data-kind="${esc(part.kind)}" data-stage="${esc(part.stage)}">
    ${ordinal ? `<span class="ord">${esc(part.step ?? '')}</span>` : '<span></span>'}
    <div class="rn"><b>${esc(shortName(view, part.repository))}</b><small>${[line, esc(text(T, 'notOnComputer'))].filter(Boolean).join(' · ')}</small></div>
    <div class="trk">${track}</div>
    <div class="stt"><b${status.tone ? ` class="${status.tone}"` : ''}>${esc(status.title)}</b>${status.sub ? `<small>${esc(status.sub)}</small>` : ''}</div>${cost}</div>`;
  }
  return `<div class="grid part" role="button" tabindex="0" data-repo="${esc(part.repository)}" data-job="${esc(part.job)}" data-kind="${esc(part.kind)}" data-stage="${esc(part.stage)}"${part.hosted === true ? ' data-hosted="true"' : ''} aria-label="${esc(sentence(text(T, 'tasksOpenJob'), { job: part.job }))}">
    ${ordinal ? `<span class="ord">${esc(part.step ?? '')}</span>` : '<span></span>'}
    <div class="rn"><b>${esc(shortName(view, part.repository))}</b><small>${line}</small></div>
    <div class="trk">${track}</div>
    <div class="stt"><b${status.tone ? ` class="${status.tone}"` : ''}>${esc(status.title)}</b>${status.sub ? `<small>${esc(status.sub)}</small>` : ''}</div>${cost}</div>`;
}

const gridHead = (T) => `<div class="grid hd"><span></span><span>${esc(text(T, 'tasksColRepo'))}</span><div class="trk">${TRACK_LABELS.map((l) => `<span>${l}</span>`).join('')}</div><span>${esc(text(T, 'tasksColStatus'))}</span><span class="r">${esc(text(T, 'tasksColCost'))}</span></div>`;

function taskHtml(view, task, T) {
  const { repo, issue, title } = task.origin;
  const parts = partsOf(task);
  const person = new Set(list(task.inbox).filter(isObject).map((i) => `${i.repository}/${i.job}`)).size;
  const working = parts.filter((p) => p.working === true).length;
  const waiting = parts.filter((p) => waitingOn(p) && !p.working && !FINAL.has(p.stage)).length;
  const chips = [];
  if (person > 0) chips.push(`<span class="chip t-alert">${fill(person === 1 ? text(T, 'tasksChipPersonOne') : text(T, 'tasksChipPerson'), { n: person })}</span>`);
  if (working > 0 && waiting > 0) chips.push(`<span class="chip t-warn">${fill(text(T, 'tasksChipWorkingWaiting'), { w: working, r: waiting })}</span>`);
  else if (working > 0) chips.push(`<span class="chip t-info">${fill(text(T, 'tasksChipWorking'), { n: working })}</span>`);
  else if (waiting > 0) chips.push(`<span class="chip t-warn">${fill(text(T, 'tasksChipWaiting'), { n: waiting })}</span>`);
  const status = ['open', 'done', 'stopped'].includes(task.status) ? task.status : 'open';
  if (status !== 'open') chips.unshift(`<span class="chip t-muted">${esc(text(T, `tasksStatus_${status}`))}</span>`);
  const elapsed = task.minutes?.elapsed ?? {};
  const total = (Number(elapsed.work) || 0) + (Number(elapsed.wait) || 0);
  // "52 min, 40 waiting": the unit of the wait is left out when the whole task is under an hour.
  const waited = total < 60 ? String(Math.round(Number(elapsed.wait) || 0)) : formatMinutes(elapsed.wait);
  const minutes = Number(elapsed.wait) > 0 ? fill(text(T, 'tasksElapsedWait'), { total: formatMinutes(total), wait: waited }) : esc(formatMinutes(total));
  const merged = parts.filter((p) => p.stage === 'merged').length;
  const rows = parts.map((p) => rowHtml(view, p, { task }, T, { ordinal: true })).join('');
  return `<section class="req" data-repo="${esc(repo)}" data-issue="${esc(issue)}" data-status="${status}">
    <div class="rh"><h3>${repoLink(repo, `/issues/${Number(issue)}`, `#${issue}`, 'num')}${title ? ` ${esc(title)}` : ''}</h3>${chips.join('')}
      <div class="meta"><span>${fill(text(T, 'tasksMerged'), { n: merged, total: parts.length })}</span><span title="${esc(sentence(text(T, 'tasksEffort'), { work: formatMinutes(task.minutes?.effort?.work), wait: formatMinutes(task.minutes?.effort?.wait) }))}">${minutes}</span><span>${esc(money(costOf(task)))}</span></div></div>
    <div class="scroll"><div class="inner">${gridHead(T)}${rows}</div></div></section>`;
}

function looseHtml(view, T) {
  const jobs = list(view?.loose_jobs).filter(isObject);
  if (!jobs.length) return '';
  const rows = jobs.map((p) => rowHtml(view, p, { task: null }, T, { ordinal: false })).join('');
  return `<section class="req" data-loose><div class="rh"><h3>${esc(text(T, 'tasksLooseTitle'))}</h3><span class="chip t-muted">${fill(text(T, 'tasksLooseCount'), { n: jobs.length })}</span><div class="meta"><span>${esc(text(T, 'tasksLooseNote'))}</span></div></div>
    <div class="scroll"><div class="inner">${rows}</div></div></section>`;
}

// --- the right column ------------------------------------------------------------------------------------------------------

function machineBoxHtml(view, T, idle) {
  const m = view?.machine;
  if (!isObject(m) || !Number.isInteger(m.agents_total)) return '';
  const checks = m.checks?.state === 'busy' || m.checks?.state === 'stale' ? fill(text(T, 'tasksMachineChecksOne'), { n: 1 }) : esc(text(T, 'tasksMachineNoChecks'));
  const head = `<div class="mh"><b>${fill(text(T, 'tasksMachineRunning'), { n: m.agents_total })}</b><span class="muted">${idle ? '' : `${esc(text(T, 'tasksMachineNoLimit'))} · `}${checks}</span></div>`;
  if (idle) return `<section class="box" id="tasks-capacity"><span class="cap">${esc(text(T, 'tasksMachineTitle'))}</span>${head}<span class="muted small">${esc(text(T, 'tasksMachineFree'))}</span></section>`;
  const hostedBy = (repo) => [...new Set(allParts(view).filter((p) => p.hosted === true && p.executed_by === repo && p.working === true).map((p) => shortName(view, p.repository)))];
  const lines = list(view?.capacity).filter(isObject).map((c) => {
    const full = Number.isInteger(c.limit) && c.active >= c.limit;
    const hosted = Number.isInteger(c.hosted) && c.hosted > 0 ? hostedBy(c.repo) : [];
    const base = Number.isInteger(c.limit) ? fill(text(T, 'tasksJobsOf'), { active: c.active, limit: c.limit }) : fill(text(T, 'tasksJobsOfNoLimit'), { active: c.active });
    const label = hosted.length ? `${base} · ${fill(c.hosted === 1 ? text(T, 'tasksJobsHostedOne') : text(T, 'tasksJobsHostedMany'), { n: c.hosted, repos: hosted.join(', ') })}` : base;
    return `<div class="ln"><span class="mono">${esc(shortName(view, c.repo))}</span>${full ? `<span class="chip t-warn">${label}</span>` : `<span class="muted small">${label}</span>`}</div>`;
  });
  const main = shortName(view, view?.product?.main);
  const borrowed = reposOf(view).filter((r) => r.role === 'related' && r.checkout === 'ok' && r.factory === 'not-installed')
    .map((r) => `<div class="ln"><span class="mono">${esc(shortName(view, r.repo))}</span><span class="muted small">${fill(text(T, 'tasksUsesSlot'), { main })}</span></div>`);
  return `<section class="box" id="tasks-capacity"><span class="cap">${esc(text(T, 'tasksMachineTitle'))}</span>${head}${lines.join('')}${borrowed.join('')}</section>`;
}

function whoBoxHtml(view, T) {
  const entries = [];
  const add = (part, number) => {
    const where = part.hosted === true ? `${esc(shortName(view, part.repository))}, ${fill(text(T, 'tasksRunBySmall'), { main: shortName(view, part.executed_by ?? view?.product?.main) })}` : esc(shortName(view, part.repository));
    if (part.working !== true) return;
    if (list(part.agents).length) for (const role of list(part.agents)) entries.push({ label: agentLabel(role), where, number });
    else if (part.stage === 'gate') entries.push({ label: text(T, 'tasksWhoGate'), where: `${where} · ${esc(text(T, 'tasksWhoChecks'))}`, number });
  };
  for (const task of openTasks(view)) for (const p of partsOf(task)) add(p, task.origin.issue);
  for (const p of list(view?.loose_jobs).filter(isObject)) add(p, p.issue);
  if (!entries.length) return '';
  entries.sort((a, b) => a.label.localeCompare(b.label) || Number(a.number) - Number(b.number));
  return `<section class="box"><span class="cap">${esc(text(T, 'tasksWhoTitle'))}</span>${entries.map((e) => `<div class="ln"><span><b>${esc(e.label)}</b> <span class="muted">· ${e.where}</span></span><span class="mono muted small">${Number.isInteger(e.number) ? `#${e.number}` : ''}</span></div>`).join('')}</section>`;
}

function reposBoxHtml(view, T) {
  const main = shortName(view, view?.product?.main);
  const lines = reposOf(view).filter((r) => r.role === 'main' || r.checkout === 'ok').map((r) => {
    const chip = r.role === 'main' ? `<span class="chip t-info">${esc(text(T, 'tasksRepoMain'))}</span>`
      : r.factory === 'installed' ? `<span class="chip t-ok">${esc(text(T, 'tasksRepoFactory'))}</span>`
        : `<span class="chip t-muted">${fill(text(T, 'tasksRepoNone'), { main })}</span>`;
    return `<div class="ln"><span class="mono">${esc(shortName(view, r.repo))}</span>${chip}</div>`;
  });
  return lines.length ? `<section class="box" id="tasks-repos"><span class="cap">${esc(text(T, 'tasksReposTitle'))}</span>${lines.join('')}</section>` : '';
}

function byRepoBoxHtml(view, T) {
  const count = new Map();
  for (const { item } of impactOrder(view)) count.set(item.repository, (count.get(item.repository) ?? 0) + 1);
  const lines = reposOf(view).filter((r) => count.has(r.repo)).map((r) => {
    const n = count.get(r.repo);
    const noFactory = r.role === 'related' && r.factory === 'not-installed';
    const label = noFactory ? fill(n === 1 ? text(T, 'tasksByRepoNoFactoryOne') : text(T, 'tasksByRepoNoFactory'), { n })
      : fill(n === 1 ? text(T, 'tasksByRepoOne') : text(T, 'tasksByRepoMany'), { n });
    return `<div class="ln"><span class="mono">${esc(shortName(view, r.repo))}</span><span class="chip t-alert">${label}</span></div>`;
  });
  return lines.length ? `<section class="box" id="tasks-repos"><span class="cap">${esc(text(T, 'tasksByRepoTitle'))}</span>${lines.join('')}</section>` : '';
}

/**
 * The whole view, as the boards draw it: the title row with both switches, the KPI strip, the banners, the inbox when something waits
 * on a person, one card per task and the loose jobs, and a right column (the machine, who works, the repositories). `live` is the
 * "Live · updated ..." text; `now` is only a clock for an answer that has no `as_of`.
 */
export function tasksViewHtml({ view, T, live = '', now } = {}) {
  const tasks = tasksOf(view);
  const loose = list(view?.loose_jobs).filter(isObject);
  const waiting = impactOrder(view).length > 0;
  const nobodyWorks = allParts(view).every((p) => p.working !== true);
  const idle = waiting && nobodyWorks;
  const body = tasks.length || loose.length
    ? `${tasks.map((t) => taskHtml(view, t, T)).join('')}${looseHtml(view, T)}` : `<p class="empty">${esc(text(T, 'tasksEmpty'))}</p>`;
  const aside = idle
    ? `${machineBoxHtml(view, T, true)}${byRepoBoxHtml(view, T)}`
    : `${machineBoxHtml(view, T, false)}${whoBoxHtml(view, T)}${reposBoxHtml(view, T)}`;
  return `${headHtml(view, T, live)}${kpiHtml(view, T)}${attentionHtml(view, T)}${inboxHtml(view, T, now)}
    <div class="tasks-layout"><div class="tasks-main">${body}<p class="tasks-note muted">${esc(text(T, 'tasksFromComputer'))} ${esc(text(T, 'tasksHow'))}</p></div>
    ${aside.trim() ? `<aside class="tasks-side">${aside}</aside>` : ''}</div>`;
}
