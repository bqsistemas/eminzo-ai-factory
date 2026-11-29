// The Board view in Product scope as design boards A and A2 draw it: the data a card and a row head need (task label, waits,
// "unblocks N parts", who waits for a person, capacity) and the grid markup. Pure helpers of factory/product-scope.js.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { STAGE_COLUMNS, activeAgents } from '../factory/activity.js';
import {
  GROUP_KEY, cardExtras, effectiveGroup, groupedRows, parkedCounts, productBoardHtml, rowHead, taskLabelOf, unblocksOf, waitsOf, waitingForPerson,
} from '../factory/product-scope.js';
import { bubbleText, describeOffice, officeState } from '../factory/office.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const source = dashboardSource();
const i18n = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const T = i18n.en;

const repo = (name, extra = {}) => ({ repo: `tienda/${name}`, name, role: 'related', description: null, checkout: 'ok', factory: 'installed', ...extra });
const job = (repository, id, stage, extra = {}) => ({ repository, id, title: `T ${id}`, stage, issue: 1, round: 1, started: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z', ...extra });
const hosted = (id, stage, extra = {}) => job('tienda/docs', id, stage, { issue: 312, executed_by: 'tienda/tienda-web', hosted: { repo: 'tienda/docs', name: 'docs' }, ...extra });
const wait = (extra = {}) => ({ repo: 'tienda/pagos-api', issue: 74, state: 'waiting', since: '2026-01-01T00:00:00.000Z', ...extra });
const product = { main: 'tienda/tienda-web', repositories: [repo('tienda-web', { role: 'main' }), repo('pagos-api'), repo('docs', { factory: 'not-installed' })] };
const view = (jobs) => ({ schema: 1, product, index: { available: true }, jobs });
const part = (repository, jobId, extra = {}) => ({ repository, job: jobId, stage: 'spec', waits: [], ...extra });
const tasks = {
  product,
  tasks: [
    { origin: { repo: 'tienda/tienda-web', issue: 312, title: 'Detalle' }, status: 'open', parts: [
      part('tienda/pagos-api', '074-a', { issue: 74, stage: 'awaiting-merge', pr: 76 }),
      part('tienda/tienda-web', '312-a', { issue: 312, waits: [wait()] }),
      part('tienda/docs', '312-hosted-docs', { hosted: true, waits: [wait()] }),
    ], inbox: [{ kind: 'merge', repository: 'tienda/pagos-api', job: '074-a', unblocks: 2 }] },
    { origin: { repo: 'tienda/tienda-web', issue: 318, title: 'Comprobante' }, status: 'open', parts: [
      part('tienda/tienda-web', '318-a', { issue: 318, stage: 'review' }), part('tienda/docs', '318-hosted-docs', { hosted: true, stage: 'build' }),
    ], inbox: [] },
  ],
  loose_jobs: [part('tienda/tienda-web', '320-a', { issue: 320, stage: 'gate' })],
  capacity: [{ repo: 'tienda/tienda-web', limit: 3, active: 3, hosted: 1 }, { repo: 'tienda/pagos-api', limit: 3, active: 1, hosted: 0 }],
};

describe('the task label of a card', () => {
  test('the number of the cross-repo task the job is a part of, one of two tones by the order of the tasks', () => {
    assert.deepEqual(taskLabelOf(tasks, job('tienda/tienda-web', '312-a', 'spec')), { issue: 312, tone: 'a' });
    assert.deepEqual(taskLabelOf(tasks, job('tienda/tienda-web', '318-a', 'review')), { issue: 318, tone: 'b' });
    assert.deepEqual(taskLabelOf(tasks, hosted('318-hosted-docs', 'build')), { issue: 318, tone: 'b' });
  });
  test('a loose job, a job of another repository with the same id and a missing answer have none', () => {
    assert.equal(taskLabelOf(tasks, job('tienda/tienda-web', '320-a', 'gate')), null);
    assert.equal(taskLabelOf(tasks, job('tienda/pagos-api', '312-a', 'spec')), null, 'same id, other repository');
    assert.equal(taskLabelOf(null, job('tienda/tienda-web', '312-a', 'spec')), null);
  });
  test('a scoped job is found by its raw id', () => {
    assert.deepEqual(taskLabelOf(tasks, { ...job('tienda/pagos-api', 'pagos-api~074-a', 'build'), raw_id: '074-a' }), { issue: 312, tone: 'a' });
  });
});

describe('what a card waits for', () => {
  test('the other repositories it waits on, by name and issue; a satisfied wait is not shown', () => {
    const waits = waitsOf(job('tienda/tienda-web', '312-a', 'spec', { repo_wait: [wait(), wait({ repo: 'tienda/docs', issue: 5, state: 'satisfied' })] }), view([]));
    assert.deepEqual(waits, [{ name: 'pagos-api', ref: '#74', since: '2026-01-01T00:00:00.000Z' }]);
    assert.deepEqual(waitsOf(job('tienda/tienda-web', 'x', 'spec'), view([])), []);
    assert.deepEqual(waitsOf(job('tienda/tienda-web', 'x', 'spec', { repo_wait: [{ repo: 'tienda/pagos-api', job: '074-a', state: 'waiting' }] }), view([])), [{ name: 'pagos-api', ref: '074-a', since: null }]);
  });

  test('a person has to act in needs-info, awaiting-merge, needs-human and an unapproved spec review', () => {
    for (const stage of ['needs-info', 'awaiting-merge', 'needs-human']) assert.equal(waitingForPerson(job('a/b', 'x', stage)), true, stage);
    assert.equal(waitingForPerson(job('a/b', 'x', 'spec-review', { spec_approved: false })), true);
    assert.equal(waitingForPerson(job('a/b', 'x', 'spec-review', { spec_approved: true })), false);
    assert.equal(waitingForPerson(job('a/b', 'x', 'spec-review', { spec_approved: true, repo_wait: [wait()] })), false);
    for (const stage of ['spec', 'build', 'review', 'merged']) assert.equal(waitingForPerson(job('a/b', 'x', stage)), false, stage);
  });

  test('"unblocks N parts": the parts of other repositories that wait for this job; none for a hosted PR', () => {
    assert.equal(unblocksOf(tasks, job('tienda/pagos-api', '074-a', 'awaiting-merge', { issue: 74 })), 2);
    assert.equal(unblocksOf(tasks, hosted('318-hosted-docs', 'awaiting-merge')), 0);
    assert.equal(unblocksOf(tasks, job('tienda/tienda-web', '318-a', 'awaiting-merge', { issue: 318 })), 0);
    assert.equal(unblocksOf(null, job('tienda/pagos-api', '074-a', 'awaiting-merge', { issue: 74 })), 0);
  });

  test('without the inbox, the count comes from the waits of the parts', () => {
    const bare = { ...tasks, tasks: [{ ...tasks.tasks[0], inbox: [] }] };
    assert.equal(unblocksOf(bare, job('tienda/pagos-api', '074-a', 'awaiting-merge', { issue: 74 })), 2);
  });

  test('cardExtras gathers them for the card', () => {
    const v = view([]);
    const x = cardExtras(hosted('312-hosted-docs', 'spec', { repo_wait: [wait()] }), v, tasks);
    assert.deepEqual(x.task, { issue: 312, tone: 'a' });
    assert.deepEqual(x.waits, [{ name: 'pagos-api', ref: '#74', since: '2026-01-01T00:00:00.000Z' }]);
    assert.equal(x.runBy, 'tienda-web');
    assert.equal(x.person, false);
    assert.equal(x.unblocks, 0);
    const merge = cardExtras(job('tienda/pagos-api', '074-a', 'awaiting-merge', { issue: 74 }), v, tasks);
    assert.equal(merge.unblocks, 2);
    assert.equal(merge.person, true);
    assert.equal(cardExtras(job('tienda/tienda-web', '320-a', 'gate'), v, tasks).task, null);
  });
});

describe('the head of a row', () => {
  const jobs = [
    job('tienda/tienda-web', '312-a', 'spec'), job('tienda/tienda-web', '320-a', 'gate'), job('tienda/tienda-web', '318-a', 'review'),
    job('tienda/pagos-api', '074-a', 'build'), hosted('312-hosted-docs', 'spec', { repo_wait: [wait()] }), hosted('318-hosted-docs', 'build'),
  ];
  const heads = Object.fromEntries(['tienda-web', 'pagos-api', 'docs'].map((n) => [n, rowHead(product.repositories.find((r) => r.name === n), jobs, view(jobs), tasks)]));

  test('the role chip: main, factory active, no factory', () => {
    assert.equal(heads['tienda-web'].role, 'main');
    assert.equal(heads['pagos-api'].role, 'factory');
    assert.equal(heads.docs.role, 'none');
  });

  test('the slots in use out of the limit, and how many are hosted parts; a repository without a factory says who runs its parts', () => {
    assert.deepEqual(heads['tienda-web'].slots, { active: 3, limit: 3, hosted: 1, names: ['docs'] });
    assert.deepEqual(heads['pagos-api'].slots, { active: 1, limit: 3, hosted: 0, names: [] });
    assert.equal(heads.docs.slots, null);
    assert.deepEqual(heads.docs.parts, { n: 2, main: 'tienda-web' });
    assert.equal(heads['tienda-web'].parts, null);
  });

  test('how many jobs of the row wait for a person', () => {
    const waiting = [job('tienda/pagos-api', 'a', 'needs-info'), job('tienda/pagos-api', 'b', 'awaiting-merge'), job('tienda/pagos-api', 'c', 'build')];
    assert.equal(rowHead(product.repositories[1], waiting, view(waiting), tasks).person, 2);
    assert.equal(heads['pagos-api'].person, 0);
  });

  test('no capacity answer, no slots; no active job, no slots text', () => {
    assert.equal(rowHead(product.repositories[0], jobs, view(jobs), null).slots, null);
    const idle = { ...tasks, capacity: [{ repo: 'tienda/tienda-web', limit: 3, active: 0, hosted: 0 }] };
    assert.equal(rowHead(product.repositories[0], jobs, view(jobs), idle).slots, null);
  });
});

describe('the rows, by repository or by task', () => {
  const jobs = [
    job('tienda/tienda-web', '312-a', 'spec'), job('tienda/pagos-api', '074-a', 'build'), hosted('312-hosted-docs', 'spec'),
    job('tienda/tienda-web', '318-a', 'review'), hosted('318-hosted-docs', 'build'), job('tienda/tienda-web', '320-a', 'gate'),
  ];
  test('by repository: one per repository, in the order of the product', () => {
    const rows = groupedRows(view(jobs), STAGE_COLUMNS, tasks, 'repo');
    assert.deepEqual(rows.map((r) => r.key), ['tienda/tienda-web', 'tienda/pagos-api', 'tienda/docs']);
    assert.equal(rows[0].lanes.spec.length, 1);
  });
  test('by task: one per cross-repo task, then the loose jobs', () => {
    const rows = groupedRows(view(jobs), STAGE_COLUMNS, tasks, 'task');
    assert.deepEqual(rows.map((r) => r.key), ['task:312', 'task:318', 'loose']);
    assert.deepEqual(rows[0].task, { issue: 312, title: 'Detalle', repos: 3 });
    assert.deepEqual(rows[0].lanes.spec.map((j) => j.id), ['312-a', '312-hosted-docs']);
    assert.deepEqual(rows[1].lanes.build.map((j) => j.id), ['318-hosted-docs']);
    assert.deepEqual(rows[2].lanes.gate.map((j) => j.id), ['320-a']);
    assert.equal(rows[2].task, null);
  });
  test('by task without the answer, or with no loose job, falls back sensibly', () => {
    assert.deepEqual(groupedRows(view(jobs), STAGE_COLUMNS, null, 'task').map((r) => r.key), ['tienda/tienda-web', 'tienda/pagos-api', 'tienda/docs']);
    const none = groupedRows(view(jobs.filter((j) => j.id !== '320-a')), STAGE_COLUMNS, tasks, 'task');
    assert.deepEqual(none.map((r) => r.key), ['task:312', 'task:318']);
  });
  test('the choice is remembered under its own key and only "task" is accepted', () => {
    assert.equal(typeof GROUP_KEY, 'string');
    assert.equal(effectiveGroup('task', tasks), 'task');
    assert.equal(effectiveGroup('task', null), 'repo');
    assert.equal(effectiveGroup('<x>', tasks), 'repo');
    assert.equal(effectiveGroup(null, tasks), 'repo');
  });
});

describe('the orange pill counts each kind apart', () => {
  test('needs a human, waiting for info and PRs to merge', () => {
    const list = [job('a/b', '1', 'needs-human'), job('a/b', '2', 'needs-info'), job('a/b', '3', 'awaiting-merge'), job('a/b', '4', 'awaiting-merge'), job('a/b', '5', 'build')];
    assert.deepEqual(parkedCounts(list), { human: 1, info: 1, merge: 2 });
    assert.deepEqual(parkedCounts([]), { human: 0, info: 0, merge: 0 });
  });
});

describe('the grid markup', () => {
  const jobs = [job('tienda/tienda-web', '312-a', 'spec'), job('tienda/pagos-api', '074-a', 'build', { agents: {} }), hosted('318-hosted-docs', 'build')];
  const seen = [];
  const card = (j, o) => { seen.push([j.id, o]); return `<article class="card" data-id="${j.id}">${j.id}</article>`; };
  const html = productBoardHtml({ view: view(jobs), columns: STAGE_COLUMNS, T, card, tasks, group: 'repo' });

  test('one grid: a column of row heads, then every lane spanning all the rows with one cell per row', () => {
    assert.equal((html.match(/class="pgrid"/g) ?? []).length, 1);
    assert.equal((html.match(/class="prow-head"/g) ?? []).length, 3);
    assert.equal((html.match(/<section class="col /g) ?? []).length, STAGE_COLUMNS.length);
    assert.equal((html.match(/class="pcell"/g) ?? []).length, 3 * 2, 'the two busy lanes have a cell per row; quiet lanes have none');
  });

  test('empty lanes are thin; the others show their total count', () => {
    assert.match(html, /<section class="col tone-pending  quiet" data-stage="intake"/);
    assert.match(html, /data-stage="build"[^>]*>\s*<h2>[^]*?<span class="count">2<\/span>/);
  });

  test('the card gets its extras; its row head names the repository, its role and the slots', () => {
    const docs = seen.find(([id]) => id === '318-hosted-docs')[1];
    assert.equal(docs.extras.runBy, 'tienda-web');
    assert.equal(docs.extras.task.issue, 318);
    assert.match(html, /<span class="chip t-info">main<\/span>/);
    assert.match(html, /<span class="chip t-ok">factory active<\/span>/);
    assert.match(html, /<span class="chip t-warn">no factory<\/span>/);
    assert.match(html, /3 of 3 jobs · 1 from docs/);
    assert.match(html, /1 part · run by tienda-web/);
  });

  test('a row head says to open the repository only when none of its cards can open', () => {
    assert.match(html, /<div class="prow-head" data-repo="tienda\/docs" data-openable="true"/, 'its hosted part opens here');
    const only = productBoardHtml({ view: view([job('tienda/docs', '008-y', 'build')]), columns: STAGE_COLUMNS, T, card, tasks, group: 'repo' });
    assert.match(only, /class="prow-head"[^>]*title="Open this repository in Eminzo/);
  });

  test('a card that waits for another repository says it does not wait for a person here, but only when somebody does', () => {
    const waiting = hosted('312-hosted-docs', 'spec', { repo_wait: [wait()] });
    const run = (list) => { const got = []; productBoardHtml({ view: view(list), columns: STAGE_COLUMNS, T, card: (j, o) => { got.push([j.id, o.extras]); return ''; }, tasks }); return Object.fromEntries(got); };
    assert.equal(run([waiting, job('tienda/pagos-api', 'b', 'awaiting-merge')])['312-hosted-docs'].repoWaitHint, true);
    assert.equal(run([waiting, job('tienda/pagos-api', 'b', 'build')])['312-hosted-docs'].repoWaitHint, false);
  });

  test('the history lanes (merged, rejected) are thin with their count until opened, as in the boards', () => {
    const list = [job('tienda/tienda-web', '001-a', 'merged'), job('tienda/tienda-web', '002-a', 'merged'), job('tienda/pagos-api', '003-a', 'rejected'), ...jobs];
    const shut = productBoardHtml({ view: view(list), columns: STAGE_COLUMNS, T, card, tasks });
    assert.match(shut, /data-stage="merged"[^>]*data-expand="merged"[^>]*aria-expanded="false"/);
    assert.match(shut, /data-stage="merged"[^>]*>\s*<h2[^>]*>[^]*?<span class="count">2<\/span>/);
    assert.doesNotMatch(shut, /data-id="001-a"/, 'no card while it is shut');
    assert.match(shut, /<section class="col tone-done  quiet collapsed"/);
    const open = productBoardHtml({ view: view(list), columns: STAGE_COLUMNS, T, card, tasks, expanded: new Set(['merged']) });
    assert.match(open, /data-id="001-a"/);
    assert.match(open, /data-stage="merged"[^>]*aria-expanded="true"/);
    assert.match(open, /data-stage="rejected"[^>]*aria-expanded="false"/);
  });

  test('a job with no cross-repo task says so, while the tasks answered and it is still in progress', () => {
    const v = view([]);
    assert.equal(cardExtras(job('tienda/tienda-web', '320-a', 'gate'), v, tasks).loose, true);
    assert.equal(cardExtras(job('tienda/tienda-web', '320-a', 'gate'), v, null).loose, false, 'no answer: nothing to say');
    assert.equal(cardExtras(job('tienda/tienda-web', '320-a', 'merged'), v, tasks).loose, false);
    assert.equal(cardExtras(job('tienda/tienda-web', '312-a', 'spec'), v, tasks).loose, false);
  });

  test('by task, the head is the task and each card still says its repository', () => {
    const out = productBoardHtml({ view: view([...jobs, job('tienda/tienda-web', '320-a', 'gate')]), columns: STAGE_COLUMNS, T, card, tasks, group: 'task' });
    assert.match(out, /class="prow-head" data-task="312"/);
    assert.match(out, /Task #312/);
    assert.match(out, /3 repositories/);
    assert.match(out, /Single-repo jobs/);
  });

  test('every value is escaped', () => {
    const evil = { ...view([]), product: { main: 'tienda/tienda-web', repositories: [repo('tienda-web', { role: 'main', name: '<img src=x onerror=1>' }), repo('pagos-api')] } };
    const out = productBoardHtml({ view: evil, columns: STAGE_COLUMNS, T, card, tasks: null });
    assert.doesNotMatch(out, /<img/);
  });
});

describe('texts', () => {
  const KEYS = ['rowMain', 'rowFactory', 'rowSlots', 'rowSlotsHosted', 'rowParts', 'rowPartsOne', 'hintRepoWait', 'hintAwaitingMergeHosted', 'unblocksParts', 'unblocksPart',
    'groupAria', 'groupLabel', 'groupRepo', 'groupTask', 'groupLoose', 'groupRepos', 'statWaiting', 'statAgentsTitle', 'parkedMerge', 'readOnlyChip',
    'metaUnchanged', 'cardLoose', 'pipelineCrossTitle', 'pipelineCrossTask', 'pipelineCrossRepos', 'pipelineCrossTotal', 'pipelineCrossActive', 'officeRepo'];
  test('en, es and pt have every new key', () => {
    for (const lang of ['en', 'es', 'pt']) for (const key of KEYS) assert.ok(typeof i18n[lang][key] === 'string' && i18n[lang][key].length > 0, `${lang}.${key}`);
  });
  test('es uses the wording of the boards', () => {
    assert.equal(i18n.es.rowMain, 'principal');
    assert.equal(i18n.es.rowFactory, 'factory activa');
    assert.equal(i18n.es.productNoFactory, 'sin factory');
    assert.equal(i18n.es.hintRepoWait, 'no espera a una persona de aquí');
    assert.equal(i18n.es.hintAwaitingMergeHosted, 'lo mergea una persona de {repo}');
    assert.equal(i18n.es.unblocksParts, 'destraba {n} partes');
    assert.equal(i18n.es.groupLabel, 'Agrupar por');
    assert.equal(i18n.es.tasksWhere, 'Tarea #{task}');
    assert.match(i18n.es.scopeProduct, /Producto · \{n\} repositorios/);
  });
});

describe('a job held by another repository has no agent working on it', () => {
  test('the spec writer is not shown at work while the spec waits for a pull request of another repository', () => {
    assert.deepEqual(activeAgents(job('a/b', 'x', 'spec')), ['spec-writer']);
    assert.deepEqual(activeAgents(job('a/b', 'x', 'spec', { repo_wait: [wait()] })), []);
    assert.deepEqual(activeAgents(job('a/b', 'x', 'spec', { repo_wait: [wait({ state: 'satisfied' })] })), ['spec-writer']);
  });
});

describe('the office says in which repository each agent works (board A)', () => {
  const jobs = [job('tienda/pagos-api', '074-a', 'build', { issue: 74, started: '2026-01-01T00:00:00Z' }), hosted('318-hosted-docs', 'build', { issue: 318, started: '2026-01-01T00:01:00Z' }),
    job('tienda/tienda-web', '318-a', 'review', { issue: 318, reviews: { code: 'pending' }, started: '2026-01-01T00:02:00Z' })];
  test('the bubble names the repository of one job, or all of them when an agent has several', () => {
    assert.equal(bubbleText('builder', [{ issue: 74, round: 1, repo: 'pagos-api' }]), 'Build · pagos-api · #74 · R1 · implementing');
    assert.equal(bubbleText('builder', [{ repo: 'pagos-api' }, { repo: 'docs' }]), 'Build · ×2 · pagos-api · docs · implementing');
    assert.equal(bubbleText('builder', [{ issue: 74, round: 1 }]), 'Build · #74 · R1 · implementing', 'a repository board has no repository to say');
  });
  test('the state of the office carries it, and the screen reader hears it', () => {
    const state = officeState(jobs);
    assert.deepEqual(state.agents.builder.work.map((w) => w.repo), ['pagos-api', 'docs']);
    assert.equal(state.agents.builder.bubble, 'Build · ×2 · pagos-api · docs · implementing');
    assert.equal(state.agents['review-code'].bubble, 'Code · tienda-web · #318 · R1 · reviewing');
    assert.ok(describeOffice(state).some((l) => /Builder[^:]*: pagos-api #74 R1, docs #318 R1 implementing/.test(l)), describeOffice(state).join('\n'));
  });
  test('without a repository nothing changes', () => {
    const plain = officeState([{ id: '1-a', issue: 1, stage: 'build', round: 1 }]);
    assert.equal(plain.agents.builder.bubble, 'Build · #1 · R1 · implementing');
  });
});
