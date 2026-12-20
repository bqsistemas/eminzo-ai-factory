// The station at the head of each lane (design A3, A3-B, A3-E): who acts in that stage and what they are doing now. A station is
// an agent (intake, spec writer, builder, the four reviewer lenses, approver), the machine (the checks slot in Gate, the factory in
// Merging) or a person (Needs info, Spec review, Awaiting merge, Needs human). Pure helpers that run in the browser and in Node;
// every value that reaches markup is escaped, and the only unescaped strings are constants of this file.
import { activeAgents, formatDuration } from './activity.js';
import { isMultiRepo, jobRepos, mergeOrder } from './job-repos.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const list = (v) => (Array.isArray(v) ? v : []);
const fill = (template, values) => String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));

/** The kinds of station by stage. `none` stages (Merged, Rejected) have no station. */
export const STATIONS = Object.freeze({
  intake: Object.freeze({ kind: 'agent', agent: 'worker' }),
  'needs-info': Object.freeze({ kind: 'person', action: 'actReply' }),
  spec: Object.freeze({ kind: 'agent', agent: 'worker' }),
  'spec-review': Object.freeze({ kind: 'person', action: 'actReviewSpec' }),
  build: Object.freeze({ kind: 'agent', agent: 'worker' }),
  gate: Object.freeze({ kind: 'machine', role: 'checks' }),
  review: Object.freeze({ kind: 'agents' }),
  approve: Object.freeze({ kind: 'agent', agent: 'approver' }),
  merging: Object.freeze({ kind: 'machine', role: 'factory' }),
  'awaiting-merge': Object.freeze({ kind: 'person', action: 'actMerge' }),
  'needs-human': Object.freeze({ kind: 'person', action: 'actDecide' }),
  merged: Object.freeze({ kind: 'none' }),
  rejected: Object.freeze({ kind: 'none' }),
});

/** The reviewer lenses, always in this order. `pill` is the colour of the lit pill, `color` the one of the avatar. */
export const LENSES = Object.freeze([
  Object.freeze({ key: 'code', agent: 'review-code', pill: 'code', color: '#3b82f6', lit: '#60a5fa', label: 'lensCode' }),
  Object.freeze({ key: 'ui', agent: 'review-ui', pill: 'ui', color: '#14b8a6', lit: '#2dd4bf', label: 'lensUi' }),
  Object.freeze({ key: 'security', agent: 'review-security', pill: 'sec', color: '#ef4444', lit: '#f87171', label: 'lensSecurity' }),
  Object.freeze({ key: 'ux', agent: 'review-ux', pill: 'ux', color: '#ec4899', lit: '#f472b6', label: 'lensUx' }),
]);

/** Avatar colour and i18n label key per agent name (the names `activeAgents` returns). */
export const AGENT_LOOK = Object.freeze({
  intake: Object.freeze({ color: '#38bdf8', label: 'roleIntake' }),
  'spec-writer': Object.freeze({ color: '#8b5cf6', label: 'roleSpec' }),
  builder: Object.freeze({ color: '#f59e0b', label: 'roleBuilder' }),
  worker: Object.freeze({ color: '#0891b2', label: 'roleWorker' }),
  approver: Object.freeze({ color: '#22c55e', label: 'roleApprover' }),
  ...Object.fromEntries(LENSES.map((l) => [l.agent, Object.freeze({ color: l.color, label: l.label, lens: l.key })])),
});
const CHECKS_COLOR = '#4ade80';

/** The identity of a card on the board: the repository too, because two repositories of a product can share a job id. */
export const jobRef = (job) => (job?.repository ? `${job.repository}:${job.id}` : String(job?.id ?? ''));
const issueOf = (job) => (Number.isInteger(job?.issue) && job.issue > 0 ? `#${job.issue}` : String(job?.id ?? ''));
const sinceOf = (job) => job?.stage_since ?? job?.updated ?? null;
const minutes = (iso, now) => {
  const t = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? '' : formatDuration(Math.max(0, now - t));
};

