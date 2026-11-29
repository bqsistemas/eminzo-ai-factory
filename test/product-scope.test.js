// The dashboard's product scope: pure helpers (factory/product-scope.js) and how dashboard.html/js wire them.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { STAGE_COLUMNS } from '../factory/activity.js';
import {
  SCOPE_KEY, canOpenJob, effectiveScope, emptyLanes, hasProduct, jobSource, productBoardHtml, productRows, repoNote, scopedJobs, unavailableText,
} from '../factory/product-scope.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const source = dashboardSource();
const i18n = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const script = source.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const T = i18n.en;

const repo = (name, extra = {}) => ({ repo: `acme/${name}`, name, role: 'related', description: null, checkout: 'ok', factory: 'installed', ...extra });
const job = (repository, id, stage, extra = {}) => ({ repository, id, title: `T ${id}`, stage, issue: 1, round: 1, started: '2026-01-01T00:00:00.000Z', updated: '2026-01-01T00:00:00.000Z', ...extra });
const view = (extra = {}) => ({
  schema: 1,
  product: { main: 'acme/web', repositories: [repo('web', { role: 'main' }), repo('api'), repo('docs', { factory: 'not-installed' }), repo('infra', { checkout: 'missing', factory: null })] },
  index: { available: true, change_counter: 3 },
  jobs: [job('acme/web', '001-a', 'build'), job('acme/api', '001-a', 'spec'), job('acme/api', '002-b', 'merged'), job('acme/web', '003-c', 'needs-human')],
  ...extra,
});

describe('scope', () => {
  test('the switch shows only when the product has more than one repository', () => {
    assert.equal(hasProduct(view()), true);
    assert.equal(hasProduct({ product: { repositories: [repo('web', { role: 'main' })] } }), false);
    assert.equal(hasProduct(null), false);
    assert.equal(hasProduct({}), false);
  });

  test('the stored scope applies only to a product with several repositories; anything else is "repo"', () => {
    assert.equal(effectiveScope('product', view()), 'product');
    assert.equal(effectiveScope('product', { product: { repositories: [repo('web')] } }), 'repo');
    assert.equal(effectiveScope('product', null), 'repo');
    assert.equal(effectiveScope('repo', view()), 'repo');
    assert.equal(effectiveScope('<script>', view()), 'repo');
    assert.equal(typeof SCOPE_KEY, 'string');
  });

  test('the drawer opens for the open repository, for the parts it hosts and for a related repository it can read', () => {
    assert.equal(canOpenJob(job('acme/web', '001-a', 'build'), view()), true);
    assert.equal(jobSource(job('acme/web', '001-a', 'build'), view()), 'own');
    // a hosted part is indexed under the related repository it changes, and its files are in this repository's factory
    const hosted = job('acme/docs', '312-hosted-docs', 'awaiting-merge', { executed_by: 'acme/web', hosted: { repo: 'acme/docs', name: 'docs' } });
    assert.equal(jobSource(hosted, view()), 'hosted');
    assert.equal(canOpenJob(hosted, view()), true);
    // a related repository with its own factory and a checkout that is ok: read only
    assert.equal(jobSource(job('acme/api', '001-a', 'build'), view()), 'related');
    assert.equal(canOpenJob(job('acme/api', '001-a', 'build'), view()), true);
  });

  test('...and for nothing else: no factory, no checkout, a foreign executor, a missing job', () => {
    assert.equal(canOpenJob(job('acme/docs', '001-a', 'build'), view()), false, 'no factory, not hosted');
    assert.equal(canOpenJob(job('acme/infra', '001-a', 'build'), view()), false, 'no checkout on this computer');
    assert.equal(canOpenJob(job('acme/stranger', '001-a', 'build'), view()), false, 'not in the product');
    assert.equal(canOpenJob(job('acme/docs', '1-h', 'build', { executed_by: 'acme/api', hosted: { repo: 'acme/docs', name: 'docs' } }), view()), false, 'hosted by another repository');
    assert.equal(canOpenJob(job('acme/docs', '1-h', 'build', { executed_by: 'acme/web' }), view()), false, 'executed_by without a hosted part');
    assert.equal(canOpenJob(null, view()), false);
    assert.equal(jobSource(job('acme/api', '001-a', 'build'), { product: { main: 'acme/web', repositories: [repo('web', { role: 'main' }), repo('api', { checkout: 'mismatch' })] } }), null);
  });

  test('a repository note: not on this computer (no usable checkout), no factory, or none', () => {
    const [web, api, docs, infra] = view().product.repositories;
    assert.equal(repoNote(web), null);
    assert.equal(repoNote(api), null);
    assert.equal(repoNote(docs), 'productNoFactory');
    assert.equal(repoNote(infra), 'productNotOnComputer');
    assert.equal(repoNote({ ...api, checkout: 'mismatch', factory: null }), 'productNotOnComputer');
  });
});

