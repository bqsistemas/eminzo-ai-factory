// The dashboard's module: renders board.json into factory/dashboard.html.
import { STAGE_COLUMNS, ago, linksHtml } from './activity.js';
import { brandName, costStatParts, formatCost, headerStats, waitingStats } from './header-stats.js';
import { createArtifactCache, newlyWritten } from './artifact-cache.js';
import { hasMetrics, renderMetricsTable } from './metrics-table.js';
import { bindQualityPopover } from './quality-popover.js';
import { SCOPE_KEY, boardHtml, effectiveScope, hasProduct, jobsOf, nameOf, productRows, repoRows, revealGhost, scopedJobs, unavailableText } from './product-scope.js';
import { artifactFiles, isSafeJobId, jobFiles, repoFiles } from './job-files.js';
import { isMultiRepo, jobRepos } from './job-repos.js';
import {
  drawerIdLine, drawerLinksHtml, relatedFileUrl, relatedFiles, relatedIdLine, relatedLinksHtml, relatedStripHtml, relatedSummaryHtml, relatedTabs,
  repoSummaryHtml, repoTabHtml, repoTabsHtml, SUMMARY_KEY, summaryCollapsed, summaryToggleLabel,
} from './job-drawer.js';
import { cardHtml } from './job-card.js';
import { bindStationLists, jobRef, placeStationList, stationsOf } from './stations.js';

const DEMO = new URLSearchParams(location.search).has('demo');
const BASE = DEMO ? 'demo/' : '';
// `?demo&scenario=waiting` reads board.waiting.json and product.waiting.json: the same product, seen when people are the ones it waits for.
const SCENARIO = DEMO ? new URLSearchParams(location.search).get('scenario') ?? '' : '';
const VARIANT = /^[a-z]{1,20}$/.test(SCENARIO) ? `.${SCENARIO}` : '';

const I18N = JSON.parse(document.getElementById('i18n').textContent);
let board = { jobs: [] }, loaded = false, lastText = '', openJob = null, openFile = null, olderOpen = false;
// The drawer: `openRef` is set for a job of another factory (read only, from its checkout), `openTab` is the tab of a job with several repositories.
let openRef = null, openTab = 'summary';
// The station whose list is open (a stage), and the history lanes (Merged, Rejected) the person opened.
let openStation = null;
const expandedLanes = new Set();
// The Product scope: /product.json (the local index) beside board.json. The choice is remembered per browser when storage works.
let product = null, lastProductText = '', productTick = 0;
// The drawer's summary (the card, or the table of repositories) folds away so the documents get the room; the choice is kept per browser.
let summaryClosed = (() => { try { return summaryCollapsed(window.localStorage.getItem(SUMMARY_KEY)); } catch { return false; } })();
let scopeChoice = (() => { try { return window.localStorage.getItem(SCOPE_KEY) === 'product' ? 'product' : 'repo'; } catch { return 'repo'; } })();
const scope = () => effectiveScope(scopeChoice, product);
// The jobs the header counters count: this repository's board, or the whole product.
const viewJobs = () => (scope() === 'product' ? scopedJobs(product) : (board.jobs || []));
const cache = createArtifactCache((url) => fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : null)));
// Board data only selects a dictionary key; it is never interpolated as markup.
let T = I18N.en;
function setLanguage() {
  const lang = Object.hasOwn(I18N, board.language) ? board.language : 'en';
  T = I18N[lang];
  document.documentElement.lang = lang;
  // Guide texts with a dictionary key; textContent only, so a translation is never parsed as markup.
  for (const node of document.querySelectorAll('#guide-commands [data-i18n]')) {
    const key = node.dataset.i18n;
    if (Object.hasOwn(T, key)) node.textContent = T[key];
  }
  syncToggle();
  syncSummary();
  $('scope-switch').setAttribute('aria-label', T.scopeAria);
  $('scope-repo').textContent = T.scopeRepo;
  $('scope-product').textContent = T.scopeProduct.replace('{n}', () => (product?.product?.repositories ?? []).length);
}
// The summary toggle: the summary is shown or hidden, and the label says what a click does.
function syncSummary() {
  $('d-summary').hidden = summaryClosed;
  $('d-sum-bar').classList.toggle('closed', summaryClosed);
  $('d-sum-toggle').setAttribute('aria-expanded', String(!summaryClosed));
  $('d-sum-label').textContent = summaryToggleLabel(summaryClosed, T);
}
// Label names the action; the icon shows the theme you would switch to.
function syncToggle() {
  const light = window.factoryTheme?.current() === 'light';
  const label = light ? T.themeToNavy : T.themeToLight;
  const btn = document.getElementById('theme-toggle');
  btn.setAttribute('aria-label', label);
  btn.title = label;
  document.getElementById('theme-icon').textContent = light ? '☾' : '☀';
}
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The markup is in job-card.js (pure, tested); this binds it to the page's language and repository.
function card(job, opts = {}) {
  return cardHtml(job, { T, autoMerge: board.auto_merge !== false, ...opts, repoUrl: opts.repoUrl ?? board.repo });
}

