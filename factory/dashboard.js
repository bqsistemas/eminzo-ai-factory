// The dashboard's module: renders board.json into factory/dashboard.html.
import {
  STAGE_COLUMNS, activeAgents, ago, agentsHtml, costTimeHtml, laneTone, linksHtml, olderMergedHtml, roundChipsHtml,
  roundsOf, splitMerged,
} from './activity.js';
import { brandName, costStatParts, formatCost, headerStats, waitingStats } from './header-stats.js';
import { createArtifactCache, newlyWritten } from './artifact-cache.js';
import { hasMetrics, renderMetricsTable } from './metrics-table.js';
import { bindQualityPopover } from './quality-popover.js';
import { SCOPE_KEY, effectiveScope, hasProduct, productBoardHtml, scopedJobs, unavailableText } from './product-scope.js';
import { artifactFiles, isSafeJobId, laneChipHtml } from './job-files.js';

const DEMO = new URLSearchParams(location.search).has('demo');
const BASE = DEMO ? 'demo/' : '';
const REVIEWERS = ['security', 'ux', 'ui', 'code'];
const ALERT = new Set(['needs-human', 'needs-info']);
const DONE = new Set(['merged', 'rejected']);

const I18N = JSON.parse(document.getElementById('i18n').textContent);
let board = { jobs: [] }, loaded = false, lastText = '', openJob = null, openFile = null, olderOpen = false;
// The Product scope: /product.json (the local index) beside board.json. The choice is remembered per browser when storage works.
let product = null, lastProductText = '', productTick = 0;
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
  $('scope-switch').setAttribute('aria-label', T.scopeAria);
  $('scope-repo').textContent = T.scopeRepo;
  $('scope-product').textContent = T.scopeProduct.replace('{n}', () => (product?.product?.repositories ?? []).length);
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

