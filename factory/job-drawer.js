// The drawer of a job (design A3-J). A job that spans several repositories has a Resumen tab (stage, merge order, agents, cost and a
// table with the state of each repository) and one tab per repository (what it changes, its checks, its pull request and its diff on
// GitHub). A job of another factory opens read only, from that checkout, under a strip that says so. Pure helpers: they run in the
// browser (imported by dashboard.js) and in Node (the tests). Texts come from the dictionary `T`; every value that reaches markup is escaped.
import { AGENTS, STAGE_COLUMNS, activeAgents, costLabel, formatDuration, linksHtml } from './activity.js';
import { DOT } from './job-card.js';
import { isMultiRepo, jobRepos, mergeOrder, repoStatus } from './job-repos.js';
import { artifactFiles } from './job-files.js';
import { prsOwed } from './stations.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const SLUG = /^[\w.-]{1,100}\/[\w.-]{1,100}$/;
const GITHUB = 'https://github.com/';
const text = (T, key) => (isObject(T) && typeof T[key] === 'string' ? T[key] : key);
/** A dictionary sentence with its `{name}` slots filled with plain text (escape the result). */
const sentence = (template, values) => String(template ?? '').replace(/\{(\w+)\}/g, (m, k) => (Object.hasOwn(values, k) ? String(values[k]) : m));
const slugOf = (repo) => (typeof repo?.slug === 'string' && SLUG.test(repo.slug) ? repo.slug : null);
const prUrl = (repo) => (slugOf(repo) && Number.isInteger(repo.pr) && repo.pr > 0 ? `${GITHUB}${slugOf(repo)}/pull/${repo.pr}` : null);
const stageLabel = (stage) => STAGE_COLUMNS.find(([key]) => key === stage)?.[1] ?? String(stage ?? '');
const minutesOf = (job, now) => {
  const start = Date.parse(job?.started);
  const end = job?.finished ? Date.parse(job.finished) : Date.parse(job?.updated);
  const ms = (Number.isFinite(end) ? end : now) - start;
  return Number.isFinite(ms) && ms >= 0 ? Math.floor(ms / 60000) : null;
};

// ---- the summary toggle -----------------------------------------------------------------------------------------------------

/** Where the board remembers, per browser, whether the drawer's summary is folded away. */
export const SUMMARY_KEY = 'eminzo-dashboard-drawer-summary';
/** Pure: whether a stored value folds the summary away. Anything else (a missing value included) keeps it open. */
export const summaryCollapsed = (stored) => stored === 'collapsed';
/** Pure: the label of the summary toggle, which says what a click does. */
export const summaryToggleLabel = (collapsed, T) => text(T, collapsed ? 'summaryShow' : 'summaryHide');

// ---- a job with several repositories ---------------------------------------------------------------------------------------

/** The tabs of a job with several repositories: Resumen, then one per repository with the dot of its state. `''` for any other job. */
export function repoTabsHtml(job, T, { active = 'summary', autoMerge = true } = {}) {
  if (!isMultiRepo(job)) return '';
  const repos = jobRepos(job);
  const current = repos.some((r) => r.name === active) ? active : 'summary';
  const tab = (key, label, dot = '') => `<button type="button" class="repo-tab" role="tab" data-tab="${esc(key)}" aria-selected="${key === current}" tabindex="${key === current ? 0 : -1}">${dot}${esc(label)}</button>`;
  const tabs = repos.map((r) => tab(r.name, r.name, `<span class="${`rd ${DOT[repoStatus(job, r, { autoMerge }).tone] ?? ''}`.trim()}" aria-hidden="true"></span>`));
  return `<div class="repo-tabs" id="repo-tabs" role="tablist" aria-label="${esc(text(T, 'tabsAria'))}">${[tab('summary', text(T, 'tabSummary')), ...tabs].join('')}</div>`;
}

/** The mono line over the title. */
export function drawerIdLine(job, T) {
  if (isMultiRepo(job)) return sentence(text(T, 'drawerIdRepos'), { id: job.id, n: job.repos.length, round: job.round ?? 1, max: Number.isInteger(job.max_rounds) ? job.max_rounds : 3 });
  return `${job.id} · ${job.branch || ''} · ${job.stage}`;
}

/** The links under the title: the issue, and the pull request (one per repository for a job with several; the repository of each says where). */
export function drawerLinksHtml(job, repoUrl, T) {
  if (!isMultiRepo(job)) return linksHtml(job, repoUrl);
  const links = [];
  if (Number.isInteger(job.issue) && job.issue > 0 && typeof repoUrl === 'string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(repoUrl)) {
    links.push(`<a class="link" href="${esc(`${repoUrl}/issues/${job.issue}`)}" target="_blank" rel="noopener">Issue #${job.issue}</a>`);
  }
  for (const r of jobRepos(job)) {
    const url = prUrl(r);
    if (url) links.push(`<a class="link" href="${esc(url)}" target="_blank" rel="noopener">${esc(sentence(text(T, 'prIn'), { n: r.pr, repo: r.name }))}</a>`);
  }
  return links.length ? `<span class="links">${links.join('')}</span>` : '';
}

