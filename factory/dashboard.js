// The dashboard's module: renders board.json into factory/dashboard.html.
import {
  STAGE_COLUMNS, activeAgents, ago, agentsHtml, costTimeHtml, formatDuration, laneTone, linksHtml, olderMergedHtml, roundChipsHtml,
  roundsOf, splitMerged,
} from './activity.js';
import { costStatParts, formatCost, headerStats } from './office.js';
import { FINAL_STAGES, createArtifactCache, newlyWritten } from './artifact-cache.js';
import { hasMetrics, renderMetricsTable } from './metrics-table.js';
import { createOffice } from './office-renderer.js';
import { VIEW_KEY, brandName, effectiveView, hasTasksView, tasksViewHtml } from './cross-repo-view.js';
import { GROUP_KEY, SCOPE_KEY, effectiveGroup, effectiveScope, githubUrl, hasProduct, jobSource, parkedCounts, productBoardHtml, rawIdOf, scopedJobs, unavailableText, waitingForPerson, waitsOf } from './product-scope.js';
import { drawerIdLine, drawerLinksHtml, drawerStrips, drawerSummaryHtml, drawerTitle, partTitle, relatedFileUrl, relatedFiles, relatedTabs, taskOf } from './job-drawer.js';
import { crossChoices, crossPipelineHtml } from './cross-pipeline.js';
import { CANVAS_STAGES, artifactFiles, bindPipelineControls, branchLink, derivePipeline, githubLinks, isSafeJobId, jobsNewestFirst, laneChip, pickJobId, stageCardsHtml, stageDetails, taskDuration, taskHeaderHtml } from './pipeline-canvas.js';

const DEMO = new URLSearchParams(location.search).has('demo');
const BASE = DEMO ? 'demo/' : '';
// In the demo, ?scenario=waiting shows the moment of board B2 (parts that wait for a person) instead of board B.
const WAITING = DEMO && new URLSearchParams(location.search).get('scenario') === 'waiting';
const TASKS_FILE = WAITING ? 'tasks-waiting.json' : 'tasks.json';
// ...and board A2 (the Product board with parts that wait for a person) reads its own jobs.
const PRODUCT_FILE = WAITING ? 'product-waiting.json' : 'product.json';
const REVIEWERS = ['security', 'ux', 'ui', 'code'];
const ALERT = new Set(['needs-human', 'needs-info', 'awaiting-merge']);
const DONE = new Set(['merged', 'rejected']);