function card(job, opts = {}) {
  const openable = opts.openable !== false; // a card of another repository has no drawer here
  const alert = job.stage === 'needs-human';
  const running = activeAgents(job).length > 0;
  const rows = roundsOf(job).map((r, i) =>
    `<div class="round"><span class="n">R${i + 1}</span>${roundChipsHtml(r)}</div>`).join('');
  const issue = Number.isInteger(job.issue) && job.issue > 0 ? job.issue : '';
  return `<article class="card ${alert ? 'alert' : ''} ${DONE.has(job.stage) ? 'merged' : ''} ${running ? 'running' : ''}" data-id="${esc(job.id)}">
    <div class="card-top">
      <button class="open" data-id="${esc(job.id)}" aria-label="Open ${esc(job.id)}"${openable ? '' : ' disabled'}>
        <span class="id">${esc(job.id)}${laneChipHtml(job)}</span>
        <span class="title">${esc(job.title || job.id)}</span>
      </button>
      ${job.stage === 'merged' ? '<span class="done-check" aria-hidden="true"></span>' : ''}
    </div>
    ${linksHtml(job, opts.repoUrl ?? board.repo)}
    ${agentsHtml(job)}
    ${rows ? `<div class="rounds">${rows}</div>` : ''}
    ${job.note ? `<div class="note">${esc(job.note)}</div>` : ''}
    ${alert ? `<span class="hint">${job.pr ? T.hintNeedsHumanPr : T.hintNeedsHumanNoPr}</span>
      ${issue ? `<code class="cmd">/eminzo-factory rework ${esc(issue)}</code>` : ''}` : ''}
    ${job.stage === 'spec-review' ? `<span class="hint">${T.hintSpecReview}</span>
      ${issue ? `<code class="cmd">/eminzo-factory approve-spec ${esc(issue)}</code>
      <code class="cmd">/eminzo-factory revise-spec ${esc(issue)} &lt;notes&gt;</code>` : ''}` : ''}
    ${job.stage === 'awaiting-merge' ? `<span class="hint">${T.hintAwaitingMerge}</span>` : ''}
    ${job.stage === 'needs-info' && !job.note ? `<span class="hint">${T.hintNeedsInfo}</span>` : ''}
    <div class="meta"><span class="cost-time">${costTimeHtml(job, undefined, T)}</span>
      <span class="when">${job.round ? `round ${esc(job.round)}/${esc(job.max_rounds ?? 3)} · ` : ''}${ago(job.updated)}</span></div>
  </article>`;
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

function render() {
  setLanguage();
  renderMetrics();
  renderHeader();
  const inProduct = scope() === 'product';
  const jobs = viewJobs();
  $('board').classList.toggle('product-board', Boolean(inProduct && product.index?.available && jobs.length > 0));
  if (inProduct) {
    const ready = product.index?.available && jobs.length > 0;
    $('board').classList.toggle('empty-board', !ready);
    $('board').innerHTML = ready
      ? productBoardHtml({ view: product, columns: STAGE_COLUMNS, T, card, olderOpen })
      : `<div class="empty">${esc(product.index?.available ? T.productNoJobs : unavailableText(T))}</div>`;
    return;
  }
  $('board').classList.toggle('empty-board', !jobs.length);
  if (!jobs.length) {
    $('board').innerHTML = `<div class="empty">${T.emptyBoard}
      ${DEMO ? '' : `<a class="empty-action" href="/__eminzo/go/terminal">${T.openTerminal}</a>`}
      ${DEMO ? '' : `<br><br>${T.demoLink}`}</div>`;
    return;
  }
  const known = new Set(STAGE_COLUMNS.map(s => s[0]));
  $('board').innerHTML = STAGE_COLUMNS.map(([key, label]) => {
    const list = jobs.filter(j => (known.has(j.stage) ? j.stage : 'intake') === key);
    let body = list.map(card).join('');
    if (key === 'merged') {
      const { recent, older } = splitMerged(list);
      body = recent.map(card).join('') + olderMergedHtml(older, T.olderMerged.replace('{n}', older.length), olderOpen, undefined, T);
    }
    return `<section class="col tone-${laneTone(key)} ${ALERT.has(key) && list.length ? 'alert' : ''} ${list.length ? '' : 'quiet'}" id="col-${esc(key)}" aria-label="${esc(label)}">
      <h2><span class="dot" aria-hidden="true"></span><span class="lane-title">${label}</span><span class="count">${list.length}</span></h2>
      ${/* the station of the lane goes here, between its title and its cards */ ''}${list.length ? `<div class="lane">${body}</div>` : ''}</section>`;
  }).join('');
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
    const res = await fetch(BASE + 'board.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(res.status === 404 ? 'no board.json yet. Run /eminzo-factory run to create it' : `HTTP ${res.status}`);
    const text = await res.text();
    if (text !== lastText) {
      board = JSON.parse(text);   // a half-written file throws and keeps the last good board
      lastText = text;
      render();
      loaded = true;
      renderStats();
      cache.clear(); // hits are dropped on every board change, whichever view reads them
      if (openJob) openDrawer(openJob, openFile);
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
  if (DEMO) return;
  const due = scopeChoice === 'product' || productTick % 15 === 0;
  productTick += 1;
  if (!due) return;
  try {
    const res = await fetch(BASE + 'product.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text !== lastProductText) {
      product = JSON.parse(text);
      lastProductText = text;
      rerender();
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
  // Allowlisted Markdown artifacts: issue.md, intake.md, spec.md, plan.md, build.md (and round-N/build.md of finished rounds), checks.md, reviews, decision.md, and merge-checks.md.
  return artifactFiles(job);
}

async function load(job, file) {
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
  const drawerJob = missingButtons.length ? find(openJob) : null;
  if (!drawerJob) return;
  retrying = true;
  try {
    if (drawerJob) {
      const urlOf = (f) => `${BASE}jobs/${encodeURIComponent(drawerJob.id)}/${f}`;
      const found = await newlyWritten(drawerJob, missingButtons.map((b) => b.dataset.file).filter((f) => filesOf(drawerJob).includes(f)), cache, urlOf);
      if (openJob === drawerJob.id) {
        for (const { file, text } of found) {
          // Only that button changes; the pane is filled only when it is the file being read, so scroll and focus stay put.
          const button = [...$('files').querySelectorAll('.file.missing')].find((b) => b.dataset.file === file);
          if (!button) continue;
          button.classList.remove('missing');
          if (button.getAttribute('aria-selected') === 'true') $('doc').innerHTML = md(text);
        }
      }
    }
  } finally { retrying = false; }
}

let returnFocus = null;
let guideReturnFocus = null;

async function openDrawer(id, file) {
  const job = (board.jobs || []).find(j => j.id === id);
  if (!job) return closeDrawer();
  const opening = !$('drawer').classList.contains('open');
  if (opening) returnFocus = document.activeElement;
  openJob = id;
  $('d-id').textContent = `${job.id} · ${job.branch || ''} · ${job.stage}`;
  $('d-title').textContent = job.title || job.id;
  $('d-links').innerHTML = linksHtml(job, board.repo);
  $('d-summary').innerHTML = card(job);
  const files = filesOf(job);
  const texts = await Promise.all(files.map(f => load(job, f)));
  if (openJob !== id) return;
  const existing = files.filter((f, i) => texts[i] !== null);
  openFile = file && files.includes(file) ? file : existing[existing.length - 1] || files[0];
  $('files').innerHTML = files.map((f, i) =>
    `<button class="file ${texts[i] === null ? 'missing' : ''}" role="tab" data-file="${esc(f)}" aria-controls="doc"
      aria-selected="${f === openFile}" tabindex="${f === openFile ? 0 : -1}">${esc(f)}</button>`).join('');
  const text = texts[files.indexOf(openFile)];
  $('doc').innerHTML = text === null ? `<p class="missing-doc">${T.notWritten}</p>` : md(text);
  $('drawer').classList.add('open');
  $('drawer').setAttribute('aria-hidden', 'false');
  $('scrim').classList.add('open');
  if (opening) $('close').focus();
}

function closeDrawer() {
  const wasOpen = $('drawer').classList.contains('open');
  openJob = openFile = null;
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
$('board').addEventListener('click', e => {
  if (e.target.closest('a')) return;   // issue and PR links open GitHub
  const prow = e.target.closest('.prow');
  if (prow?.dataset.openable === 'false') return;   // another repository's job: its files are not in this factory folder
  const c = e.target.closest('.card, .row');
  if (c) openDrawer(c.dataset.id);
});
// toggle does not bubble, so listen in the capture phase; keeps "+N older" open across polls.
$('board').addEventListener('toggle', e => {
  if (e.target.matches?.('details.older')) olderOpen = e.target.open;
}, true);
$('files').addEventListener('click', e => {
  const f = e.target.closest('.file');
  if (f) openDrawer(openJob, f.dataset.file);
});
$('files').addEventListener('keydown', async e => {   // arrow keys move between tabs
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const tabs = [...$('files').querySelectorAll('.file')];
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].dataset.file;
  await openDrawer(openJob, next);
  $('files').querySelector(`[data-file="${CSS.escape(next)}"]`)?.focus();
});
$('close').addEventListener('click', closeDrawer);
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
  CHANGES: 'warn', 'NEEDS-INFO': 'warn', ESCALATE: 'bad', BLOCKED: 'bad', FAIL: 'bad', REJECT: 'bad',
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
  const first = (lines[0] || '').match(/^(?:(VERDICT|STATUS|GATE):\s*)?(PASS|FAIL|CHANGES|APPROVE|ESCALATE|READY|BLOCKED|ACCEPT|NEEDS-INFO|REJECT)(?![\w-])/);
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
  // Orange above 0, and a link to the first lane that waits for a person (the board in the Product scope, which has no lane ids).
  const waiting = $('stat-waiting');
  const href = scope() === 'product' ? '#board' : '';
  waiting.classList.toggle('waiting', count > 0);
  if (count > 0) waiting.setAttribute('href', href || `#col-${lane}`);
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