/** The checks of a repository as a pill: `[tone, text]`. */
function checksPill(repo, T) {
  if (repo.gate === 'PASS') return repo.checks === 'none' ? ['p-mute', text(T, 'ckNone')] : repo.checks === 'generated' ? ['p-ok', text(T, 'ckGenerated')] : ['p-ok', text(T, 'ckOwn')];
  if (repo.gate === 'FAIL') return ['p-bad', text(T, 'ckFail')];
  return ['p-run', text(T, 'ckPending')];
}

/** The pull request of a repository as a pill: `[tone, text]`, or null without one. The word says who merges it. */
function prPill(job, repo, T, ctx) {
  if (!Number.isInteger(repo.pr) || repo.pr < 1) return null;
  const status = repoStatus(job, repo, ctx);
  if (status.word === 'merged') return ['p-ok', sentence(text(T, 'prMerged'), { n: repo.pr })];
  if (job.stage === 'awaiting-merge') {
    return status.word === 'the factory, last' ? ['p-mute', sentence(text(T, 'prFactory'), { n: repo.pr })] : ['p-you', sentence(text(T, 'prYours'), { n: repo.pr })];
  }
  return ['p-mute', sentence(text(T, 'prPlain'), { n: repo.pr })];
}

const pillHtml = ([tone, label], href = null) => (href
  ? `<span class="pill ${tone}"><a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}</a></span>`
  : `<span class="pill ${tone}">${esc(label)}</span>`);

function agentsText(job, T) {
  const worker = job.models?.worker;
  const builder = job.models?.builder ?? (typeof job.agents?.builder === 'string' ? job.agents.builder : null);
  const lenses = Object.keys(isObject(job.agents?.reviewers) ? job.agents.reviewers : isObject(job.reviews) ? job.reviews : {});
  const parts = [worker ? `${text(T, 'drawerWorker')} ${worker}` : builder ? `${text(T, 'drawerBuilder')} ${builder}` : null, lenses.length ? `${text(T, 'drawerReviewers')} ${lenses.join(', ')}` : null].filter(Boolean);
  return parts.length ? parts.join(' · ') : '—';
}

/** The Resumen tab: stage (and the merges that are yours), order, agents, cost, and the table Repo / Changes / Checks / PR. */
export function repoSummaryHtml(job, T, { autoMerge = true, now = Date.now() } = {}) {
  const repos = jobRepos(job);
  const owed = job.stage === 'awaiting-merge' ? prsOwed(job, autoMerge) : 0;
  const stage = owed > 0 ? sentence(text(T, 'drawerYourMerge'), { stage: stageLabel(job.stage), n: owed }) : stageLabel(job.stage);
  const order = mergeOrder(job, { autoMerge }).map((e) => e.name).join(' → ');
  const minutes = minutesOf(job, now);
  const cost = `${costLabel(job, T)}${minutes === null ? '' : ` · ${minutes} min`}`;
  const rows = [[text(T, 'drawerStage'), esc(stage)], [text(T, 'drawerOrder'), esc(order), 'mono'], [text(T, 'drawerAgents'), esc(agentsText(job, T))], [text(T, 'drawerCost'), esc(cost)]];
  const ctx = { autoMerge };
  const body = repos.map((r) => {
    const changes = [r.changes, list(r.acs).join(', ')].filter(Boolean).join(' · ');
    const pr = prPill(job, r, T, ctx);
    return `<tr data-repo="${esc(r.name)}"><td class="mono">${esc(r.name)}</td><td>${esc(changes)}</td><td>${pillHtml(checksPill(r, T))}</td>`
      + `<td>${pr ? pillHtml(pr, prUrl(r)) : `<span class="pill p-mute">${esc(text(T, 'prNone'))}</span>`}</td></tr>`;
  }).join('');
  return `<dl class="sum">${rows.map(([dt, dd, cls]) => `<dt>${esc(dt)}</dt><dd${cls ? ` class="${cls}"` : ''}>${dd}</dd>`).join('')}</dl>`
    + `<table class="rsum"><thead><tr><th>${esc(text(T, 'thRepo'))}</th><th>${esc(text(T, 'thChanges'))}</th><th>${esc(text(T, 'thChecks'))}</th><th>${esc(text(T, 'thPr'))}</th></tr></thead><tbody>${body}</tbody></table>`;
}