const I18N = JSON.parse(document.getElementById('i18n').textContent);
let board = { jobs: [] }, loaded = false, lastText = '', openJob = null, openFile = null, openRepo = null, olderOpen = false;
let selectedJobId = null, selectedStage = 'intake';
const openLanes = new Set(); // history lanes (merged, rejected) the person opened in the product board
// The Product scope: /product.json (the local index) beside board.json. The choice is remembered per browser when storage works.
let product = null, lastProductText = '', productTick = 0;
let scopeChoice = (() => { try { return window.localStorage.getItem(SCOPE_KEY) === 'product' ? 'product' : 'repo'; } catch { return 'repo'; } })();
const scope = () => effectiveScope(scopeChoice, product);
// How the product board groups its rows: by repository (default) or by cross-repo task. Remembered like the scope.
let groupChoice = (() => { try { return window.localStorage.getItem(GROUP_KEY) === 'task' ? 'task' : 'repo'; } catch { return 'repo'; } })();
const group = () => effectiveGroup(groupChoice, tasks);
// The clock of the ages on the product board: the demo's fixed moment (its answers say "as_of"), the real clock otherwise.
const nowMs = () => {
  const at = DEMO ? Date.parse(product?.as_of ?? tasks?.as_of ?? '') : NaN;
  return Number.isFinite(at) ? at : Date.now();
};
// The jobs every view (pipeline, office, stats) shows: this repository's board, or the whole product.
const viewJobs = () => (scope() === 'product' ? scopedJobs(product) : (board.jobs || []));
const repoUrlOf = (job) => (scope() === 'product' && job?.repository ? githubUrl(job.repository) : board.repo);
// The Cross-repo tasks view: /tasks.json (the local index) next to the board. Shown only when it answers, the index is readable and
// the product has related repositories; the choice is remembered per browser when storage works.
let tasks = null, lastTasksText = '', tasksTick = 0;
let viewChoice = (() => { try { return window.localStorage.getItem(VIEW_KEY) === 'tasks' ? 'tasks' : 'board'; } catch { return 'board'; } })();
const view = () => effectiveView(viewChoice, tasks);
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
  $('scope-product').textContent = T.scopeProduct.replace('{n}', () => (productInfo()?.repositories ?? []).length);
  $('view-switch').setAttribute('aria-label', T.viewAria);
  $('view-board').textContent = T.viewBoard;
  $('view-tasks').textContent = T.viewTasks;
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
const list = (value) => (Array.isArray(value) ? value : []);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function card(job, opts = {}) {
  const openable = opts.openable !== false; // a card whose files this page cannot read has no drawer
  const readOnly = opts.source === 'related';
  const alert = job.stage === 'needs-human';
  const running = activeAgents(job).length > 0;
  const rows = roundsOf(job).map((r, i) =>
    `<div class="round"><span class="n">R${i + 1}</span>${roundChipsHtml(r)}</div>`).join('');
  const issue = Number.isInteger(job.issue) && job.issue > 0 ? job.issue : '';
  // An APPROVED origin job waits at spec-review for a pull request of another repository: nobody has to approve anything (its note says what it waits for).
  // An unapproved spec-review keeps its approve-spec hint, as `waitingFor` does.
  const repoWaiting = Array.isArray(job.repo_wait) && job.repo_wait.some((w) => w && w.state !== 'satisfied') && Boolean(job.spec_approval || job.spec_approved);
  // The product board adds what boards A and A2 show beyond the job: its task, who runs it, what it waits for, how many parts its merge unblocks.
  const x = opts.extras ?? null;
  const person = waitingForPerson(job);
  const waits = x ? x.waits : waitsOf(job, null);
  const clock = opts.now ?? Date.now();
  const waitSince = waits.map((w) => Date.parse(w.since ?? '')).filter(Number.isFinite).sort((a, b) => a - b)[0];
  const title = job.hosted ? partTitle(job, T) : job.title || job.id;
  const unblocks = x?.unblocks > 0 ? (x.unblocks === 1 ? T.unblocksPart : T.unblocksParts.replace('{n}', () => x.unblocks)) : '';
  return `<article class="card ${person ? 'alert' : ''} ${waits.length ? 'wait' : ''} ${DONE.has(job.stage) ? 'merged' : ''} ${running ? 'running' : ''}" data-id="${esc(job.id)}"${job.repository ? ` data-repo="${esc(job.repository)}" data-openable="${openable}"` : ''}>
    ${x?.task ? `<span class="req ${x.task.tone}">${esc(T.tasksWhere.replace('{task}', () => x.task.issue))}</span>` : ''}
    <div class="card-top">
      <button class="open" data-id="${esc(job.id)}" aria-label="Open ${esc(job.id)}"${openable ? '' : ' disabled'}>
        <span class="id">${esc(job.id)}${laneChip(job) ? `<span class="lane-chip">${esc(laneChip(job))}</span>` : ''}</span>
        <span class="title">${esc(title)}</span>
      </button>
      ${job.stage === 'merged' ? '<span class="done-check" aria-hidden="true"></span>' : ''}
    </div>
    ${opts.showRepo && opts.repoName && !readOnly ? `<span class="repo-chip">${esc(opts.repoName)}</span>` : ''}
    ${readOnly ? `<span class="ro-chip">${esc(T.readOnlyChip.replace('{name}', () => opts.repoName))}</span>` : ''}
    ${opts.offline ? `<span class="offline-note">${esc(T.notOnComputer)}</span>` : ''}
    ${linksHtml(job, opts.repoUrl ?? board.repo, T, opts.offline ? { named: true } : undefined)}
    ${x?.runBy ? `<span class="run-by">${esc(T.tasksRunBy.replace('{main}', () => x.runBy))}</span>` : ''}
    ${agentsHtml(job)}
    ${x?.loose ? `<span class="note">${esc(T.cardLoose)}</span>` : ''}
    ${waits.map((w) => `<span class="wait-note">${esc(T.tasksWait_waiting.replace('{target}', () => `${w.name} ${w.ref}`))}</span>`).join('')}
    ${waits.length && x?.repoWaitHint ? `<span class="note">${esc(T.hintRepoWait)}</span>` : ''}
    ${rows ? `<div class="rounds">${rows}</div>` : ''}
    ${job.note ? `<div class="note">${esc(job.note)}</div>` : ''}
    ${alert ? `<span class="hint">${job.pr ? T.hintNeedsHumanPr : T.hintNeedsHumanNoPr}</span>
      ${issue ? `<code class="cmd">/eminzo-factory rework ${esc(issue)}</code>` : ''}` : ''}
    ${job.stage === 'spec-review' && !repoWaiting ? `<span class="hint">${T.hintSpecReview}</span>
      ${issue ? `<code class="cmd">/eminzo-factory approve-spec ${esc(issue)}</code>
      <code class="cmd">/eminzo-factory revise-spec ${esc(issue)} &lt;notes&gt;</code>` : ''}` : ''}
    ${job.stage === 'awaiting-merge' ? `<span class="hint">${x?.runBy && job.hosted ? esc(T.hintAwaitingMergeHosted.replace('{repo}', () => job.hosted.name)) : T.hintAwaitingMerge}</span>` : ''}
    ${unblocks ? `<span class="chip unblocks">${esc(unblocks)}</span>` : ''}
    ${job.stage === 'needs-info' && !job.note ? `<span class="hint">${T.hintNeedsInfo}</span>` : ''}
    <div class="meta"><span class="cost-time">${costTimeHtml(job, clock, T)}</span>
      <span class="when">${waitSince !== undefined ? esc(T.tasksWaiting.replace('{time}', () => formatDuration(clock - waitSince)))
        : job.stage === 'needs-info' ? esc(T.metaUnchanged.replace('{time}', () => ago(job.updated, clock).replace(/ ago$/, '')))
        : `${job.round ? `round ${esc(job.round)}/${esc(job.max_rounds ?? 3)} · ` : ''}${ago(job.updated, clock)}`}</span></div>
  </article>`;
}

