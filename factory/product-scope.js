// The board of the dashboard, one grid for both scopes (design A3): every lane is a column that spans all the rows, with the station of
// its stage at the head and a cell per row. "This repo" has one row and no row heads; "Product" has one row per repository of
// /product.json (the local job index; see lib/product-view.js). Pure helpers: they run in the browser (imported by dashboard.js) and in
// Node (the tests). Every value that reaches markup is escaped.
import { laneTone, olderMergedHtml, splitMerged } from './activity.js';
import { isMultiRepo, jobRepos, repoStatus } from './job-repos.js';
import { DOT, repoWord } from './job-card.js';
import { jobRef, stationHtml, stationListHtml, stationMiniHtml } from './stations.js';

export const SCOPE_KEY = 'eminzo-dashboard-scope';
const ALERT = new Set(['needs-human', 'needs-info']);
const SEPARATOR = '~'; // not part of a job id, so a foreign job id can never equal one of the open repository

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const list = (value) => (Array.isArray(value) ? value : []);
export const jobsOf = (view) => list(view?.jobs).filter((j) => j && typeof j === 'object' && typeof j.id === 'string');
const entriesOf = (view) => list(view?.product?.repositories).filter((e) => e && typeof e.repo === 'string');

/** True when the product has more than one repository (otherwise there is nothing to switch to). */
export const hasProduct = (view) => entriesOf(view).length > 1;

/** The scope to show: "product" only when it was asked for and the product has several repositories. */
export const effectiveScope = (stored, view) => (stored === 'product' && hasProduct(view) ? 'product' : 'repo');

/** Only jobs of the open (main) repository have a drawer: their files are in this repository's factory folder. */
export const canOpenJob = (job, view) => Boolean(job) && typeof job.repository === 'string' && job.repository === view?.product?.main;

/** The i18n key of what to say next to a repository's name, or null. */
export function repoNote(entry) {
  if (entry?.checkout && entry.checkout !== 'ok') return 'productNotOnComputer';
  return entry?.factory === 'not-installed' ? 'productNoFactory' : null;
}

/** The GitHub address of a repository slug (owner/name). */
export const githubUrl = (slug) => `https://github.com/${slug}`;

export const nameOf = (view, slug) => entriesOf(view).find((e) => e.repo === slug)?.name ?? String(slug).split('/').pop();

/**
 * The product's jobs for the views that take one flat list (the header stats), labelled
 * with their repository. The open repository's jobs keep their id; the others get `<name>~<id>` and no issue number, so
 * ids never collide and a card shows repository and job.
 */
export function scopedJobs(view) {
  const main = view?.product?.main;
  return jobsOf(view).map((job) => {
    const name = nameOf(view, job.repository);
    const label = `${name} · ${job.title || job.id}`;
    return job.repository === main ? { ...job, title: label } : { ...job, id: `${name}${SEPARATOR}${job.id}`, title: label, issue: null };
  });
}

/** One row per repository of the product, in order: `{ entry, note, openable, lanes: { [stage]: job[] }, total }`. */
export function productRows(view, columns) {
  const known = new Set(columns.map(([key]) => key));
  return entriesOf(view).map((entry) => {
    const lanes = Object.fromEntries(columns.map(([key]) => [key, []]));
    const own = jobsOf(view).filter((j) => j.repository === entry.repo);
    for (const job of own) lanes[known.has(job.stage) ? job.stage : columns[0][0]].push(job);
    return { entry, note: repoNote(entry), openable: entry.repo === view?.product?.main, lanes, total: own.length };
  });
}

/** The stages no row has a job in: their lane stays narrow. */
export const emptyLanes = (rows, columns) => new Set(columns.map(([key]) => key).filter((key) => rows.every((r) => r.lanes[key].length === 0)));

export const unavailableText = (T) => T.productNeedsIndex;


const fill = (template, values) => String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));
/** The lanes of history: thin, with their count, until a person opens them. */
export const COLLAPSIBLE = new Set(['merged', 'rejected']);
/** From this lane on, a thin lane opens its list towards the left (there is no room at its right). */
const FLIP_FROM = 6;

/** One row for "This repo": every job of the board, no entry and no head. */
export function repoRows(jobs, columns) {
  const known = new Set(columns.map(([key]) => key));
  const lanes = Object.fromEntries(columns.map(([key]) => [key, []]));
  const own = list(jobs).filter((j) => j && typeof j === 'object' && typeof j.id === 'string');
  for (const job of own) lanes[known.has(job.stage) ? job.stage : columns[0][0]].push(job);
  return [{ entry: null, note: null, openable: true, lanes, total: own.length }];
}

/** The pull requests a row's repository is part of: the multi-repository jobs of other rows that list it. */
function partOf(entry, jobs) {
  return jobs.filter((j) => j.repository !== entry.repo && (list(j.repos).some((r) => r?.slug === entry.repo || r?.name === entry.name) || list(j.plan_repos).includes(entry.name)));
}