/** What one working agent is doing: which job, in which repository (and which of how many for a multi-repository builder). */
function workItem(job, agent, nameOf) {
  let repo = job.repository && nameOf ? nameOf(job.repository) ?? null : null;
  let index = null;
  let of = null;
  if (agent === 'worker' && job.stage === 'build' && isMultiRepo(job)) {
    const repos = jobRepos(job);
    const at = repos.findIndex((r) => r.name === (job.building?.repo ?? repos.find((r2) => !r2.merged)?.name));
    if (at >= 0) { repo = repos[at].name; index = at + 1; of = repos.length; }
  }
  return { job, ref: jobRef(job), agent, repo, index, of, since: sinceOf(job), round: job.round ?? null, max: job.max_rounds ?? 3 };
}

/** How many pull requests a job owes a person: one for a single-repository job, else the open ones the factory does not merge. */
export function prsOwed(job, autoMerge = true) {
  const order = mergeOrder(job, { autoMerge });
  return order.length ? order.filter((e) => e.state === 'open' && e.by === 'person').length : 1;
}

/**
 * The model of every station: `{ [stage]: { stage, kind, agent?, role?, color, count, working, queue, lenses?, person?, waiting, hits } }`.
 * `jobs` is what the board shows (the whole product in the Product scope); `checks` is `product.json`'s slot (`{ state, holder }`), or
 * null when it did not answer (then the jobs in Gate that have no verdict yet are what runs); `nameOf(slug)` is the repository name.
 */
export function stationsOf(jobs, { checks = null, nameOf = null, autoMerge = true } = {}) {
  const all = list(jobs).filter((j) => j && typeof j === 'object' && typeof j.stage === 'string');
  const out = {};
  for (const [stage, def] of Object.entries(STATIONS)) {
    if (def.kind === 'none') continue;
    const here = all.filter((j) => j.stage === stage);
    const model = { stage, kind: def.kind, count: here.length, working: [], queue: [], waiting: [], hits: [] };
    if (def.kind === 'agent') {
      model.agent = def.agent;
      model.color = AGENT_LOOK[def.agent].color;
      model.working = here.flatMap((j) => (activeAgents(j).includes(def.agent) ? [workItem(j, def.agent, nameOf)] : []));
      model.waiting = here.filter((j) => !activeAgents(j).includes(def.agent)).map((j) => ({ job: j, ref: jobRef(j), since: sinceOf(j), note: j.note ?? null }));
    } else if (def.kind === 'agents') {
      model.color = LENSES[0].lit;
      model.working = here.flatMap((j) => activeAgents(j).map((agent) => workItem(j, agent, nameOf)));
      model.lenses = LENSES.map((l) => ({ ...l, n: model.working.filter((w) => w.agent === l.agent).length }));
    } else if (def.kind === 'machine') {
      model.role = def.role;
      model.color = CHECKS_COLOR;
      if (def.role === 'checks') {
        const holder = checks?.state === 'busy' ? checks.holder : null;
        const pending = here.filter((j) => j.gate !== 'PASS' && j.gate !== 'FAIL' && !j.base_wait);
        const holds = (j) => (holder ? j.id === holder.job && (!j.repository || !holder.repository || j.repository === holder.repository) : false);
        const running = checks ? pending.filter(holds) : pending;
        model.working = running.map((j) => workItem(j, 'checks', nameOf));
        model.queue = checks ? pending.filter((j) => !holds(j)).map((j) => workItem(j, 'checks', nameOf)) : [];
        model.slot = { busy: checks?.state === 'busy' || (!checks && running.length > 0), known: Boolean(checks), stale: checks?.state === 'stale' };
      } else {
        model.working = here.map((j) => workItem(j, 'factory', nameOf));
      }
    } else {
      model.color = '#fb923c';
      model.waiting = here.map((j) => ({ job: j, ref: jobRef(j), since: sinceOf(j), note: j.note ?? null }));
      if (here.length) {
        const n = stage === 'awaiting-merge' ? here.reduce((sum, j) => sum + prsOwed(j, autoMerge), 0) : here.length;
        model.person = { action: def.action, n, you: n > 0 };
      }
    }
    model.hits = def.kind === 'person' || def.role === 'factory' ? here.map(jobRef) : [...new Set([...model.working, ...model.queue].map((w) => w.ref))];
    out[stage] = model;
  }
  return out;
}