// The metrics table: values come from board.metrics (numbers and lesson text); metrics-table.js sets text only.
function renderMetrics() {
  const m = board.metrics;
  const box = $('metrics');
  box.hidden = !hasMetrics(m);
  if (box.hidden) return;
  $('metrics-title').textContent = T.metricsTitle.replace('{n}', () => m.last);
  renderMetricsTable(document, $('metrics-table'), m, T);
}

function render() {
  setLanguage();
  renderMetrics();
  renderHeader();
  if (renderTasksView()) return;
  renderGroupSwitch();
  const inProduct = scope() === 'product';
  document.body.classList.toggle('scope-product', inProduct);
  const jobs = viewJobs();
  selectedJobId = pipelineSelection(jobs);
  renderPipeline();
  $('board').classList.toggle('product-board', Boolean(inProduct && product.index?.available && jobs.length > 0));
  if (inProduct) {
    const ready = product.index?.available && jobs.length > 0;
    $('board').classList.toggle('empty-board', !ready);
    $('board').innerHTML = ready
      ? productBoardHtml({ view: product, columns: STAGE_COLUMNS, T, card: (job, opts) => card(job, { ...opts, now: nowMs() }), olderOpen, now: nowMs(), tasks, group: group(), expanded: openLanes })
      : `<div class="empty">${esc(product.index?.available ? T.productNoJobs : unavailableText(T))}</div>`;
    renderParked(jobs, '#board', true);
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
      ${list.length ? `<div class="lane">${body}</div>` : ''}</section>`;
  }).join('');
  renderParked(jobs);
}

// The header: one row for the Board and the tasks view, so its place and size never change with the view or the scope. The name is
// the main repository of the product, else the open repository, else the page name; the switches show only when they would apply.
const BRAND_DEFAULT = $('brand-name').textContent;
function renderHeader() {
  const showScope = hasProduct(product); // without product.json the scope stays this repository, so "Product" could not take effect
  const showView = hasTasksView(tasks);
  const name = brandName(productInfo(), board.repo, BRAND_DEFAULT);
  $('brand-name').textContent = name;
  $('brand').title = name === BRAND_DEFAULT ? BRAND_DEFAULT : `${name} · ${BRAND_DEFAULT}`;
  $('scope-switch').hidden = !showScope;
  $('view-switch').hidden = !showView;
  // The tasks view always spans the product, so the product button is the one that is on while it is shown.
  const inProduct = scope() === 'product' || view() === 'tasks';
  $('scope-repo').setAttribute('aria-pressed', String(!inProduct));
  $('scope-product').setAttribute('aria-pressed', String(inProduct));
  const shown = view() === 'tasks';
  $('view-board').setAttribute('aria-pressed', String(!shown));
  $('view-tasks').setAttribute('aria-pressed', String(shown));
}

// "Group rows by": only the product board has rows to group, and by task only when the tasks answered.
function renderGroupSwitch() {
  const bar = $('board-bar');
  bar.hidden = !(scope() === 'product' && product.index?.available);
  $('parked-product').hidden = true;
  if (bar.hidden) return;
  $('group-switch').hidden = !tasks?.tasks?.length;
  $('group-label').hidden = $('group-switch').hidden;
  $('group-label').textContent = T.groupLabel;
  $('group-switch').setAttribute('aria-label', T.groupAria);
  $('group-repo').textContent = T.groupRepo;
  $('group-task').textContent = T.groupTask;
  $('group-repo').setAttribute('aria-pressed', String(group() === 'repo'));
  $('group-task').setAttribute('aria-pressed', String(group() === 'task'));
}

// The second view replaces the board, the office and the pipeline; the header above it stays. Returns true when it is shown.
function renderTasksView() {
  const shown = view() === 'tasks';
  document.body.classList.toggle('view-tasks', shown);
  $('tasks-view').hidden = !shown;
  if (!shown) return false;
  $('tasks-view').innerHTML = tasksViewHtml({ view: tasks, T });
  $('parked').hidden = true;
  $('parked-product').hidden = true;
  $('board-bar').hidden = true;
  return true;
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

// The orange pill counts each kind of thing that waits for a person apart; its link goes to the first lane that has one. The
// product board shows it in the bar above the rows (the header has no room for it beside the switches), the other views in the header.
function renderParked(jobs, href, inBar = false) {
  const { human, info, merge } = parkedCounts(jobs);
  const lane = human ? 'needs-human' : info ? 'needs-info' : 'awaiting-merge';
  const text = [human && T.parkedHuman.replace('{n}', human).replace('{s}', human === 1 ? 's' : ''), info && T.parkedInfo.replace('{n}', info),
    merge && T.parkedMerge.replace('{n}', merge).replace('{s}', merge === 1 ? '' : 's')].filter(Boolean).join(' · ');
  for (const [node, mine] of [[$('parked'), !inBar], [$('parked-product'), inBar]]) {
    node.hidden = !(mine && text);
    if (!mine) continue;
    node.href = href || `#col-${lane}`;
    node.textContent = text;
    node.title = text; // the one-row header may cut it with an ellipsis
  }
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
      renderOffice();
      cache.clear(); // hits are dropped on every board change, whichever view reads them
      if (openJob) openDrawer(openJob, openFile, openRepo);
    }
    setStatus(T.statusLiveShort, liveText());
    retryMissing().catch(() => {});
    pollProduct().catch(() => {});
    pollTasks().catch(() => {});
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
    const res = await fetch(BASE + PRODUCT_FILE, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text !== lastProductText) {
      product = JSON.parse(text);
      lastProductText = text;
      rerender();
      if (openRepo && openJob) openDrawer(openJob, openFile, openRepo);
    }
  } catch {
    if (product) { product = null; lastProductText = ''; rerender(); }
  }
}