/** The head of a row of the Product scope: the name (two lines, tooltip), its role chip, "not on this computer" and a short line. */
export function rowHeadHtml(row, jobs, T) {
  const entry = row.entry;
  const chip = entry.role === 'main' ? ['info', T.rowMain] : entry.factory === 'installed' ? ['ok', T.rowFactory] : entry.factory === 'not-installed' ? ['warn', T.productNoFactory] : null;
  const note = row.note && row.note !== 'productNoFactory' ? `<span class="prow-note">${esc(T[row.note])}</span>` : '';
  const ids = partOf(entry, jobs).map((j) => (Number.isInteger(j.issue) && j.issue > 0 ? `#${j.issue}` : j.id));
  const own = row.total ? fill(row.total === 1 ? T.rowJobsOne : T.rowJobs, { n: row.total }) : '';
  const line = [own, ids.length ? fill(T.rowIn, { ids: ids.join(', ') }) : ''].filter(Boolean).join(' · ');
  const hint = row.openable ? '' : ` title="${esc(T.productOpenRepo)}"`;
  return `<div class="prow-head" data-repo="${esc(entry.repo)}" data-openable="${row.openable}"${hint}><b class="prow-name" title="${esc(entry.name)}">${esc(entry.name)}</b>`
    + `${chip ? `<span class="chip t-${chip[0]}">${esc(chip[1])}</span>` : ''}${note}${line ? `<span class="prow-note">${esc(line)}</span>` : ''}</div>`;
}

const sameSlug = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const issueText = (job) => (Number.isInteger(job.issue) && job.issue > 0 ? `#${job.issue}` : String(job.id));

/** What a ghost says about the repository of its row, "phrased for here" (the card says it in the list of the job). */
function ghostWord(job, repo, status, T) {
  const withPr = (word) => (status.pr ? fill(T.rrWithPr, { word, n: status.pr }) : word);
  if (status.tone === 'done' && (repo.merged || job.stage === 'merged')) return T.rrMerged;
  switch (job.stage) {
    case 'build': return status.tone === 'run' ? T.ghBuilding : status.tone === 'done' ? T.ghReady : T.ghLater;
    case 'review': return withPr(T.ghReview);
    case 'approve': return withPr(T.ghApprove);
    case 'merging': return withPr(T.ghMerging);
    default: return repoWord(job, status, T) || T.ghPart;
  }
}

/**
 * The ghost markers a job leaves in a row (design A3, n8): for each repository of `job` that is the repository of `row` and not the job's
 * own, one `{ ref, id, tone, text, title }`; the cell is the one of the lane of the job's stage. A job that spans several repositories
 * (`repos`) says what happens to each; one still at spec review (`plan_repos`) says the repository is in the plan. Nothing for a row
 * without a repository ("This repo") or a job that does not touch it.
 * `ctx`: `T` (dictionary), `view` (the product, for the name of the job's repository), `autoMerge`.
 */
export function ghostsFor(job, row, { T, view = null, autoMerge = true } = {}) {
  const entry = row?.entry;
  if (!entry || !job || sameSlug(job.repository, entry.repo)) return [];
  const make = (tone, text) => ({
    ref: jobRef(job), id: job.id, issue: issueText(job), tone, text,
    title: fill(T.ghTitle, { id: issueText(job), repo: view ? nameOf(view, job.repository) : String(job.repository ?? '').split('/').pop() }),
  });
  if (isMultiRepo(job)) {
    const repo = jobRepos(job).find((r) => (r.slug ? sameSlug(r.slug, entry.repo) : r.name === entry.name));
    if (!repo || repo.main) return [];
    const status = repoStatus(job, repo, { autoMerge });
    return [make(status.tone, ghostWord(job, repo, status, T))];
  }
  return list(job.plan_repos).includes(entry.name) ? [make('idle', T.ghPlanned)] : [];
}

/** One ghost as markup: a dashed button with the dot of its tone, the job number and the word. `data-ghost` names the job it points at. */
export function ghostHtml(ghost) {
  return `<button type="button" class="ghost" data-ghost="${esc(ghost.ref)}" title="${esc(ghost.title)}"><span class="${`rd ${DOT[ghost.tone] ?? ''}`.trim()}" aria-hidden="true"></span>`
    + `<span><b>${esc(ghost.issue)}</b> · ${esc(ghost.text)}</span></button>`;
}

/** A click on a ghost: scroll to the card of its job and flash it for a moment. Returns the card, or null when the job is not on the board. */
export function revealGhost(board, ghost, { later = (fn, ms) => setTimeout(fn, ms), ms = 1600 } = {}) {
  const card = [...board.querySelectorAll('.card[data-ref]')].find((c) => c.dataset.ref === ghost.dataset.ghost);
  if (!card) return null;
  card.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'smooth' });
  card.classList.add('flash');
  later(() => card.classList.remove('flash'), ms);
  return card;
}

/**
 * The board of both scopes, as design A3 draws it: ONE grid whose columns are the lanes (each spans every row, thin when no row has a
 * job in it) and whose rows are the repositories of the product (one row and no head column for "This repo"). A lane has its station at
 * the head (`stations`, from `stationsOf`) and a cell per row. `rows` come from `repoRows` or `productRows`.
 * `card(job, { openable, repoUrl, roTag, hit, checking })` renders one card. `open` is the stage whose station list is open: its cards
 * are lit and the others dim. `expanded` holds the history lanes the person opened.
 */