/** The distinct names a station lists on its second line: repositories, else the issue numbers. */
function whereOf(model) {
  const items = model.person || model.kind === 'person' ? model.waiting.map((w) => ({ job: w.job })) : model.working;
  const repos = [...new Set(items.map((w) => w.repo).filter(Boolean))];
  if (repos.length) return repos;
  return [...new Set(items.map((w) => issueOf(w.job)))];
}
const joinMore = (names, show = 2) => (names.length > show ? `${names.slice(0, show).join(' · ')} +${names.length - show}` : names.join(' · '));

/** The role name of a station ("Builder", "Checks", ...), from i18n. */
export function stationRole(model, T) {
  if (model.kind === 'agent') return T[AGENT_LOOK[model.agent].label];
  if (model.kind === 'agents') return T.roleReviewers;
  if (model.kind === 'machine') return model.role === 'checks' ? T.roleChecks : T.roleFactory;
  return T.stYourTurn;
}

/** The person's action ("mergear 2 PR") for a person station that has cards. */
export function personAction(model, T) {
  if (!model.person) return '';
  const key = model.person.action === 'actMerge' ? (model.person.n === 1 ? 'actMergeOne' : 'actMerge') : model.person.action;
  return fill(T[key], { n: model.person.n });
}

/** The two lines of a station, as plain text: `{ one, n, two }` (`n` is the ×N or the state next to the role). */
export function stationLines(model, T) {
  const role = stationRole(model, T);
  const working = model.working.length;
  if (model.kind === 'person') {
    if (!model.person) return { one: role, n: '', two: T.stFree };
    const one = model.person.you ? `${T.stYourTurn} · ${personAction(model, T)}` : T.stWaitingFactory;
    return { one, n: '', two: joinMore(whereOf(model)) };
  }
  if (model.kind === 'machine' && model.role === 'checks') {
    const queued = model.queue.length ? fill(T.stQueued, { n: model.queue.length }) : '';
    const first = model.working[0];
    if (first) {
      const at = [issueOf(first.job), first.repo, minutes(first.since, Date.now())].filter(Boolean).join(' · ');
      return { one: role, n: T.stRunning, two: queued ? `${first.repo ?? issueOf(first.job)} · ${queued}` : at };
    }
    return { one: role, n: '', two: queued || T.stFree };
  }
  if (model.kind === 'agents') {
    const lit = model.lenses.filter((l) => l.n > 0).length;
    return { one: role, n: '', two: working ? `${fill(T.stWorking, { n: working })} · ${joinMore(whereOf(model))}` : T.stFree, lit };
  }
  if (!working) return { one: role, n: '', two: T.stFree };
  const single = working === 1 ? model.working[0] : null;
  if (single?.index) return { one: role, n: `×1`, two: `${issueOf(single.job)} · ${single.repo} (${fill(T.stOfRepos, { i: single.index, n: single.of })})` };
  return { one: role, n: `×${working}`, two: joinMore(whereOf(model)) };
}

const ICON_CHECK = '<svg class="sic big" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M9 12l2 2 4-4"/></svg>';
const ICON_PERSON = '<svg class="sic who" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c1-4 4-6 7-6s6 2 7 6"/></svg>';
const ICON_FACTORY = '<svg class="sic who" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="12" r="2"/><path d="M6 8v8M8 6c6 0 8 2 8 4"/></svg>';

// `data-agent` names the agent, so a page that skins the dashboard can draw that agent's own look (the desktop app draws its crew).
const agentAttr = (agent) => (agent ? ` data-agent="${esc(agent)}"` : '');
const avatar = (color, on, agent = null) => `<span class="av${on ? ' on' : ''}" style="--c: ${color}"${agentAttr(agent)}></span>`;

/** The stacked avatars (at most 3, then +N) of a station with N agents. */
function stackHtml(model) {
  if (model.kind === 'machine' && model.role === 'checks') return `<span class="stack" style="color: ${CHECKS_COLOR}">${ICON_CHECK}</span>`;
  if (model.kind === 'machine') return `<span class="stack who">${ICON_FACTORY}</span>`;
  if (model.kind === 'person') return `<span class="stack who">${ICON_PERSON}</span>`;
  const n = model.working.length;
  const shown = Math.max(1, Math.min(n, 3));
  const avs = Array.from({ length: shown }, () => avatar(model.color, n > 0, model.agent)).join('');
  return `<span class="stack">${avs}${n > 3 ? `<span class="more">+${n - 3}</span>` : ''}</span>`;
}