// The tasks are read every poll while the view is shown, and now and then otherwise (to know whether the toggle applies). In the demo
// they come from demo/tasks.json. An engine or desktop without the route answers 404: the toggle stays hidden.
async function pollTasks() {
  const due = viewChoice === 'tasks' || scopeChoice === 'product' || tasksTick % 15 === 0;
  tasksTick += 1;
  if (!due) return;
  try {
    const res = await fetch(BASE + TASKS_FILE, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text !== lastTasksText) {
      tasks = JSON.parse(text);
      lastTasksText = text;
      rerender();
    }
  } catch {
    if (tasks) { tasks = null; lastTasksText = ''; rerender(); }
  }
}

function rerender() {
  render();
  renderStats();
  renderOffice();
}

function chooseScope(next) {
  scopeChoice = next;
  try { window.localStorage.setItem(SCOPE_KEY, next); } catch { /* storage unavailable: keep the choice for this visit */ }
  rerender();
}

function storeView(next) {
  viewChoice = next;
  try { window.localStorage.setItem(VIEW_KEY, next); } catch { /* storage unavailable: keep the choice for this visit */ }
}

function chooseView(next) {
  storeView(next);
  rerender();
  pollTasks().catch(() => {});
}

// --- drawer -----------------------------------------------------------------

function filesOf(job) {
  // Allowlisted Markdown artifacts: issue.md, intake.md, spec.md, plan.md, build.md (and round-N/build.md of finished rounds), checks.md, reviews, decision.md, and merge-checks.md.
  return artifactFiles(job);
}

