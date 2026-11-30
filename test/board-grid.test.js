// The board of design A3: ONE grid for both scopes. "This repo" is one row with no row heads; "Product" has a row per repository. Each
// lane is a column that spans every row, with the station of its stage at the head; a lane no row has a job in is thin.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { STAGE_COLUMNS } from '../factory/activity.js';
import { boardHtml, productRows, repoRows, rowHeadHtml } from '../factory/product-scope.js';
import { stationsOf } from '../factory/stations.js';
import { cardHtml } from '../factory/job-card.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const source = dashboardSource();
const i18n = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const script = source.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const T = i18n.en;
const ES = i18n.es;

const NOW = Date.parse('2026-11-30T12:00:00Z');
const ago = (m) => new Date(NOW - m * 60000).toISOString();
const job = (id, stage, extra = {}) => ({ id, issue: Number.parseInt(id, 10), title: `Title ${id}`, stage, round: 1, max_rounds: 3, updated: ago(2), stage_since: ago(5), ...extra });
const entry = (name, extra = {}) => ({ repo: `acme/${name}`, name, role: 'related', description: null, checkout: 'ok', factory: 'installed', ...extra });
const view = (jobs, repositories) => ({
  schema: 1,
  product: { main: 'acme/web', repositories: repositories ?? [entry('web', { role: 'main' }), entry('api'), entry('docs', { factory: 'not-installed' })] },
  index: { available: true }, jobs,
});
const nameOf = (slug) => String(slug).split('/').pop();
const card = (j, opts) => cardHtml(j, { T, repoUrl: 'https://github.com/acme/web', ...opts });
const stageIds = (html) => [...html.matchAll(/<section class="col [^"]*" id="col-([\w-]+)"/g)].map((m) => m[1]);
const lane = (html, stage) => html.match(new RegExp(`<section class="col [^"]*" id="col-${stage}"[\\s\\S]*?</section>`))?.[0] ?? '';

const REPO_JOBS = [job('2-b', 'intake'), job('3-c', 'build'), job('4-d', 'review', { reviews: { code: 'pending' } }), job('5-e', 'merged'), job('9-z', 'needs-human')];
const repoBoard = (extra = {}) => {
  const rows = repoRows(REPO_JOBS, STAGE_COLUMNS);
  return boardHtml({ rows, columns: STAGE_COLUMNS, T, card, stations: stationsOf(REPO_JOBS), now: NOW, ...extra });
};

describe('"This repo": one row, no row heads, no group-by', () => {
  const html = repoBoard();

  test('one grid with the 13 lanes in order, each once, each with the id the waiting counter links to', () => {
    assert.equal((html.match(/<div class="pgrid"/g) ?? []).length, 1);
    assert.deepEqual(stageIds(html), STAGE_COLUMNS.map(([stage]) => stage));
  });

  test('no row heads and no head column: the grid starts with the lanes', () => {
    assert.doesNotMatch(html, /prow-head|class="prows"|class="product"/);
    assert.match(html, /grid-template-columns: (?!132px)/);
    assert.equal(repoRows(REPO_JOBS, STAGE_COLUMNS).length, 1);
  });

  test('every card is in the cell of its lane, once; an unknown stage goes to intake', () => {
    const rows = repoRows([...REPO_JOBS, job('7-w', 'weird')], STAGE_COLUMNS);
    assert.deepEqual(rows[0].lanes.intake.map((j) => j.id), ['2-b', '7-w']);
    assert.equal(rows[0].total, 6);
    assert.equal((html.match(/<article class="card/g) ?? []).length, 4, 'the Merged lane is thin until opened');
    assert.match(lane(html, 'build'), /data-id="3-c"/);
  });

  test('the lanes with jobs show their station at the head; the empty ones are thin with only the avatar or icon', () => {
    assert.match(lane(html, 'build'), /<div class="hd"><h2>[\s\S]*<\/h2><button type="button" class="st on"[^>]*data-station="build"/);
    assert.match(lane(html, 'review'), /class="st on solo"/);
    assert.match(lane(html, 'needs-human'), /class="st you"/);
    const spec = lane(html, 'spec');
    assert.match(spec, /^<section class="col tone-active  ?quiet"/);
    assert.match(spec, /<button type="button" class="mini" data-station="spec"/);
    assert.doesNotMatch(spec, /class="st /);
    assert.match(lane(html, 'needs-info'), /<span class="mini" role="img"/);
    assert.match(html, /grid-template-columns: [^;"]*30px/);
  });

  test('the history lanes (Merged, Rejected) stay thin, with a toggle, until a person opens them', () => {
    const shut = lane(html, 'merged');
    assert.match(shut, /data-expand="merged" aria-expanded="false"/);
    assert.match(shut, /<h2 role="button" tabindex="0">/);
    assert.doesNotMatch(shut, /<article/);
    const open = lane(boardHtml({ rows: repoRows(REPO_JOBS, STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card, stations: stationsOf(REPO_JOBS), expanded: new Set(['merged']), now: NOW }), 'merged');
    assert.match(open, /data-expand="merged" aria-expanded="true"/);
    assert.match(open, /<article class="card merged"/);
    assert.doesNotMatch(open, /quiet/);
    assert.doesNotMatch(lane(html, 'rejected'), /data-expand/, 'nothing in Rejected: nothing to open');
  });

  test('the lanes that need a person are ringed, as before', () => {
    assert.match(lane(html, 'needs-human'), /^<section class="col tone-parked alert/);
    assert.doesNotMatch(lane(html, 'build'), /alert/);
  });

  test('an empty board has no cells at all: every lane is thin and the grid is one row of 30px lanes', () => {
    const empty = boardHtml({ rows: repoRows([], STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card, stations: stationsOf([]) });
    assert.equal((empty.match(/class="cell"/g) ?? []).length, 0);
    assert.equal((empty.match(/quiet/g) ?? []).length, STAGE_COLUMNS.length);
  });
});

describe('"Product": one row per repository', () => {
  const jobs = [
    job('312-pay', 'build', { repository: 'acme/web', issue: 312, building: { repo: 'api' }, repos: [
      { name: 'api', slug: 'acme/api', main: false, pr: null, gate: null, checks: 'factory', merged: false },
      { name: 'web', slug: 'acme/web', main: true, pr: null, gate: null, checks: 'factory', merged: false },
      { name: 'docs', slug: 'acme/docs', main: false, pr: null, gate: null, checks: 'generated', merged: false }] }),
    job('320-cart', 'gate', { repository: 'acme/web', gate: 'pending' }),
    job('081-tax', 'spec', { repository: 'acme/api' }),
    job('1-m', 'merged', { repository: 'acme/web' }),
  ];
  const v = view(jobs);
  const checks = { state: 'busy', holder: { repository: 'acme/web', job: '320-cart', kind: 'gate', started: ago(1) } };
  const html = boardHtml({ rows: productRows(v, STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card, view: v, stations: stationsOf(jobs, { checks, nameOf }), now: NOW });

  test('a head column of 132px, a head per repository, the lanes once, each lane with a cell per row', () => {
    assert.match(html, /<div class="pgrid product" style="grid-template-columns: 132px /);
    assert.match(html, /grid-template-rows: auto repeat\(3, /);
    assert.equal((html.match(/<div class="prow-head"/g) ?? []).length, 3);
    assert.deepEqual(stageIds(html), STAGE_COLUMNS.map(([stage]) => stage));
    assert.equal((lane(html, 'build').match(/<div class="cell"/g) ?? []).length, 3);
    assert.match(lane(html, 'build'), /<div class="cell" data-repo="acme\/web">[\s\S]*312-pay[\s\S]*<div class="cell" data-repo="acme\/api"><button type="button" class="ghost"[\s\S]*<div class="cell" data-repo="acme\/docs"><button type="button" class="ghost"/);
  });

  test('the head: name (two lines, tooltip), role chip, and a short line with the jobs of the repository and the ones it is part of', () => {
    const [web, api, docs] = productRows(v, STAGE_COLUMNS).map((r) => rowHeadHtml(r, jobs, T));
    assert.match(web, /<b class="prow-name" title="web">web<\/b><span class="chip t-info">main<\/span><span class="prow-note">3 jobs<\/span>/);
    assert.match(api, /<span class="chip t-ok">own factory<\/span><span class="prow-note">1 job · in #312<\/span>/);
    assert.match(docs, /<span class="chip t-warn">no factory<\/span><span class="prow-note">in #312<\/span>/);
    const es = rowHeadHtml(productRows(v, STAGE_COLUMNS)[1], jobs, ES);
    assert.match(es, /su factory/);
    assert.match(es, /1 job · en #312/);
  });

  test('a long name stays in the head: the CSS cuts it to 2 lines, the title has it all', () => {
    const long = 'catalogo-busqueda-elasticsearch-v2';
    const rows = productRows(view([], [entry('web', { role: 'main' }), entry(long)]), STAGE_COLUMNS);
    assert.match(rowHeadHtml(rows[1], [], T), new RegExp(`title="${long}">${long}</b>`));
    assert.match(source, /\.prow-name \{[^}]*-webkit-line-clamp: 2/);
  });

  test('a job of another factory is a read-only card in its own row; the cards of the open repository are not', () => {
    const own = html.match(/<article class="card[^"]*" data-id="320-cart"/)[0];
    assert.doesNotMatch(own, / ro/);
    assert.match(html, /<article class="card running ro" data-id="081-tax"[\s\S]*?<span class="ro-tag" title="api · own factory · read-only">/);
    // Its factory is installed and its checkout is here: the card opens a read-only drawer. Without a factory it would stay shut.
    assert.doesNotMatch(html, /<button class="open" data-id="081-tax"[^>]*disabled>/);
    const noFactory = view(jobs, [entry('web', { role: 'main' }), entry('api', { factory: 'not-installed' }), entry('docs', { factory: 'not-installed' })]);
    const shut = boardHtml({ rows: productRows(noFactory, STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card, view: noFactory, stations: stationsOf(jobs), now: NOW });
    assert.match(shut, /<button class="open" data-id="081-tax"[^>]*disabled>/);
  });

  test('the station of Build says which repository, the one of Gate has the slot holder, and the holder card has the green avatar', () => {
    assert.match(lane(html, 'build'), /<span class="l2">#312 · api \(1 of 3\)<\/span>/);
    assert.match(lane(html, 'gate'), /<b>Checks<\/b><span class="n">running<\/span>[\s\S]*<span class="l2">#320 · web · /);
    assert.match(html, /<span class="cav chk"/);
    assert.match(lane(html, 'build'), /class="repos"/);
  });

  test('an open list shows under its station, lights the cards of the station and dims no card of its own', () => {
    const open = boardHtml({ rows: productRows(v, STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card, view: v, stations: stationsOf(jobs, { checks, nameOf }), open: 'build', now: NOW });
    assert.match(lane(open, 'build'), /class="col [^"]* raise"/);
    assert.match(lane(open, 'build'), /<div class="hd">[\s\S]*aria-expanded="true"[\s\S]*<section class="spop" role="dialog" aria-label="Builder · 1 working"/);
    assert.match(open, /<article class="card running hit" data-id="312-pay"/);
    assert.equal((open.match(/class="card[^"]* hit"/g) ?? []).length, 1);
    assert.equal((open.match(/<section class="spop/g) ?? []).length, 1);
    assert.doesNotMatch(html, /class="spop/);
  });

  test('a thin lane opens its list beside it, towards the left in the lanes at the right edge', () => {
    const thin = boardHtml({ rows: productRows(v, STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card, view: v, stations: stationsOf(jobs, { checks, nameOf }), open: 'approve', now: NOW });
    assert.match(lane(thin, 'approve'), /<section class="spop flip" role="dialog" aria-label="Approver · free"/);
    const left = boardHtml({ rows: productRows(v, STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card, view: v, stations: stationsOf(jobs, { checks, nameOf }), open: 'intake', now: NOW });
    assert.match(lane(left, 'intake'), /<section class="spop" role="dialog"/);
  });

  test('there is no group-by and no "Filas por" switch', () => {
    assert.doesNotMatch(source, /group-switch|groupBy|Filas por|view-switch/);
  });
});

describe('the page', () => {
  test('both scopes draw the same grid from the same board function', () => {
    assert.match(script, /boardHtml\(\{ rows, columns: STAGE_COLUMNS/);
    assert.match(script, /inProduct \? productRows\(product, STAGE_COLUMNS\) : repoRows\(shown, STAGE_COLUMNS\)/);
    assert.ok(!/productBoardHtml/.test(script));
  });

  test('the stations are bound before the Escape handler of the drawer, and re-drawn with the open list on every poll', () => {
    assert.ok(script.indexOf('bindStationLists({') < script.indexOf("document.addEventListener('keydown', e => {"));
    assert.match(script, /open: openStation/);
    assert.match(script, /if \(openStation && !stations\[openStation\]\) openStation = null/);
  });

  test('the product index is read in the demo too, so the demo can show a product', () => {
    assert.doesNotMatch(script, /async function pollProduct\(\) \{\s*if \(DEMO\) return;/);
    assert.match(script, /fetch\(BASE \+ 'product' \+ VARIANT \+ '\.json'/);
  });

  test('every text of the stations, the card and the grid exists in en, es and pt', () => {
    const keys = [...(script + readSource()).matchAll(/\bT\.(st[A-Z]\w*|spop\w*|act[A-Z]\w*|role[A-Z]\w*|lens[A-Z]\w*|rr[A-Z]\w*|row[A-Z]\w*|roTag|reviewerOf|agentWorking)\b/g)].map((m) => m[1]);
    assert.ok(keys.length > 30);
    for (const lang of ['en', 'es', 'pt']) for (const key of new Set(keys)) assert.ok(typeof i18n[lang][key] === 'string' && i18n[lang][key], `${lang}.${key}`);
    assert.deepEqual(Object.keys(i18n.es).sort(), Object.keys(i18n.en).sort());
    assert.deepEqual(Object.keys(i18n.pt).sort(), Object.keys(i18n.en).sort());
  });
});

function readSource() {
  return ['stations.js', 'job-card.js', 'product-scope.js'].map((f) => readFileSync(new URL(`../factory/${f}`, import.meta.url), 'utf8')).join('\n');
}