/** The full text of a station, for its tooltip. */
export function stationTitle(model, T) {
  const { one, n, two } = stationLines(model, T);
  return [one, n, two].filter(Boolean).join(' · ');
}

/**
 * The station button at the head of a lane: a fixed height of two lines (role and ×N, then repositories or the state, cut with an
 * ellipsis; the full text is the tooltip) and up to 3 stacked avatars. `open` is the stage whose list is open.
 */
export function stationHtml(model, T, { open = null } = {}) {
  const expanded = open === model.stage;
  const lit = model.working.length > 0 || (model.kind === 'person' && Boolean(model.person?.you));
  const cls = ['st', model.kind === 'person' && model.person?.you ? 'you' : lit ? 'on' : '', model.kind === 'agents' ? 'solo' : ''].filter(Boolean).join(' ');
  const attrs = `type="button" class="${cls}" style="--c: ${model.kind === 'person' ? '#fb923c' : model.color}" data-station="${esc(model.stage)}" data-hits="${esc(model.hits.join(' '))}" aria-haspopup="dialog" aria-expanded="${expanded}" title="${esc(stationTitle(model, T))}"`;
  const lines = stationLines(model, T);
  const chev = `<span class="chev" aria-hidden="true">${expanded ? '⌃' : '⌄'}</span>`;
  if (model.kind === 'agents') {
    const pills = model.lenses.map((l) => `<span${l.n ? ` class="on" style="--c: ${l.lit}"` : ''} title="${esc(`${T[l.label]}: ${l.n ? T.stLensWorking : T.stLensFree}`)}">${l.pill}${l.n > 1 ? ` ${l.n}` : ''}</span>`).join('');
    return `<button ${attrs}><span class="tx"><span class="lens">${pills}</span><span class="l2">${esc(lines.two)}</span></span>${chev}</button>`;
  }
  return `<button ${attrs}>${stackHtml(model)}<span class="tx"><span class="l1"><b>${esc(lines.one)}</b>${lines.n ? `<span class="n">${esc(lines.n)}</span>` : ''}</span><span class="l2">${esc(lines.two)}</span></span>${chev}</button>`;
}

/** The station of a thin lane: only its avatar or icon. An agent or the checks open the list; a person or the factory only say who acts. */
export function stationMiniHtml(model, T, { open = null } = {}) {
  if (!model) return '';
  const text = stationTitle(model, T);
  if (model.kind === 'person') return `<span class="mini" role="img" aria-label="${esc(T.stPerson)}" title="${esc(T.stPerson)}">${ICON_PERSON}</span>`;
  if (model.kind === 'machine' && model.role === 'factory') return `<span class="mini" role="img" aria-label="${esc(T.stFactory)}" title="${esc(T.stFactory)}">${ICON_FACTORY}</span>`;
  // Review shows the lens that works (the first one, in lens order), else the code lens.
  const lens = model.kind === 'agents' ? (model.lenses?.find((l) => l.n > 0) ?? LENSES[0]) : null;
  const glyph = model.kind === 'machine' ? `<span style="color: ${CHECKS_COLOR}">${ICON_CHECK}</span>`
    : avatar(lens ? lens.color : model.color, model.working.length > 0, lens ? lens.agent : model.agent);
  return `<button type="button" class="mini" data-station="${esc(model.stage)}" data-hits="${esc(model.hits.join(' '))}" aria-haspopup="dialog" aria-expanded="${open === model.stage}" aria-label="${esc(text)}" title="${esc(text)}">${glyph}</button>`;
}

function rowHtml(item, T, now, { color, agent = null, openable, readOnly }) {
  const job = item.job;
  const where = item.repo ?? '';
  const sub = [where, job.id].filter(Boolean).join(' · ');
  const rest = item.index ? `${issueOf(job)} · ${fill(T.stNowAt, { repo: item.repo })} · ${fill(T.stOfReposLong, { i: item.index, n: item.of })}` : sub;
  const round = item.round ? `<small>${esc(fill(T.stRound, { r: item.round, m: item.max }))}</small>` : '';
  const since = minutes(item.since, now);
  const title = job.title || job.id;
  return `<button type="button" class="srow" data-id="${esc(job.id)}" data-ref="${esc(item.ref)}" data-openable="${openable(job)}"${readOnly(job) ? ' data-ro="true"' : ''}><span class="av s on" style="--c: ${color}"${agentAttr(agent)}></span>`
    + `<span class="t"><b title="${esc(title)}">${esc(item.lens ? `${item.lens} · ${title}` : title)}</b><small title="${esc(rest)}">${esc(rest)}</small></span><span class="tm">${esc(since)}${round}</span></button>`;
}