function escapeHTML(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

// The select of the pipeline offers the cross-repo tasks first in the Product scope (one row of stages per repository); a single job
// (a part or a loose job) stays as it was: its own seven stages. The value of a task is `task:<issue>`, never a job id.
const pipelineChoices = () => (scope() === 'product' ? crossChoices(tasks) : []);
let pipelineTouched = false; // the person picked something in the select: stop defaulting to the first cross-repo task
function pipelineSelection(jobs) {
  const choices = pipelineChoices();
  if (!pipelineTouched && choices.length) return choices[0].value;
  if (choices.some((c) => c.value === selectedJobId) || jobs.some((j) => j.id === selectedJobId)) return selectedJobId;
  return choices[0]?.value ?? pickJobId(jobs, selectedJobId);
}

function renderPipeline() {
  const jobs = viewJobs();
  const selectedJob = jobs.find((job) => job.id === selectedJobId);
  const choices = pipelineChoices();
  const cross = choices.some((c) => c.value === selectedJobId) ? crossPipelineHtml({ tasks, value: selectedJobId, T }) : null;
  const heading = $('pipeline').querySelector('h2');
  heading.dataset.base ??= heading.textContent;
  heading.textContent = cross ? T.pipelineCrossTitle : heading.dataset.base;
  $('pipeline-job-label').textContent = cross ? T.pipelineCrossTask : T.pipelineJob;
  $('pipeline-job').setAttribute('aria-label', cross ? T.pipelineCrossTask : T.pipelineJob);
  $('pipeline-canvas').setAttribute('aria-label', T.pipelineStages);
  const jobSelect = $('pipeline-job');
  const jobOptions = jobsNewestFirst(jobs).map((job) => `<option value="${escapeHTML(job.id)}">${escapeHTML(job.title || job.id || 'Job')}</option>`).join('');
  jobSelect.innerHTML = choices.length
    ? `<optgroup label="${escapeHTML(T.pipelineCrossTask)}">${choices.map((c) => `<option value="${escapeHTML(c.value)}">${escapeHTML(c.label)}</option>`).join('')}</optgroup><optgroup label="${escapeHTML(T.pipelineJob)}">${jobOptions}</optgroup>`
    : jobOptions;
  jobSelect.disabled = jobs.length === 0 && !choices.length;
  if (selectedJob || cross) jobSelect.value = cross ? selectedJobId : selectedJob.id;
  $('pipeline').classList.toggle('is-cross', Boolean(cross));
  $('pipeline-canvas').classList.toggle('xp', Boolean(cross));
  $('pipeline-task-header').classList.toggle('xp-head', Boolean(cross));
  $('pipeline-inspector').hidden = Boolean(cross);
  if (cross) {
    $('pipeline').classList.remove('is-empty');
    $('pipeline-task-header').hidden = false;
    $('pipeline-task-header').innerHTML = cross.header;
    $('pipeline-canvas').hidden = false;
    $('pipeline-canvas').innerHTML = cross.rows;
    return;
  }
  const stageLabel = (stage) => T[`stage${stage.key[0].toUpperCase()}${stage.key.slice(1)}`] || stage.label;
  const stateLabel = (state) => T[`pipeline${state[0].toUpperCase()}${state.slice(1)}`] || state;
  const taskHeader = $('pipeline-task-header');
  const stage = CANVAS_STAGES.some((s) => s.key === selectedStage) ? selectedStage : 'intake';
  const pipelinePanel = $('pipeline');
  const pipelineCanvas = $('pipeline-canvas');
  const inspector = $('pipeline-inspector');
  pipelinePanel.classList.toggle('is-empty', !selectedJob);
  taskHeader.hidden = !selectedJob;
  pipelineCanvas.hidden = !selectedJob;
  inspector.classList.toggle('pipeline-empty', !selectedJob);
  pipelineCanvas.innerHTML = stageCardsHtml(selectedJob, stage, T);
  if (!selectedJob) {
    taskHeader.innerHTML = `<h3 class="pipeline-task-title">${escapeHTML(T.pipelineNoJobs)}</h3>`;
    inspector.innerHTML = `<p class="pipeline-missing">${escapeHTML(T.pipelineNoJobs)}</p>`;
    return;
  }
  const details = stageDetails(selectedJob, stage, undefined, T);
  const localizedStatus = stateLabel(details.status.toLowerCase());
  const localizedProgress = details.progress.replace(/ stages$/, ` ${T.pipelineStagesSuffix}`).replace('Not available', T.pipelineUnavailable);
  const stageValueKey = `pipelineStage${details.stage.split('-').map((part) => part[0].toUpperCase() + part.slice(1)).join('')}`;
  const stageValue = T[stageValueKey] || details.stage;
  taskHeader.innerHTML = taskHeaderHtml(selectedJob, { repo: repoUrlOf(selectedJob), text: T });
  const fields = [[T.pipelineIssue, details.issue], [T.pipelineStage, stageValue], [T.pipelineStatus, localizedStatus], [T.pipelineProgress, localizedProgress],
    [T.pipelineTitle, details.title], [T.pipelineProvider, details.provider], [T.pipelineDuration, taskDuration(selectedJob)], [T.pipelineCost, details.cost], ...(details.agentCost ? [[T.pipelineAgentCost, details.agentCost]] : []), ...(details.builderTime ? [[T.pipelineBuilderTime, details.builderTime]] : []), [T.pipelineAgent, details.agent], [T.pipelineRound, details.round],
    [T.pipelineReviewers, details.reviewers], [T.pipelineBranch, details.branch], [T.pipelinePr, details.pr], [T.pipelineNote, details.note]]
    .map(([label, value]) => [label, value === 'Not available' ? T.pipelineUnavailable : value]);
  const links = githubLinks(selectedJob, repoUrlOf(selectedJob));
  const files = filesOf(selectedJob);
  const branch = branchLink(selectedJob, repoUrlOf(selectedJob));
  inspector.dataset.jobId = selectedJob.id;
  const selectedStageDef = CANVAS_STAGES.find((stage) => stage.key === details.key) || CANVAS_STAGES[0];
  inspector.innerHTML = `<h3>${escapeHTML(T.pipelineJobDetails)} · ${escapeHTML(stageLabel(selectedStageDef))}</h3>
    <dl class="pipeline-fields">${fields.map(([label, value]) => `<div class="pipeline-field"><dt>${escapeHTML(label)}</dt><dd class="${value === T.pipelineUnavailable ? 'pipeline-missing' : ''}">${label === T.pipelineBranch && branch ? `<a href="${escapeHTML(branch.href)}" target="_blank" rel="noopener">${escapeHTML(branch.label)}</a>` : escapeHTML(value)}</dd></div>`).join('')}</dl>
    <div class="pipeline-links">${links.length ? links.map((link) => `<a href="${escapeHTML(link.href)}" target="_blank" rel="noopener">${escapeHTML(link.label)}</a>`).join('') : `<span class="pipeline-missing">${escapeHTML(T.pipelineGithubUnavailable)}</span>`}</div>
    <div class="pipeline-artifacts" aria-label="${escapeHTML(T.pipelineArtifacts)}">${files.map((artifact) => `<button type="button" class="pipeline-artifact" data-artifact="${escapeHTML(artifact)}" disabled aria-disabled="true"><span>${escapeHTML(artifact)}</span> <span class="artifact-status">${escapeHTML(T.pipelineChecking)}</span></button>`).join('')}</div>`;
  updatePipelineArtifacts(selectedJob, files);
}

async function updatePipelineArtifacts(job, files) {
  const results = await Promise.all(files.map((file) => load(job, file)));
  const inspector = $('pipeline-inspector');
  if (selectedJobId !== job.id || inspector.dataset.jobId !== job.id) return;
  inspector.querySelectorAll('[data-artifact]').forEach((button) => {
    const index = files.indexOf(button.dataset.artifact);
    const available = index >= 0 && results[index] !== null;
    button.disabled = !available;
    button.setAttribute('aria-disabled', String(!available));
    button.querySelector('.artifact-status').textContent = available ? T.pipelineAvailable : T.pipelineNotWritten;
    button.classList.toggle('pipeline-missing', !available);
  });
}

bindPipelineControls({
  jobSelect: $('pipeline-job'), canvas: $('pipeline-canvas'),
  getSelection: () => ({ jobId: selectedJobId, stage: selectedStage }),
  setSelection: ({ jobId, stage }) => { if (jobId !== selectedJobId) pipelineTouched = true; selectedJobId = jobId; selectedStage = stage; },
  render: renderPipeline,
});
$('pipeline-inspector').addEventListener('click', (event) => {
  const button = event.target.closest('[data-artifact]');
  if (!button || !selectedJobId) return;
  const selectedJob = (board.jobs || []).find((job) => job.id === selectedJobId);
  if (selectedJob && artifactFiles(selectedJob).includes(button.dataset.artifact)) openDrawer(selectedJob.id, button.dataset.artifact);
});

// `repo` is set for a job of a related repository: its files are read from that checkout through /related/..., never from this folder.
async function load(job, file, repo = null) {
  if (!isSafeJobId(job?.id)) return null;
  if (repo) return relatedFiles(job).includes(file) ? cache.load(`related/${repo}/${job.id}/${file}`, relatedFileUrl(BASE, job, file)) : null;
  if (!filesOf(job).includes(file)) return null;
  const key = `${job.id}/${file}`;
  return cache.load(key, `${BASE}jobs/${encodeURIComponent(job.id)}/${file}`);
}

// A stage writes its files while board.json stays the same: look again for the files the open drawer or the selected job's
// inspector marked as not written (a few small reads of the open job, only while one is missing).
let retrying = false;
async function retryMissing() {
  if (retrying || document.hidden) return;
  const find = (id) => (board.jobs || []).find((j) => j.id === id);
  const missingButtons = openJob ? [...$('files').querySelectorAll('.file.missing')] : [];
  const drawerJob = missingButtons.length ? resolveDrawer(openRepo, openJob)?.job ?? null : null;
  const inspectorJob = $('pipeline-inspector').querySelector('.pipeline-artifact.pipeline-missing') ? find(selectedJobId) : null;
  if (!drawerJob && !inspectorJob) return;
  retrying = true;
  try {
    if (drawerJob) {
      const urlOf = (f) => (openRepo ? relatedFileUrl(BASE, drawerJob, f) : `${BASE}jobs/${encodeURIComponent(drawerJob.id)}/${f}`);
      const allowed = openRepo ? relatedFiles(drawerJob) : filesOf(drawerJob);
      const found = await newlyWritten(drawerJob, missingButtons.map((b) => b.dataset.file).filter((f) => allowed.includes(f)), cache, urlOf);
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
    const inspectorDue = inspectorJob && !FINAL_STAGES.has(inspectorJob.stage)
      && [...$('pipeline-inspector').querySelectorAll('.pipeline-artifact.pipeline-missing')].filter((b) => cache.due(`${inspectorJob.id}/${b.dataset.artifact}`)).length > 0;
    if (inspectorDue && selectedJobId === inspectorJob.id) await updatePipelineArtifacts(inspectorJob, filesOf(inspectorJob));
  } finally { retrying = false; }
}

let returnFocus = null;
let guideReturnFocus = null;

// The repositories of the product (from product.json, or from tasks.json when only that answered).
const productInfo = () => product?.product ?? tasks?.product ?? null;

// The job a drawer shows and where its files come from: `own` (this repository's job), `hosted` (a part this factory builds in a
// related repository without a factory: its files are in this factory folder, whatever repository the index files it under) or
// `related` (a job of a related repository with its own factory, read only from its checkout). `repository` is the repository the job
// changes (null: any job of board.json); `id` is always the RAW job id, never the `name~id` of the flat views.
function resolveDrawer(repository, id) {
  const info = productInfo();
  const wanted = typeof repository === 'string' ? repository.toLowerCase() : null;
  const mine = (board.jobs || []).find((j) => j.id === id && (!wanted
    || (j.hosted ? String(j.hosted.repo).toLowerCase() === wanted : !info?.main || wanted === info.main)));
  if (mine) return { job: mine, kind: mine.hosted ? 'hosted' : 'own', repo: null };
  const other = (product?.jobs || []).find((j) => j.id === id && j.repository === wanted);
  return other && jobSource(other, { product: info }) === 'related' ? { job: other, kind: 'related', repo: wanted } : null;
}

function drawerCtx(job, kind) {
  const info = productInfo();
  const repository = kind === 'hosted' ? String(job.hosted.repo).toLowerCase() : job.repository;
  return { main: info?.main, repositories: info?.repositories ?? [], ...(taskOf(tasks, repository, job.id) ?? {}) };
}

function setStrip(id, strip) {
  const node = $(id);
  node.hidden = !strip;
  node.className = strip ? `strip ${strip.tone}` : 'strip';
  node.innerHTML = strip ? strip.html : '';
}

async function openDrawer(id, file, repo = null) {
  const found = resolveDrawer(repo, id);
  if (!found) return closeDrawer();
  const { job, kind } = found;
  const opening = !$('drawer').classList.contains('open');
  if (opening) returnFocus = document.activeElement;
  openJob = id;
  openRepo = found.repo;
  const ctx = drawerCtx(job, kind);
  $('d-id').textContent = drawerIdLine(job, kind, ctx, T);
  $('d-title').textContent = drawerTitle(job, kind, T);   // textContent: the part's title is plain text
  $('d-links').innerHTML = drawerLinksHtml(job, kind, board.repo, T);
  const strips = drawerStrips(job, kind, ctx, T);
  setStrip('d-source', strips.source);
  setStrip('d-merge', strips.merge);
  if (kind === 'own') $('d-summary').innerHTML = card(job);
  else $('d-summary').innerHTML = drawerSummaryHtml(job, kind, ctx, T);
  let files;
  let texts;
  if (kind === 'related') {
    // Only the files that exist (the route serves the .md files directly in the job folder); build.md shows dashed while it is written.
    const names = relatedFiles(job);
    const read = await Promise.all(names.map((f) => load(job, f, found.repo)));
    if (openJob !== id) return;
    const tabs = relatedTabs(job, (f) => read[names.indexOf(f)] !== null);
    files = tabs.map((t) => t.file);
    texts = tabs.map((t) => (t.missing ? null : read[names.indexOf(t.file)]));
  } else {
    files = filesOf(job);
    texts = await Promise.all(files.map(f => load(job, f)));
    if (openJob !== id) return;
  }
  const existing = files.filter((f, i) => texts[i] !== null);
  // The boards open a hosted part on issue.md (its script-written lines) and a read-only job on spec.md; an own job on its newest file.
  const first = kind === 'hosted' ? 'issue.md' : kind === 'related' ? 'spec.md' : null;
  openFile = file && files.includes(file) ? file : first && existing.includes(first) ? first : existing[existing.length - 1] || files[0];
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
  openJob = openFile = openRepo = null;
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

$('view-board').addEventListener('click', () => chooseView('board'));
$('view-tasks').addEventListener('click', () => chooseView('tasks'));
$('scope-repo').addEventListener('click', () => {
  // "This repository" has no cross-repo tasks: leave that view too, in the same render, so the product board never flashes
  if (view() === 'tasks') storeView('board');
  chooseScope('repo');
});
function chooseGroup(next) {
  groupChoice = next;
  try { window.localStorage.setItem(GROUP_KEY, next); } catch { /* storage unavailable: keep the choice for this visit */ }
  rerender();
}
$('group-repo').addEventListener('click', () => chooseGroup('repo'));
$('group-task').addEventListener('click', () => chooseGroup('task'));
$('scope-product').addEventListener('click', () => chooseScope('product'));

// The tasks view: a part row or "View job" button that opens the drawer of that job.
// Contract for the drawer: `openPartDrawer(repository, job)` receives the repository the part changes and the RAW job id (never the
// `repo~id` form of the product board). It opens a job this factory runs (the main repository's own, and the hosted parts it builds
// for a related repository) from board.json, and a job of a related repository with its own factory, read only, from that checkout.
// Anything else (a repository with no checkout on this computer) does not open.
function openPartDrawer(repository, job) {
  const found = resolveDrawer(repository, job);
  if (found) openDrawer(found.job.id, undefined, found.repo);
}
$('tasks-view').addEventListener('click', (e) => {
  if (e.target.closest('a')) return;   // PR, issue and banner links
  const open = e.target.closest('[data-open-job], .grid.part[data-job]:not([data-openable="false"])');
  if (open) openPartDrawer(open.dataset.repo, open.dataset.job);
});
$('tasks-view').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const row = e.target.closest('.grid.part[data-job]:not([data-openable="false"])');
  if (!row || e.target !== row) return;
  e.preventDefault();
  openPartDrawer(row.dataset.repo, row.dataset.job);
});
$('board').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const head = e.target.closest('h2[role="button"]');
  if (head) { e.preventDefault(); head.click(); }
});
$('board').addEventListener('click', e => {
  if (e.target.closest('a')) return;   // issue and PR links open GitHub
  const lane = e.target.closest('[data-expand]');
  if (lane && !e.target.closest('.pcell')) {   // a history lane of the product board: open or shut it
    const key = lane.dataset.expand;
    if (openLanes.has(key)) openLanes.delete(key); else openLanes.add(key);
    render();
    return;
  }
  const c = e.target.closest('.card, .row');
  if (!c || c.dataset.openable === 'false') return;   // a job whose files are not on this computer has no drawer
  if (c.dataset.repo) openPartDrawer(c.dataset.repo, c.dataset.id);   // product scope: the repository says where the files are
  else openDrawer(c.dataset.id);
});
// toggle does not bubble, so listen in the capture phase; keeps "+N older" open across polls.
$('board').addEventListener('toggle', e => {
  if (e.target.matches?.('details.older')) olderOpen = e.target.open;
}, true);
$('files').addEventListener('click', e => {
  const f = e.target.closest('.file');
  if (f) openDrawer(openJob, f.dataset.file, openRepo);
});
$('files').addEventListener('keydown', async e => {   // arrow keys move between tabs
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const tabs = [...$('files').querySelectorAll('.file')];
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].dataset.file;
  await openDrawer(openJob, next, openRepo);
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
  if (e.key !== 'Escape') return;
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
      // The lines the factory's scripts write (Origin, Hosted, Checks) are shown apart from the text of the file.
      out.push(`<p${/^(Origin|Hosted|Checks): /.test(buf[0]) ? ' class="scriptline"' : ''}>${inline(buf.join(' '))}</p>`);
    }
  }
  return out.join('\n');
}