// The Calidad popover: the button shows only when the board has metrics. Values come from board.metrics (numbers and lesson text);
// metrics-table.js sets text only.
function renderMetrics() {
  const m = board.metrics;
  $('quality').hidden = !hasMetrics(m);
  if ($('quality').hidden) { quality?.close({ restoreFocus: false }); return; }
  const title = T.qualityTitle.replace('{n}', () => m.last);
  $('quality').title = title;
  $('quality').setAttribute('aria-label', T.qualityLabel);
  $('quality-title').textContent = title;
  $('quality-close').setAttribute('aria-label', T.qualityClose);
  renderMetricsTable(document, $('metrics-table'), m, T);
}

// The slot of the checks as the product index sees it. In "This repo" a holder from another repository is not one of the jobs shown.
function checksFor(inProduct) {
  const checks = product?.checks ?? null;
  const main = product?.product?.main;
  if (!checks?.holder || inProduct || !main || !checks.holder.repository || checks.holder.repository === main) return checks;
  return { ...checks, holder: { ...checks.holder, job: null } };
}

// A render draws the board again, so the element that had the keyboard focus is gone. Its identity is the first data attribute it
// carries (a station, a card's open button, a ref): after the render the same element gets the focus back.
function focusKeyOf(node) {
  if (!node || !$('board').contains(node)) return null;
  for (const attr of ['data-station', 'data-ref', 'data-id', 'data-expand']) {
    const value = node.getAttribute?.(attr);
    if (value) return `${node.tagName.toLowerCase()}${node.classList[0] ? `.${CSS.escape(node.classList[0])}` : ''}[${attr}="${CSS.escape(value)}"]`;
  }
  return null;
}

function render() {
  const focused = focusKeyOf(document.activeElement);
  setLanguage();
  renderMetrics();
  renderHeader();
  const inProduct = scope() === 'product';
  const jobs = viewJobs();
  const $board = $('board');
  $board.classList.toggle('product-board', Boolean(inProduct && product.index?.available && jobs.length > 0));
  const ready = inProduct ? product.index?.available && jobs.length > 0 : jobs.length > 0;
  $board.classList.toggle('empty-board', !ready);
  if (!ready) {
    openStation = null;
    $board.classList.remove('focus');
    $board.innerHTML = inProduct
      ? `<div class="empty">${esc(product.index?.available ? T.productNoJobs : unavailableText(T))}</div>`
      : `<div class="empty">${T.emptyBoard}
      ${DEMO ? '' : `<a class="empty-action" href="/__eminzo/go/terminal">${T.openTerminal}</a>`}
      ${DEMO ? '' : `<br><br>${T.demoLink}`}</div>`;
    return;
  }
  const shown = inProduct ? jobsOf(product) : jobs;
  const stations = stationsOf(shown, { checks: checksFor(inProduct), nameOf: inProduct ? (slug) => nameOf(product, slug) : null, autoMerge: board.auto_merge !== false });
  if (openStation && !stations[openStation]) openStation = null;
  const rows = inProduct ? productRows(product, STAGE_COLUMNS) : repoRows(shown, STAGE_COLUMNS);
  $board.classList.toggle('focus', openStation !== null);
  $board.innerHTML = boardHtml({ rows, columns: STAGE_COLUMNS, T, card, view: product, stations, open: openStation, expanded: expandedLanes, olderOpen, autoMerge: board.auto_merge !== false });
  if (openStation) placeStationList($board);
  const again = focused ? $board.querySelector(focused) : null;
  if (again && again !== document.activeElement) again.focus({ preventScroll: true });
}