function waitingRowHtml(item, T, now, openable, readOnly) {
  const job = item.job;
  const sub = [issueOf(job), item.note].filter(Boolean).join(' · ');
  const since = item.since ? esc(T.stSince.replace('{ago}', minutes(item.since, now))) : '';
  return `<button type="button" class="srow" data-id="${esc(job.id)}" data-ref="${esc(item.ref)}" data-openable="${openable(job)}"${readOnly(job) ? ' data-ro="true"' : ''}><span class="av s" style="--c: #fb923c"></span>`
    + `<span class="t"><b title="${esc(job.title || job.id)}">${esc(job.title || job.id)}</b><small title="${esc(sub)}">${esc(sub)}</small></span><span class="tm">${since}</span></button>`;
}

/**
 * The list a station opens (A3-E): one row per working agent or job (title, repository, id, minutes, round), for the checks what runs
 * and the queue of the slot, for Review one row per lens (a lens that is free is dim), for a person the cards that wait for them.
 * Every row is a button that opens the job (`data-id`); `flip` opens the list towards the left (the lanes at the right edge).
 * `openable(job)` says whether the job has a drawer here; `readOnly(job)` whether that drawer is the read-only one of another factory's job.
 */
export function stationListHtml(model, T, { now = Date.now(), flip = false, openable = () => true, readOnly = () => false } = {}) {
  const role = stationRole(model, T);
  const working = model.working.length;
  const head = model.kind === 'machine' && model.role === 'checks'
    ? fill(T.stChecksHead, { busy: model.slot?.busy ? 1 : 0 })
    : model.kind === 'person' ? (model.person ? `${T.stYourTurn} · ${personAction(model, T)}` : role)
      : model.kind === 'agents' ? fill(T.stReviewersHead, { n: working })
        : working ? fill(T.stHead, { role, n: working }) : fill(T.stHeadFree, { role });
  const look = (w) => (w.agent === 'checks' || w.agent === 'factory' ? { color: model.color } : { color: AGENT_LOOK[w.agent].color, agent: w.agent });
  const rows = (items) => items.map((w) => rowHtml({ ...w, lens: model.kind === 'agents' ? T[AGENT_LOOK[w.agent].label] : null }, T, now, { ...look(w), openable, readOnly })).join('');
  let body = '';
  let foot = '';
  if (model.kind === 'machine' && model.role === 'checks') {
    body = `<div class="sec">${esc(T.spopRunning)}</div>${working ? rows(model.working) : `<p class="empty">${esc(T.spopNothingRunning)}</p>`}`
      + `<div class="sec">${esc(T.spopQueue)}</div>${model.queue.length ? rows(model.queue) : `<p class="empty">${esc(T.spopQueueEmpty)}</p>`}`;
    foot = T.spopSlotNote;
  } else if (model.kind === 'agents') {
    body = model.lenses.map((l) => {
      const mine = model.working.filter((w) => w.agent === l.agent);
      return mine.length ? rows(mine) : `<div class="idle"><span class="av s" style="--c: ${l.color}"${agentAttr(l.agent)}></span><span class="t"><b>${esc(fill(T.stLensFreeRow, { lens: T[l.label] }))}</b></span><span></span></div>`;
    }).join('');
    foot = T.spopReviewNote;
  } else if (model.kind === 'person') {
    body = model.waiting.length ? model.waiting.map((w) => waitingRowHtml(w, T, now, openable, readOnly)).join('') : `<p class="empty">${esc(T.spopNothing)}</p>`;
  } else {
    body = working ? rows(model.working) : `<p class="empty">${esc(T.spopNothing)}</p>`;
    if (model.waiting.length) body += model.waiting.map((w) => waitingRowHtml(w, T, now, openable, readOnly)).join('');
    if (working) foot = fill(new Set(model.hits).size === 1 ? T.spopFocusNoteOne : T.spopFocusNote, { n: new Set(model.hits).size });
  }
  const title = esc(head);
  return `<section class="spop${flip ? ' flip' : ''}" role="dialog" aria-label="${title}" data-for="${esc(model.stage)}">`
    + `<div class="spop-h"><b>${title}</b><span class="muted">${esc(T.spopHint)}</span></div>${body}${foot ? `<p class="spop-f">${esc(foot)}</p>` : ''}</section>`;
}