// ---- header stats and the pixel-art Agent Office --------------------------------------
// Board data only reaches the canvas through fillText and the hotspots through
// setAttribute; nothing here is interpolated into markup.
function renderStats() {
  const s = headerStats(viewJobs());
  // In the product scope the agents are the ones running on this machine (the index answers with them): no limit, every repository. Without that answer the tile is hidden, never a zero.
  const inProduct = scope() === 'product';
  const machine = tasks?.machine && Number.isInteger(tasks.machine.agents_total) ? tasks.machine : null;
  if (inProduct && machine) s.agents = machine.agents_total;
  $('stat-agents').hidden = inProduct && !machine;
  const waiting = inProduct ? viewJobs().filter((j) => waitsOf(j, null).length).length : 0;
  $('stat-waiting').hidden = !waiting;
  const costParts = costStatParts(s.cost, s.cost_unavailable, T);
  const tiles = { 'stat-jobs': [s.total, T.statJobs], 'stat-running': [s.running, T.statRunning],
    'stat-agents': [s.agents, T.statAgents], 'stat-waiting': [waiting, T.statWaiting], 'stat-cost': [costParts ? costParts.amount : s.cost_unavailable ? formatCost(s.cost, s.cost_unavailable, T) : formatCost(s.cost, s.cost_unavailable), T.statCost] };
  for (const [id, [value, label]] of Object.entries(tiles)) {
    const tile = $(id);
    tile.querySelector('.v').textContent = loaded ? String(value) : '–';
    tile.querySelector('.l').textContent = label;
    // When the label is hidden to make room, the tile still says what the number is.
    tile.setAttribute('role', 'group');
    tile.title = label;
    tile.setAttribute('aria-label', `${loaded ? String(value) : '–'} ${label}`);
  }
  const byRepo = machine ? list(machine.by_repository).map((r) => `${String(r.repository).split('/').pop()} ${list(r.agents).length}`).join(' · ') : '';
  if (inProduct && machine) $('stat-agents').title = `${T.statAgentsTitle}${byRepo ? `: ${byRepo}` : ''}`;
  const costTile = $('stat-cost');
  if (loaded && costParts) {
    // Keep the amount in the value and put the short suffix on the narrower label line.
    costTile.querySelector('.v').textContent = costParts.amount;
    costTile.querySelector('.l').textContent = `${T.statCost} · ${costParts.short}`;
    costTile.setAttribute('title', costParts.title);
    costTile.setAttribute('aria-label', costParts.label);
  }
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

const officeView = createOffice({
  stage: $('office-stage'), canvas: $('office-canvas'), hits: $('office-hits'),
  live: $('office-live'), status: $('office-status'),
  openJob: (id) => {
    if (scope() !== 'product') return openDrawer(id);
    const job = viewJobs().find((j) => j.id === id);
    if (job && jobSource(job, product)) openPartDrawer(job.repository, rawIdOf(job));
  },
});
function renderOffice() { officeView.update(viewJobs()); }
renderStats();
renderOffice();

$('theme-toggle').addEventListener('click', () => {
  window.factoryTheme?.set(window.factoryTheme.current() === 'light' ? 'navy' : 'light');
  syncToggle();
});
syncToggle();
$('demo').hidden = !DEMO;
poll();
setInterval(poll, 2000);