describe('rows and lanes', () => {
  test('one row per repository in product order, jobs bucketed by stage; an unknown stage goes to intake', () => {
    const rows = productRows(view({ jobs: [...view().jobs, job('acme/api', '009-z', 'weird')] }), STAGE_COLUMNS);
    assert.deepEqual(rows.map((r) => r.entry.name), ['web', 'api', 'docs', 'infra']);
    assert.deepEqual(rows[0].lanes.build.map((j) => j.id), ['001-a']);
    assert.deepEqual(rows[1].lanes.intake.map((j) => j.id), ['009-z']);
    assert.deepEqual(rows[1].lanes.merged.map((j) => j.id), ['002-b']);
    assert.equal(rows[2].total, 0);
  });

  test('a lane empty in every row is narrow; one busy in any row is not', () => {
    const quiet = emptyLanes(productRows(view(), STAGE_COLUMNS), STAGE_COLUMNS);
    assert.equal(quiet.has('build'), false);
    assert.equal(quiet.has('spec'), false);
    assert.equal(quiet.has('merged'), false);
    assert.equal(quiet.has('needs-human'), false);
    assert.equal(quiet.has('gate'), true);
    assert.equal(quiet.has('rejected'), true);
  });
});

describe('product board markup', () => {
  const card = (j, { openable, source, offline }) => `<article class="card" data-id="${j.id}" data-openable="${openable}" data-source="${source}" data-offline="${offline}">${j.id}</article>`;
  const html = productBoardHtml({ view: view(), columns: STAGE_COLUMNS, T, card });

  test('a row per repository with its name and its note; all 13 lanes in each row', () => {
    assert.equal((html.match(/<section class="prow"/g) ?? []).length, 4);
    assert.equal((html.match(/class="col /g) ?? []).length, 4 * STAGE_COLUMNS.length);
    assert.match(html, /<h2 class="prow-head">[^]*?web[^]*?<\/h2>/);
    assert.match(html, /no factory/);
    assert.match(html, /not on this computer/);
  });

  test('each card says whether it opens and from where: own, related (read only) or hosted; a repository with no checkout is offline', () => {
    const hosted = job('acme/docs', '312-hosted-docs', 'awaiting-merge', { executed_by: 'acme/web', hosted: { repo: 'acme/docs', name: 'docs' } });
    const out = productBoardHtml({ view: view({ jobs: [...view().jobs, hosted, job('acme/infra', '009-z', 'build'), job('acme/docs', '008-y', 'build')] }), columns: STAGE_COLUMNS, T, card });
    const [web, api, docs, infra] = out.split('<section class="prow"').slice(1);
    assert.match(web, /data-id="001-a" data-openable="true" data-source="own"/);
    assert.match(api, /data-id="001-a" data-openable="true" data-source="related" data-offline="false"/);
    assert.match(docs, /data-id="312-hosted-docs" data-openable="true" data-source="hosted"/);
    assert.match(docs, /data-id="008-y" data-openable="false" data-source="null" data-offline="false"/, 'a docs job that is not hosted has no files here');
    assert.match(infra, /data-id="009-z" data-openable="false" data-source="null" data-offline="true"/);
  });

  test('a row says to open the repository only when none of its cards can open', () => {
    const rows = html.split('<section class="prow"').slice(1);
    assert.match(rows[0], /class="prow-lanes"(?![^>]*title=)/);
    assert.match(rows[1], /class="prow-lanes"(?![^>]*title=)/, 'a readable related repository needs no hint');
    assert.match(rows[2], new RegExp(`class="prow-lanes"[^>]*title="${T.productOpenRepo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  });

  test('every value is escaped', () => {
    const evil = view({ product: { main: 'acme/web', repositories: [repo('web', { role: 'main', name: '<img src=x onerror=1>' }), repo('api')] }, jobs: [] });
    const out = productBoardHtml({ view: evil, columns: STAGE_COLUMNS, T, card });
    assert.doesNotMatch(out, /<img/);
    assert.match(out, /&lt;img/);
  });
});

describe('scoped jobs for the pipeline, the office and the stats', () => {
  test('every product job, labelled with its repository; foreign ids cannot collide with the open repository', () => {
    const list = scopedJobs(view());
    assert.equal(list.length, 4);
    const ids = list.map((j) => j.id);
    assert.equal(new Set(ids).size, 4, 'the same 001-a in two repositories stays distinct');
    const own = list.find((j) => j.id === '001-a');
    assert.equal(own.repository, 'acme/web');
    assert.equal(own.title, 'web · T 001-a');
    assert.ok(list.every((j) => typeof j.raw_id === 'string'), 'the raw id stays, whatever the id says');
    const foreign = list.find((j) => j.repository === 'acme/api' && j.stage === 'spec');
    assert.equal(foreign.id, 'api~001-a');
    assert.equal(foreign.raw_id, '001-a');
    assert.equal(foreign.title, 'api · T 001-a');
    assert.equal(foreign.issue, null, 'the office label then shows repository and job, not a bare #issue');
  });

  test('a part hosted by the open repository keeps its id and issue: its files are in this factory folder', () => {
    const hosted = job('acme/docs', '312-hosted-docs', 'build', { issue: 312, executed_by: 'acme/web', hosted: { repo: 'acme/docs', name: 'docs' } });
    const [one] = scopedJobs(view({ jobs: [hosted] }));
    assert.equal(one.id, '312-hosted-docs');
    assert.equal(one.raw_id, '312-hosted-docs');
    assert.equal(one.issue, 312);
  });

  test('without a view there is nothing', () => {
    assert.deepEqual(scopedJobs(null), []);
  });
});

test('the unavailable message names the rebuild command and Node 22.13', () => {
  assert.match(unavailableText(T), /eminzo job index rebuild/);
  assert.match(unavailableText(T), /22\.13/);
});

describe('i18n and wiring', () => {
  const KEYS = ['scopeAria', 'scopeRepo', 'scopeProduct', 'productNoFactory', 'productNotOnComputer', 'productOpenRepo', 'productNeedsIndex', 'productNoJobs'];
  test('en, es and pt all have the product keys', () => {
    for (const lang of ['en', 'es', 'pt']) for (const key of KEYS) assert.ok(typeof i18n[lang][key] === 'string' && i18n[lang][key].length > 0, `${lang}.${key}`);
  });

  test('the header has a hidden scope switch with two buttons', () => {
    assert.match(source, /<span class="scope-switch" id="scope-switch" role="group"[^>]*hidden>[\s\S]*?id="scope-repo"[\s\S]*?id="scope-product"[\s\S]*?<\/span>/);
  });

  test('the module fetches product.json, remembers the scope in localStorage inside try/catch and re-renders only on a text change', () => {
    assert.match(script, /fetch\(BASE \+ 'product\.json'/);
    assert.match(script, /from '\.\/product-scope\.js'/);
    assert.match(script, /try \{[^}]*localStorage\.(get|set)Item\(SCOPE_KEY/);
    assert.match(script, /text !== lastProductText/);
  });

  test('the drawer click guard ignores cards of rows that are not the open repository', () => {
    assert.match(script, /dataset\.openable === 'false'/);
  });
});