/**
 * Keeps the open list inside the board's visible box. The lane index picks a side (`flip`), but the lane's place on screen decides: with
 * thin lanes a later lane sits near the left edge, where a list that opens left is cut. When the list overflows, it takes the other side
 * if that overflows less; what still overflows (a narrow window) is shifted back inside. Plain DOM calls, so a stub can drive it in tests.
 */
export function placeStationList(board, { margin = 8 } = {}) {
  const pop = board?.querySelector?.('.spop');
  if (!pop) return;
  pop.style.translate = '';
  const area = board.getBoundingClientRect();
  const lo = area.left + margin;
  const hi = area.right - margin;
  const over = (r) => Math.max(0, lo - r.left) + Math.max(0, r.right - hi);
  const first = over(pop.getBoundingClientRect());
  if (first > 0) {
    pop.classList.toggle('flip');
    if (over(pop.getBoundingClientRect()) >= first) pop.classList.toggle('flip');
  }
  const r = pop.getBoundingClientRect();
  const shift = r.left < lo ? lo - r.left : r.right > hi ? hi - r.right : 0;
  if (shift) pop.style.translate = `${Math.round(shift)}px 0`;
}

/**
 * The behaviour of the lists, over delegated listeners on the board: a click on a station (or on the avatar of a thin lane) opens or
 * closes its list; a click on a row opens the job; Escape or a click outside closes it. The page owns the open stage (`get`/`set`,
 * `set` re-renders) and the focus (`focus(stage)` after a re-render, so the keyboard stays on the station). A hover or a keyboard
 * focus on a station dims the other cards while no list is open. Plain DOM calls only, so a stub element can drive it in tests.
 */
export function bindStationLists({ board, doc, get, set, openJob, focus }) {
  const stationOf = (target) => target?.closest?.('[data-station]') ?? null;
  const inList = (target) => Boolean(target?.closest?.('.spop'));
  const lit = (button) => {
    const refs = new Set(String(button?.dataset?.hits ?? '').split(' ').filter(Boolean));
    board.classList.toggle('focus', Boolean(button));
    for (const card of board.querySelectorAll?.('.card[data-ref]') ?? []) card.classList.toggle('hit', Boolean(button) && refs.has(card.dataset.ref));
  };

  board.addEventListener('click', (e) => {
    const row = e.target?.closest?.('.srow');
    if (row) {
      const id = row.dataset.id;
      const openable = row.dataset.openable !== 'false';
      const stage = get();
      set(null); // the list is drawn again, and the row the focus was on goes with it
      if (stage) focus?.(stage); // the station is where the drawer returns the focus on close
      if (openable && id) openJob(id, row.dataset.ref, row.dataset.ro === 'true');
      return;
    }
    const station = stationOf(e.target);
    if (!station) return;
    const stage = station.dataset.station;
    const next = get() === stage ? null : stage;
    set(next);
    focus?.(stage);
  });
  doc.addEventListener('click', (e) => {
    if (get() === null || stationOf(e.target) || inList(e.target)) return;
    set(null); // the click already moved the focus where the person pointed
  });
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || get() === null) return;
    const stage = get();
    e.preventDefault(); // handled here: the drawer or the guide behind it stays as it is
    set(null);
    focus?.(stage);
  });
  const hover = (e) => { if (get() === null) lit(stationOf(e.target)); };
  board.addEventListener('mouseover', hover);
  board.addEventListener('focusin', hover);
  board.addEventListener('mouseout', (e) => { if (get() === null && stationOf(e.target)) lit(null); });
  board.addEventListener('focusout', (e) => { if (get() === null && stationOf(e.target)) lit(null); });
  return { lit };
}
