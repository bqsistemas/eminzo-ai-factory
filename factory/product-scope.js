// The dashboard's "Product" scope: the jobs of the open repository and of its related repositories on one board, one
// row per repository, read from /product.json (the local job index; see lib/product-view.js). Pure helpers: they run in
// the browser (imported by dashboard.js) and in Node (the tests). Every value that reaches markup is escaped.
import { laneTone, olderMergedHtml, splitMerged } from './activity.js';

export const SCOPE_KEY = 'eminzo-dashboard-scope';
const ALERT = new Set(['needs-human', 'needs-info']);
const SEPARATOR = '~'; // not part of a job id, so a foreign job id can never equal one of the open repository

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const list = (value) => (Array.isArray(value) ? value : []);
const jobsOf = (view) => list(view?.jobs).filter((j) => j && typeof j === 'object' && typeof j.id === 'string');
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

const nameOf = (view, slug) => entriesOf(view).find((e) => e.repo === slug)?.name ?? String(slug).split('/').pop();

/**
 * The product's jobs for the views that take one flat list (the pipeline select, the office, the header stats), labelled
 * with their repository. The open repository's jobs keep their id; the others get `<name>~<id>` and no issue number, so
 * ids never collide and the office shows repository and job.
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

/**
 * The board of the Product scope: a row per repository across the same lanes as the repository board.
 * `card(job, { openable, repoUrl })` renders one card.
 */
export function productBoardHtml({ view, columns, T, card, olderOpen = false, now = Date.now() }) {
  const rows = productRows(view, columns);
  const quiet = emptyLanes(rows, columns);
  return rows.map((row) => {
    const note = row.note ? `<span class="prow-note">${esc(T[row.note])}</span>` : '';
    const cols = columns.map(([key, label]) => {
      const jobs = row.lanes[key];
      const cardOf = (job) => card(job, { openable: row.openable, repoUrl: githubUrl(job.repository) });
      let body = jobs.map(cardOf).join('');
      if (key === 'merged') {
        const { recent, older } = splitMerged(jobs);
        body = recent.map(cardOf).join('') + olderMergedHtml(older, T.olderMerged.replace('{n}', older.length), olderOpen, now, T);
      }
      return `<section class="col tone-${laneTone(key)} ${ALERT.has(key) && jobs.length ? 'alert' : ''} ${quiet.has(key) ? 'quiet' : ''}" data-stage="${esc(key)}" aria-label="${esc(label)}">
        <h2><span class="dot" aria-hidden="true"></span><span class="lane-title">${esc(label)}</span><span class="count">${jobs.length}</span></h2>
        ${jobs.length ? `<div class="lane">${body}</div>` : ''}</section>`;
    }).join('');
    const hint = row.openable ? '' : ` title="${esc(T.productOpenRepo)}"`;
    return `<section class="prow" data-repo="${esc(row.entry.repo)}" data-openable="${row.openable}" aria-label="${esc(row.entry.name)}">
      <h2 class="prow-head"><span class="prow-name">${esc(row.entry.name)}</span>${note}<span class="prow-count">${row.total}</span></h2>
      <div class="prow-lanes"${hint}>${cols}</div></section>`;
  }).join('');
}