// The header: one row in both scopes. The name is the main repository of the product, else the open repository, else the page
// name; the scope switch shows only with a product (without product.json the scope stays this repository, so "Product" could not
// take effect).
const BRAND_DEFAULT = $('brand-name').textContent;
function renderHeader() {
  const name = brandName(product?.product, board.repo, BRAND_DEFAULT);
  $('brand-name').textContent = name;
  $('brand').title = name === BRAND_DEFAULT ? BRAND_DEFAULT : `${name} · ${BRAND_DEFAULT}`;
  $('scope-switch').hidden = !hasProduct(product);
  const inProduct = scope() === 'product';
  $('scope-repo').setAttribute('aria-pressed', String(!inProduct));
  $('scope-product').setAttribute('aria-pressed', String(inProduct));
}

const liveText = () => T.statusLive.replace('{ago}', ago(board.updated) || 'just now');

// The live status is a dot and one short word; the full sentence ("Live · updated 2 min ago", or the error) is its tooltip and its name.
function setStatus(label, full, off = false) {
  const status = $('status');
  status.className = off ? 'status off' : 'status';
  status.firstElementChild.textContent = label;
  status.title = full;
  status.setAttribute('aria-label', full);
  fitHeader();
}

async function poll() {
  cache.beginPoll(); // the back-off counts polls, however many views look at the same file in one
  try {
    const res = await fetch(BASE + 'board' + VARIANT + '.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status === 404 ? 'no board.json yet. Run /eminzo-factory run to create it' : `HTTP ${res.status}`);
    const text = await res.text();
    if (text !== lastText) {
      board = JSON.parse(text);   // a half-written file throws and keeps the last good board
      lastText = text;
      render();
      loaded = true;
      renderStats();
      cache.clear(); // hits are dropped on every board change, whichever view reads them
      if (openJob && !openRef) openDrawer(openJob, openFile);
    }
    setStatus(T.statusLiveShort, liveText());
    retryMissing().catch(() => {});
    pollProduct().catch(() => {});
  } catch (err) {
    if (err instanceof SyntaxError && lastText) return;   // mid-write; try again next poll
    const failure = location.protocol === 'file:'
      ? 'serve this folder: factory/bin/dashboard'
      : String(err.message || err);
    setStatus(failure, failure, true);
    if (!lastText) render();
  }
}

// The product view is read every poll while it is shown, and now and then otherwise (to know whether the switch applies).
// An engine or desktop without the route answers 404: the switch stays hidden.
async function pollProduct() {
  const due = scopeChoice === 'product' || productTick % 15 === 0;
  productTick += 1;
  if (!due) return;
  try {
    const res = await fetch(BASE + 'product' + VARIANT + '.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text !== lastProductText) {
      product = JSON.parse(text);
      lastProductText = text;
      rerender();
      if (openRef) openDrawer(openJob, openFile, openRef);
    }
  } catch {
    if (product) { product = null; lastProductText = ''; rerender(); }
  }
}

function rerender() {
  render();
  renderStats();
}

function chooseScope(next) {
  scopeChoice = next;
  try { window.localStorage.setItem(SCOPE_KEY, next); } catch { /* storage unavailable: keep the choice for this visit */ }
  rerender();
}

// --- drawer -----------------------------------------------------------------

function filesOf(job) {
  // Allowlisted Markdown artifacts: issue.md, intake.md, spec.md, plan.md, build.md (and round-N/build.md of finished rounds), checks.md and, for a job with several repositories, checks-<repo>.md per round (and the gate-fail and merge-checks ones), reviews, decision.md, and merge-checks.md.
  return artifactFiles(job);
}

/** The job of another factory a card names (`owner/name:id`), from the product view, or null. */
const relatedJob = (ref) => jobsOf(product).find((j) => jobRef(j) === ref) ?? null;

// `ref` is set for a job of another factory: its files are read from that checkout through /related/..., never from this folder.
async function load(job, file, ref = null) {
  if (ref) return relatedFiles(job).includes(file) ? cache.load(`related/${ref}/${file}`, relatedFileUrl(BASE, job, file)) : null;
  if (!isSafeJobId(job?.id) || !filesOf(job).includes(file)) return null;
  const key = `${job.id}/${file}`;
  return cache.load(key, `${BASE}jobs/${encodeURIComponent(job.id)}/${file}`);
}

// A stage writes its files while board.json stays the same: look again for the files the open drawer marked as not written
// (a few small reads of the open job, only while one is missing).
let retrying = false;
async function retryMissing() {
  if (retrying || document.hidden) return;
  const find = (id) => (board.jobs || []).find((j) => j.id === id);
  const missingButtons = openJob ? [...$('files').querySelectorAll('.file.missing')] : [];
  const drawerJob = missingButtons.length ? (openRef ? relatedJob(openRef) : find(openJob)) : null;
  if (!drawerJob) return;
  retrying = true;
  try {
    const urlOf = (f) => (openRef ? relatedFileUrl(BASE, drawerJob, f) : `${BASE}jobs/${encodeURIComponent(drawerJob.id)}/${f}`);
    const allowed = openRef ? relatedFiles(drawerJob) : filesOf(drawerJob);
    // A job of another factory has its own cache keys, so its files never meet the ones of a job with the same id here.
    const keyed = openRef ? { ...drawerJob, id: `related/${openRef}` } : drawerJob;
    const found = await newlyWritten(keyed, missingButtons.map((b) => b.dataset.file).filter((f) => allowed.includes(f)), cache, urlOf);
    if (openJob === drawerJob.id) {
      for (const { file, text } of found) {
        // Only that button changes; the pane is filled only when it is the file being read, so scroll and focus stay put.
        const button = [...$('files').querySelectorAll('.file.missing')].find((b) => b.dataset.file === file);
        if (!button) continue;
        button.classList.remove('missing');
        if (button.getAttribute('aria-selected') === 'true') $('doc').innerHTML = md(text);
      }
    }
  } finally { retrying = false; }
}

let returnFocus = null;
let guideReturnFocus = null;

function setStrip(strip) {
  const node = $('d-strip');
  node.hidden = !strip;
  node.className = strip ? `strip ${strip.tone}` : 'strip';
  node.innerHTML = strip ? strip.html : '';
}

// `ref` (owner/name:id) opens a job of another factory read only; `tab` is the tab of a job with several repositories ('summary' or a
// repository name). Polling opens the same drawer again with neither, so it keeps its tab.
async function openDrawer(id, file, ref = null, tab) {
  const job = ref ? relatedJob(ref) : (board.jobs || []).find(j => j.id === id);
  if (!job) return closeDrawer();
  const opening = !$('drawer').classList.contains('open');
  if (opening) returnFocus = document.activeElement;
  if (id !== openJob || ref !== openRef) openTab = 'summary';
  if (tab !== undefined) openTab = tab;
  openJob = id;
  openRef = ref;
  const autoMerge = board.auto_merge !== false;
  const multi = !ref && isMultiRepo(job);
  if (!multi || !jobRepos(job).some((r) => r.name === openTab)) openTab = 'summary';
  const info = product?.product ?? null;
  $('d-id').textContent = ref ? relatedIdLine(job, info) : drawerIdLine(job, T);
  $('d-title').textContent = job.title || job.id;
  $('d-links').innerHTML = ref ? relatedLinksHtml(job) : drawerLinksHtml(job, board.repo, T);
  setStrip(ref ? relatedStripHtml(job, info, T) : null);
  $('d-tabs').innerHTML = multi ? repoTabsHtml(job, T, { active: openTab, autoMerge }) : '';
  $('d-summary').innerHTML = ref ? relatedSummaryHtml(job, info, T)
    : multi ? (openTab === 'summary' ? repoSummaryHtml(job, T, { autoMerge }) + card(job, { detail: true, repos: false }) : repoTabHtml(job, openTab, T, { autoMerge }))
      : card(job, { detail: true });
  syncSummary();
  let files;
  let texts;
  if (ref) {
    // Only the files that exist (the route serves the .md files directly in the job folder); build.md shows dashed while it is written.
    const names = relatedFiles(job);
    const read = await Promise.all(names.map((f) => load(job, f, ref)));
    if (openJob !== id || openRef !== ref) return;
    const tabs = relatedTabs(job, (f) => read[names.indexOf(f)] !== null);
    files = tabs.map((t) => t.file);
    texts = tabs.map((t) => (t.missing ? null : read[names.indexOf(t.file)]));
  } else {
    files = !multi ? filesOf(job) : openTab === 'summary' ? jobFiles(job) : repoFiles(job, openTab);
    texts = await Promise.all(files.map(f => load(job, f)));
    if (openJob !== id || openRef !== ref) return;
  }
  const existing = files.filter((f, i) => texts[i] !== null);
  // A job of another factory opens on its spec; an own job on its newest file.
  openFile = file && files.includes(file) ? file : ref && existing.includes('spec.md') ? 'spec.md' : existing[existing.length - 1] || files[0];
  $('files').innerHTML = files.map((f, i) =>
    `<button class="file ${texts[i] === null ? 'missing' : ''}" role="tab" data-file="${esc(f)}" aria-controls="doc"
      aria-selected="${f === openFile}" tabindex="${f === openFile ? 0 : -1}">${esc(f)}</button>`).join('');
  const text = texts[files.indexOf(openFile)];
  $('doc').innerHTML = text === null || text === undefined ? `<p class="missing-doc">${T.notWritten}</p>` : md(text);
  $('drawer').classList.add('open');
  $('drawer').setAttribute('aria-hidden', 'false');
  $('scrim').classList.add('open');
  if (opening) $('close').focus();
}

function closeDrawer() {
  const wasOpen = $('drawer').classList.contains('open');
  openJob = openFile = openRef = null;
  openTab = 'summary';
  $('drawer').classList.remove('open');
  $('drawer').setAttribute('aria-hidden', 'true');
  $('scrim').classList.remove('open');
  if (wasOpen && returnFocus && document.contains(returnFocus)) returnFocus.focus();
  returnFocus = null;
}

function openGuide() {
  if ($('guide').classList.contains('open')) return;
  if ($('drawer').classList.contains('open')) closeDrawer();
  guideReturnFocus = document.activeElement;
  $('guide').classList.add('open');
  $('guide').setAttribute('aria-hidden', 'false');
  $('guide-toggle').setAttribute('aria-expanded', 'true');
  $('scrim').classList.add('open');
  $('guide-close').focus();
}

function closeGuide() {
  const wasOpen = $('guide').classList.contains('open');
  $('guide').classList.remove('open');
  $('guide').setAttribute('aria-hidden', 'true');
  $('guide-toggle').setAttribute('aria-expanded', 'false');
  $('scrim').classList.remove('open');
  if (wasOpen && guideReturnFocus && document.contains(guideReturnFocus)) guideReturnFocus.focus();
  guideReturnFocus = null;
}

// Bound before the Escape handler below: an Escape the popover handles is marked (defaultPrevented), so it does not also close the drawer.
const quality = bindQualityPopover({ button: $('quality'), pop: $('quality-pop'), close: $('quality-close'), doc: document, onOpen: renderMetrics });

$('scope-repo').addEventListener('click', () => chooseScope('repo'));
$('scope-product').addEventListener('click', () => chooseScope('product'));
// The stations: a click on one (or on the avatar of a thin lane) opens its list under it, a click on a row opens that job, Escape or
// a click outside closes it. The page keeps the open stage across polls (render draws the list again).
bindStationLists({
  board: $('board'),
  doc: document,
  get: () => openStation,
  set: (stage) => { openStation = stage; if (stage) quality?.close({ restoreFocus: false }); rerender(); },
  openJob: (id, ref, readOnly) => (readOnly ? openDrawer(id, null, ref) : openDrawer(id)),
  focus: (stage) => $('board').querySelector(`[data-station="${CSS.escape(stage)}"]`)?.focus(),
});
// An open list keeps inside the board when the window changes size (render places it after every draw).
addEventListener('resize', () => placeStationList($('board')));
// The history lanes (Merged, Rejected) stay thin with their count until a person opens them.
function toggleLane(lane) {
  const key = lane.dataset.expand;
  if (expandedLanes.has(key)) expandedLanes.delete(key); else expandedLanes.add(key);
  rerender();
  $('board').querySelector(`[data-expand="${CSS.escape(key)}"] h2`)?.focus();
}
$('board').addEventListener('click', e => {
  if (e.target.closest('a, [data-station], .spop')) return;   // issue and PR links open GitHub; stations are bound above
  const ghost = e.target.closest('.ghost');
  if (ghost) { revealGhost($('board'), ghost); return; }   // a marker of a job of another row: go to its card
  const lane = e.target.closest('[data-expand]');
  if (lane && !e.target.closest('.cell')) { toggleLane(lane); return; }
  const c = e.target.closest('.card, .row');
  if (!c || c.querySelector?.('.open[disabled]')) return;   // a job of a repository with no factory here has nothing to open
  if (c.matches?.('.card.ro')) openDrawer(c.dataset.id, null, c.dataset.ref);   // another factory's job: its files are read only, from its checkout
  else openDrawer(c.dataset.id);
});
$('board').addEventListener('keydown', e => {
  const head = e.target.closest?.('h2[role="button"]');
  if (!head || (e.key !== 'Enter' && e.key !== ' ')) return;
  e.preventDefault();
  toggleLane(head.closest('[data-expand]'));
});
// toggle does not bubble, so listen in the capture phase; keeps "+N older" open across polls.
$('board').addEventListener('toggle', e => {
  if (e.target.matches?.('details.older')) olderOpen = e.target.open;
}, true);
$('files').addEventListener('click', e => {
  const f = e.target.closest('.file');
  if (f) openDrawer(openJob, f.dataset.file, openRef);
});
$('d-tabs').addEventListener('click', e => {
  const t = e.target.closest('.repo-tab');
  if (t) openDrawer(openJob, null, openRef, t.dataset.tab);
});
$('d-tabs').addEventListener('keydown', async e => {   // arrow keys move between the repository tabs
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const tabs = [...$('d-tabs').querySelectorAll('.repo-tab')];
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].dataset.tab;
  await openDrawer(openJob, null, openRef, next);
  $('d-tabs').querySelector(`[data-tab="${CSS.escape(next)}"]`)?.focus();
});
$('files').addEventListener('keydown', async e => {   // arrow keys move between tabs
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const tabs = [...$('files').querySelectorAll('.file')];
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].dataset.file;
  await openDrawer(openJob, next, openRef);
  $('files').querySelector(`[data-file="${CSS.escape(next)}"]`)?.focus();
});
$('close').addEventListener('click', closeDrawer);
$('d-sum-toggle').addEventListener('click', () => {
  summaryClosed = !summaryClosed;
  try { window.localStorage.setItem(SUMMARY_KEY, summaryClosed ? 'collapsed' : 'open'); } catch { /* storage unavailable: keep the choice for this visit */ }
  syncSummary();
});
$('guide-toggle').addEventListener('click', openGuide);
$('guide-close').addEventListener('click', closeGuide);
$('scrim').addEventListener('click', () => {
  if ($('guide').classList.contains('open')) closeGuide();
  else closeDrawer();
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if ($('guide').classList.contains('open')) closeGuide();
  else closeDrawer();
});