/** The tab of one repository: what it changes, its checks and pull request, and the links to both. Its checks report is the pane below. */
export function repoTabHtml(job, name, T, { autoMerge = true } = {}) {
  const repo = jobRepos(job).find((r) => r.name === name);
  if (!isMultiRepo(job) || !repo) return '';
  const pr = prPill(job, repo, T, { autoMerge });
  const url = prUrl(repo);
  const rows = [
    repo.changes ? [text(T, 'thChanges'), esc(repo.changes)] : null,
    list(repo.acs).length ? [text(T, 'tabAcs'), esc(list(repo.acs).join(', '))] : null,
    list(repo.surfaces).length ? [text(T, 'tabSurfaces'), esc(list(repo.surfaces).join(', '))] : null,
    [text(T, 'thChecks'), pillHtml(checksPill(repo, T))],
    [text(T, 'tabPr'), pr ? pillHtml(pr) : `<span class="pill p-mute">${esc(text(T, 'prNone'))}</span>`],
  ].filter(Boolean);
  const links = url
    ? `<div class="rtab-links"><a class="link" href="${esc(url)}" target="_blank" rel="noopener">${esc(sentence(text(T, 'prIn'), { n: repo.pr, repo: repo.name }))}</a>`
      + `<a class="link" href="${esc(`${url}/files`)}" target="_blank" rel="noopener">${esc(text(T, 'tabOpenDiff'))}</a></div>` : '';
  return `<dl class="sum">${rows.map(([dt, dd]) => `<dt>${esc(dt)}</dt><dd>${dd}</dd>`).join('')}</dl>${links}`;
}

// ---- a job of another factory, read only -----------------------------------------------------------------------------------

/** The name of a repository slug: the product's own name for it, or the last part of the slug. */
function nameOf(slug, repositories) {
  const found = list(repositories).find((r) => r && r.repo === slug);
  return typeof found?.name === 'string' ? found.name : String(slug ?? '').split('/').pop();
}

const ICON_LOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>';

/** The mono line over the title of a job of another factory. */
export const relatedIdLine = (job, ctx) => `${job.id} · ${nameOf(job.repository, ctx?.repositories)}`;

/** The links under its title: the issue and the pull request in that repository (not in this one). */
export const relatedLinksHtml = (job) => (typeof job.repository === 'string' && SLUG.test(job.repository) ? linksHtml(job, `${GITHUB}${job.repository}`) : '');

/**
 * The strip under the header of a job of another factory: `{ tone, html }`. It says the files are read from that checkout and are read
 * only, and has a link the desktop turns into "open that repository" (`data-open-repo`); in a browser it is a plain GitHub link.
 */
export function relatedStripHtml(job, ctx, T) {
  const repo = nameOf(job.repository, ctx?.repositories);
  const slug = typeof job.repository === 'string' && SLUG.test(job.repository) ? job.repository : null;
  const open = slug ? `<a class="btn" data-open-repo="${esc(slug)}" href="${esc(`${GITHUB}${slug}`)}" target="_blank" rel="noopener">${esc(sentence(text(T, 'openRepoBtn'), { repo }))}</a>` : '';
  return { tone: 'blue', html: `${ICON_LOCK}<span><b>${esc(sentence(text(T, 'relatedStripLead'), { repo }))}</b>${esc(sentence(text(T, 'relatedStripBody'), { repo }))}</span>${open}` };
}

function agentLine(job, T, now) {
  const roles = activeAgents(job);
  if (!roles.length) return null;
  const ms = now - Date.parse(job.started);
  const time = !Number.isFinite(ms) || ms < 0 || ms > 86_400_000 ? '' : formatDuration(ms);
  const agent = roles.map((role) => AGENTS[role]?.label ?? role).join(', ');
  return sentence(text(T, 'drawerAgentWorking'), { agent, time }).replace(/ · $/, '');
}

/** The summary rows of a job of another factory: stage (and round), the agent while one works, and the cost. */
export function relatedSummaryHtml(job, ctx, T, now = Date.now()) {
  const stage = stageLabel(job.stage);
  const max = Number.isInteger(job.max_rounds) ? job.max_rounds : 3;
  const rows = [[text(T, 'drawerStage'), esc(job.round ? sentence(text(T, 'drawerStageValue'), { stage, n: job.round, max }) : stage)]];
  const agent = agentLine(job, T, now);
  if (agent) rows.push([text(T, 'drawerAgent'), esc(agent)]);
  rows.push([text(T, 'drawerCost'), esc(costLabel(job, T)), 'mono']);
  return `<dl class="sum">${rows.map(([dt, dd, cls]) => `<dt>${esc(dt)}</dt><dd${cls ? ` class="${cls}"` : ''}>${dd}</dd>`).join('')}</dl>`;
}

/** The URL (relative to the page) of a Markdown file of a job of another factory; `base` is the page's data prefix ('' or 'demo/'). */
export function relatedFileUrl(base, job, file) {
  const [owner, name] = String(job.repository).split('/').map(encodeURIComponent);
  return `${base}related/${owner}/${name}/jobs/${encodeURIComponent(job.id)}/${encodeURIComponent(file)}`;
}

/** The files of that job the route can serve: those directly in the job folder (the engine of a related repository writes the rest in round folders). */
export const relatedFiles = (job) => artifactFiles(job).filter((f) => !f.includes('/'));

/**
 * The tabs of a job of another factory: the files that exist, in order. build.md shows dashed while the builder is still writing it.
 * @param {(file: string) => boolean} exists
 * @returns {{ file: string, missing: boolean }[]}
 */
export function relatedTabs(job, exists) {
  return relatedFiles(job).flatMap((file) => (exists(file) ? [{ file, missing: false }]
    : file === 'build.md' && job.stage === 'build' ? [{ file, missing: true }] : []));
}