export function boardHtml({ rows, columns, T, card, view = null, stations = {}, open = null, expanded = new Set(), olderOpen = false, autoMerge = true, now = Date.now() }) {
  const product = rows.some((r) => r.entry);
  const quiet = emptyLanes(rows, columns);
  const all = rows.flatMap((r) => columns.flatMap(([key]) => r.lanes[key]));
  const totalOf = (key) => rows.reduce((n, r) => n + r.lanes[key].length, 0);
  const shut = (key) => quiet.has(key) || (COLLAPSIBLE.has(key) && !expanded.has(key) && totalOf(key) > 0);
  const known = new Set(columns.map(([key]) => key));
  const laneOf = (job) => (known.has(job.stage) ? job.stage : columns[0][0]);
  const hits = new Set(open && stations[open] ? stations[open].hits : []);
  const checking = new Set((stations.gate?.working ?? []).map((w) => w.ref));
  // A job of another factory opens read only when its checkout is here and its factory installed (the route serves nothing else).
  const readableOf = (job) => {
    if (!product || canOpenJob(job, view)) return false;
    const entry = entriesOf(view).find((e) => e.repo === job.repository);
    return Boolean(entry) && entry.factory === 'installed' && (entry.checkout ?? 'ok') === 'ok';
  };
  const openableOf = (job) => !product || canOpenJob(job, view) || readableOf(job);
  const cardOf = (job) => {
    const mine = !product || canOpenJob(job, view);
    const name = product ? nameOf(view, job.repository) : null;
    return card(job, { openable: openableOf(job), repoUrl: product ? githubUrl(job.repository) : undefined, roTag: mine ? null : fill(T.roTag, { name }), hit: hits.has(jobRef(job)), checking: checking.has(jobRef(job)) });
  };
  const lanes = columns.map(([key, label], index) => {
    const total = totalOf(key);
    const thin = shut(key);
    const toggle = COLLAPSIBLE.has(key) && total > 0 ? ` data-expand="${esc(key)}" aria-expanded="${!thin}"` : '';
    const station = stations[key];
    const isOpen = open === key && Boolean(station);
    const flip = index >= FLIP_FROM;
    const list = isOpen ? stationListHtml(station, T, { now, flip, openable: openableOf, readOnly: readableOf }) : '';
    const cells = thin ? '' : rows.map((row) => {
      const jobs = row.lanes[key];
      let body = jobs.map(cardOf).join('');
      if (key === 'merged') {
        const { recent, older } = splitMerged(jobs);
        body = recent.map(cardOf).join('') + olderMergedHtml(older, T.olderMerged.replace('{n}', older.length), olderOpen, now, T);
      }
      const ghosts = row.entry ? all.filter((j) => laneOf(j) === key).flatMap((j) => ghostsFor(j, row, { T, view, autoMerge })).map(ghostHtml).join('') : '';
      return `<div class="cell"${row.entry ? ` data-repo="${esc(row.entry.repo)}"` : ''}>${body}${ghosts}</div>`;
    }).join('');
    const head = `<span class="dot" aria-hidden="true"></span><span class="lane-title">${esc(label)}</span><span class="count">${total}</span>`;
    const cls = `col tone-${laneTone(key)} ${ALERT.has(key) && total ? 'alert' : ''} ${thin ? 'quiet' : ''}${thin && toggle ? ' collapsed' : ''}${isOpen ? ' raise' : ''}`;
    const attrs = `class="${cls.replace(/\s+/g, ' ').trim()}" id="col-${esc(key)}" data-stage="${esc(key)}"${toggle} aria-label="${esc(label)}"`;
    if (thin) {
      const mini = stationMiniHtml(station, T, { open });
      return `<section ${attrs}><h2${toggle ? ' role="button" tabindex="0"' : ''}><span class="dot" aria-hidden="true"></span>${mini}<span class="lane-title">${esc(label)}</span><span class="count">${total}</span></h2>${list}</section>`;
    }
    return `<section ${attrs}><div class="hd"><h2${toggle ? ' role="button" tabindex="0"' : ''}>${head}</h2>${station ? stationHtml(station, T, { open }) : ''}${list}</div>${cells}</section>`;
  }).join('');
  const template = columns.map(([key]) => (shut(key) ? '30px' : 'minmax(180px, 1fr)')).join(' ');
  const heads = product ? `<div class="prows"><div></div>${rows.map((r) => rowHeadHtml(r, all, T)).join('')}</div>` : '';
  const style = product
    ? `grid-template-columns: 132px ${template}; grid-template-rows: auto repeat(${rows.length}, minmax(140px, auto))`
    : `grid-template-columns: ${template}; grid-template-rows: auto minmax(120px, 1fr)`;
  return `<div class="pgrid${product ? ' product' : ''}" style="${style}">${heads}${lanes}</div>`;
}