// --- tiny markdown renderer (headings, lists, tables, code, quotes) ---------

const TONE = {
  PASS: 'good', APPROVE: 'good', READY: 'good', ACCEPT: 'good',
  CHANGES: 'warn', 'NEEDS-INFO': 'warn', CLARIFY: 'warn', ESCALATE: 'bad', BLOCKED: 'bad', FAIL: 'bad', REJECT: 'bad',
};

function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t, u) =>
      /^(https?:\/\/|#)/.test(u) ? `<a href="${u}" target="_blank" rel="noopener">${t}</a>` : m);
}

function table(rows) {
  const cells = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  const body = rows.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r)).map(cells);
  const [head, ...rest] = body;
  return `<table><thead><tr>${head.map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead>
    <tbody>${rest.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function md(src) {
  const lines = src.replace(/\r/g, '').split('\n');
  const out = [];
  const LIST = /^\s*([-*]|\d+\.)\s+/;
  const START = /^(```|#{1,4}\s|\s*\||>|-{3,}\s*$)/;
  let i = 0;
  const first = (lines[0] || '').match(/^(?:(VERDICT|STATUS|GATE):\s*)?(PASS|FAIL|CHANGES|APPROVE|ESCALATE|READY|BLOCKED|ACCEPT|NEEDS-INFO|REJECT|CLARIFY)(?![\w-])/);
  if (first) { out.push(`<span class="verdict ${TONE[first[2]]}">${esc(lines[0])}</span>`); i = 1; }
  while (i < lines.length) {
    const l = lines[i];
    let m;
    if (!l.trim()) { i++; continue; }
    if (/^```/.test(l)) {
      const buf = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) buf.push(lines[i]);
      i++;
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
    } else if ((m = l.match(/^(#{1,4})\s+(.*)/))) {
      out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`); i++;
    } else if (/^-{3,}\s*$/.test(l)) {
      out.push('<hr>'); i++;
    } else if (/^\s*\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      out.push(table(rows));
    } else if (LIST.test(l)) {
      const tag = /^\s*\d+\./.test(l) ? 'ol' : 'ul', items = [];
      while (i < lines.length && LIST.test(lines[i])) items.push(lines[i++].replace(LIST, ''));
      out.push(`<${tag}>${items.map(t => `<li>${inline(t).replace(/^\[([ xX])\]\s/, (_, c) => (c === ' ' ? '☐ ' : '☑ '))}</li>`).join('')}</${tag}>`);
    } else if (/^>/.test(l)) {
      const buf = [];
      while (i < lines.length && /^>/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
    } else {
      const buf = [l];
      for (i++; i < lines.length && lines[i].trim() && !START.test(lines[i]) && !LIST.test(lines[i]); i++) buf.push(lines[i]);
      out.push(`<p>${inline(buf.join(' '))}</p>`);
    }
  }
  return out.join('\n');
}

// ---- header counters -----------------------------------------------------------------
// Board data only reaches the page through textContent and setAttribute; nothing here is interpolated into markup.
function renderStats() {
  const jobs = viewJobs();
  const s = headerStats(jobs);
  const { count, lane } = waitingStats(jobs);
  // The total cost is not a counter of the row: it is the tooltip of the jobs counter ("214 jobs · $91.58 + 4 N/A").
  const costParts = costStatParts(s.cost, s.cost_unavailable, T);
  const cost = costParts ? costParts.value : s.cost_unavailable ? formatCost(s.cost, s.cost_unavailable, T) : formatCost(s.cost, s.cost_unavailable);
  const tiles = { 'stat-jobs': [s.total, T.statJobs, ` · ${cost}`], 'stat-running': [s.running, T.statRunning, ''],
    'stat-agents': [s.agents, T.statAgents, ''], 'stat-waiting': [count, T.statWaiting, ''] };
  for (const [id, [value, label, note]] of Object.entries(tiles)) {
    const tile = $(id);
    tile.querySelector('.v').textContent = loaded ? String(value) : '–';
    tile.querySelector('.l').textContent = label;
    // When the label is hidden to make room, the tile still says what the number is.
    tile.title = `${label}${loaded ? note : ''}`;
    tile.setAttribute('aria-label', `${loaded ? String(value) : '–'} ${label}${loaded ? note : ''}`);
  }
  // Orange above 0, and a link to the first lane that waits for a person.
  const waiting = $('stat-waiting');
  waiting.classList.toggle('waiting', count > 0);
  if (count > 0) waiting.setAttribute('href', `#col-${lane}`);
  else waiting.removeAttribute('href');
  fitHeader();
}

// Never clip: the header is one row, so when it runs out of room it compacts in steps (data-fit on the row; the rules are in
// dashboard.css): 1 hides the counter labels, 2 also the live text, 3 lets the row wrap. The first step that fits wins.
function fitHeader() {
  const top = $('top');
  for (const level of ['0', '1', '2', '3']) {
    top.dataset.fit = level;
    if (top.scrollWidth <= top.clientWidth) break;
  }
}
let headerWidth = 0;
if (typeof ResizeObserver === 'function') {
  new ResizeObserver(() => {
    const width = $('top').clientWidth;
    if (width === headerWidth) return;
    headerWidth = width;
    fitHeader();
  }).observe($('top'));
}
document.fonts?.ready.then(fitHeader).catch(() => {});

renderStats();

$('theme-toggle').addEventListener('click', () => {
  window.factoryTheme?.set(window.factoryTheme.current() === 'light' ? 'navy' : 'light');
  syncToggle();
});
syncToggle();
$('demo').hidden = !DEMO;
poll();
setInterval(poll, 2000);
