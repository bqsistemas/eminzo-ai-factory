// Ghost markers (design A3, canvas note n8): a job that spans several repositories leaves a dashed marker in the row of each of the other
// repositories, in the lane of the job's stage, saying what happens to that repository. A click goes to the job's card and flashes it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { STAGE_COLUMNS } from '../factory/activity.js';
import { boardHtml, ghostHtml, ghostsFor, productRows, revealGhost } from '../factory/product-scope.js';
import { stationsOf } from '../factory/stations.js';
import { cardHtml } from '../factory/job-card.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const source = dashboardSource();
const i18n = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const T = i18n.en;
const ES = i18n.es;
const NOW = Date.parse('2026-11-30T12:00:00Z');

const entry = (name, extra = {}) => ({ repo: `acme/${name}`, name, role: 'related', description: null, checkout: 'ok', factory: 'installed', ...extra });
const repoOf = (name, extra = {}) => ({ name, slug: `acme/${name}`, main: name === 'web', role: name === 'web' ? 'main' : 'related', pr: null, gate: null, checks: 'factory', merged: false, ...extra });
const job = (id, stage, repos, extra = {}) => ({ id, issue: Number.parseInt(id, 10), title: `Title ${id}`, stage, round: 1, max_rounds: 3, repository: 'acme/web', repos, updated: new Date(NOW - 120000).toISOString(), ...extra });
const rows = productRows({ product: { main: 'acme/web', repositories: [entry('web', { role: 'main' }), entry('api'), entry('docs', { factory: 'not-installed' })] }, jobs: [] }, STAGE_COLUMNS);
const rowOf = (name) => rows.find((r) => r.entry.name === name);
const say = (j, name, t = T, ctx = {}) => ghostsFor(j, rowOf(name), { T: t, ...ctx }).map((g) => g.text);

describe('what a ghost says, stage by stage ("phrased for here")', () => {
  const trio = [repoOf('api'), repoOf('web'), repoOf('docs')];

  test('build: building here, continues later, and done here for the ones before', () => {
    const j = job('312-pay', 'build', trio, { building: { repo: 'api' } });
    assert.deepEqual(say(j, 'api'), ['building here']);
    assert.deepEqual(say(j, 'docs'), ['continues later']);
    assert.deepEqual(say(j, 'docs', ES), ['sigue después']);
    assert.deepEqual(say(job('312-pay', 'build', trio, { building: { repo: 'docs' } }), 'api', ES), ['listo acá']);
    assert.deepEqual(say(j, 'api', ES), ['construyendo acá']);
  });

  test('gate: checks pass, checks fail, running', () => {
    const j = job('312-pay', 'gate', [repoOf('api', { gate: 'PASS' }), repoOf('web'), repoOf('docs', { gate: 'FAIL' })]);
    assert.deepEqual(say(j, 'api'), ['checks ✓']);
    assert.deepEqual(say(j, 'docs'), ['checks ✗']);
    assert.deepEqual(say(job('1-x', 'gate', [repoOf('api'), repoOf('web')]), 'api', ES), ['corriendo']);
  });

  test('review: in review with its pull request; without a pull request, only in review', () => {
    const j = job('318-mail', 'review', [repoOf('web', { pr: 319 }), repoOf('docs', { pr: 23 })]);
    assert.deepEqual(say(j, 'docs'), ['in review · PR #23']);
    assert.deepEqual(say(j, 'docs', ES), ['en review · PR #23']);
    assert.deepEqual(say(job('318-mail', 'review', [repoOf('web'), repoOf('docs')]), 'docs'), ['in review']);
  });

  test('approve and merging say so', () => {
    const repos = [repoOf('web'), repoOf('docs', { pr: 23 })];
    assert.deepEqual(say(job('1-x', 'approve', repos), 'docs'), ['in approval · PR #23']);
    assert.deepEqual(say(job('1-x', 'merging', repos), 'docs'), ['merging · PR #23']);
  });

  test('awaiting merge: your turn with the pull request, the factory last, merged', () => {
    const j = job('326-ship', 'awaiting-merge', [repoOf('api', { pr: 76 }), repoOf('docs', { pr: 24 }), repoOf('web', { pr: 330 })]);
    assert.deepEqual(say(j, 'api'), ['your turn · PR #76']);
    assert.deepEqual(say(j, 'docs', ES), ['te toca · PR #24']);
    const done = job('326-ship', 'awaiting-merge', [repoOf('api', { pr: 76, merged: true }), repoOf('docs', { pr: 24 }), repoOf('web', { pr: 330 })]);
    assert.deepEqual(say(done, 'api', ES), ['mergeado']);
    assert.deepEqual(say(job('1-x', 'merged', [repoOf('api', { pr: 76, merged: true }), repoOf('web')]), 'api'), ['merged']);
    assert.deepEqual(say(j, 'api', T, { autoMerge: false }), ['your turn · PR #76'], 'auto_merge changes who merges the main repository, not this one');
  });

  test('spec review: the plan names the repositories', () => {
    const j = { id: '335-wish', issue: 335, stage: 'spec-review', repository: 'acme/web', plan_repos: ['web', 'api'] };
    assert.deepEqual(say(j, 'api'), ['in the plan']);
    assert.deepEqual(say(j, 'api', ES), ['en el plan']);
    assert.deepEqual(say(j, 'docs'), [], 'not in the plan');
  });

  test('a parked job says the last thing it knows about the repository', () => {
    const j = job('9-z', 'needs-human', [repoOf('web'), repoOf('api', { gate: 'PASS', pr: 5 })], { parked_from: 'review' });
    assert.deepEqual(say(j, 'api'), ['checks ✓ · PR #5']);
  });
});

describe('which rows get a ghost', () => {
  const repos = [repoOf('api'), repoOf('web'), repoOf('docs')];
  const j = job('312-pay', 'build', repos, { building: { repo: 'api' } });

  test('every other repository of the job with a row, never the job\'s own repository', () => {
    assert.equal(ghostsFor(j, rowOf('web'), { T }).length, 0);
    assert.equal(ghostsFor(j, rowOf('api'), { T }).length, 1);
    assert.equal(ghostsFor(j, rowOf('docs'), { T }).length, 1);
  });

  test('a job of one repository, or a repository not in the job, leaves none; "This repo" has no rows', () => {
    assert.equal(ghostsFor(job('1-x', 'build', [repoOf('web')]), rowOf('api'), { T }).length, 0);
    assert.equal(ghostsFor({ id: '1-x', stage: 'build', repository: 'acme/web' }, rowOf('api'), { T }).length, 0);
    assert.equal(ghostsFor(job('1-x', 'build', [repoOf('web'), repoOf('docs')]), rowOf('api'), { T }).length, 0);
    assert.equal(ghostsFor(j, { entry: null }, { T }).length, 0);
  });

  test('the repository is matched by slug in any letter case, or by name when the entry has no slug', () => {
    const upper = job('1-x', 'build', [repoOf('web'), { ...repoOf('api'), slug: 'ACME/API' }], { building: { repo: 'web' } });
    assert.equal(ghostsFor(upper, rowOf('api'), { T }).length, 1);
    const named = job('1-x', 'build', [repoOf('web'), { ...repoOf('api'), slug: undefined }], { building: { repo: 'web' } });
    assert.equal(ghostsFor(named, rowOf('api'), { T }).length, 1);
  });

  test('the descriptor carries what the markup and the click need', () => {
    const [g] = ghostsFor(j, rowOf('docs'), { T, view: { product: { repositories: [entry('web', { role: 'main' })] } } });
    assert.equal(g.ref, 'acme/web:312-pay');
    assert.equal(g.title, 'Part of job #312 of web');
    assert.equal(g.tone, 'idle');
  });
});

describe('the ghost as markup', () => {
  const j = job('312-pay', 'build', [repoOf('api'), repoOf('web'), repoOf('docs')], { building: { repo: 'api' } });
  const html = ghostHtml(ghostsFor(j, rowOf('api'), { T })[0]);

  test('a dashed button with its dot, the job number in bold, the word and a tooltip; the job is named by data-ghost', () => {
    assert.match(html, /^<button type="button" class="ghost" data-ghost="acme\/web:312-pay" title="Part of job #312 of web">/);
    assert.match(html, /<span class="rd run" aria-hidden="true"><\/span><span><b>#312<\/b> · building here<\/span><\/button>$/);
    assert.match(ghostHtml(ghostsFor(j, rowOf('docs'), { T })[0]), /<span class="rd" aria-hidden="true">/);
  });

  test('everything that comes from a job is escaped', () => {
    const evil = job('312-pay', 'review', [repoOf('web'), repoOf('docs', { pr: 23 })], { repository: 'acme/"><img src=x>', title: '<b>' });
    const out = ghostsFor(evil, rowOf('docs'), { T }).map(ghostHtml).join('');
    assert.doesNotMatch(out, /<img/);
  });
});

describe('in the board', () => {
  const jobs = [
    job('312-pay', 'build', [repoOf('api'), repoOf('web'), repoOf('docs')], { building: { repo: 'api' } }),
    job('318-mail', 'review', [repoOf('web', { pr: 319 }), repoOf('docs', { pr: 23 })], { reviews: { code: 'pending' } }),
    { id: '081-tax', issue: 81, title: 'Tax id', stage: 'spec', repository: 'acme/api', updated: new Date(NOW).toISOString() },
  ];
  const v = { product: { main: 'acme/web', repositories: [entry('web', { role: 'main' }), entry('api'), entry('docs', { factory: 'not-installed' })] }, index: { available: true }, jobs };
  const html = boardHtml({ rows: productRows(v, STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card: (j, o) => cardHtml(j, { T, ...o }), view: v, stations: stationsOf(jobs), now: NOW });
  const lane = (stage) => html.match(new RegExp(`<section class="col [^"]*" id="col-${stage}"[\\s\\S]*?</section>`))[0];
  const cells = (stage) => [...lane(stage).matchAll(/<div class="cell" data-repo="([^"]+)">([\s\S]*?)<\/div>(?=<div class="cell"|<\/section>)/g)].map((m) => [m[1], m[2]]);

  test('the ghost is in the cell of the other repository, in the lane of the stage', () => {
    const build = Object.fromEntries(cells('build'));
    assert.match(build['acme/web'], /class="card/);
    assert.match(build['acme/api'], /<button type="button" class="ghost"[^>]*>[\s\S]*building here/);
    assert.match(build['acme/docs'], /continues later/);
    const review = Object.fromEntries(cells('review'));
    assert.match(review['acme/docs'], /in review · PR #23/);
    assert.doesNotMatch(review['acme/api'], /ghost/, 'api is not part of #318');
    assert.doesNotMatch(review['acme/web'], /ghost/, 'the own row has the card');
  });

  test('a ghost is not a card: stations and counts do not see it', () => {
    assert.equal((html.match(/<article class="card/g) ?? []).length, 3);
    assert.match(lane('build'), /<span class="count">1<\/span>/);
  });

  test('"This repo" has no ghosts', () => {
    const only = boardHtml({ rows: [{ entry: null, note: null, openable: true, total: 1, lanes: Object.fromEntries(STAGE_COLUMNS.map(([k]) => [k, k === 'build' ? [jobs[0]] : []])) }], columns: STAGE_COLUMNS, T, card: (j, o) => cardHtml(j, { T, ...o }), stations: stationsOf([jobs[0]]), now: NOW });
    assert.doesNotMatch(only, /ghost/);
  });

  test('a lane that is thin shows no ghosts (the lanes of history stay shut until opened)', () => {
    const merged = [job('1-m', 'merged', [repoOf('api', { merged: true, pr: 3 }), repoOf('web')])];
    const w = { ...v, jobs: merged };
    const shut = boardHtml({ rows: productRows(w, STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card: (j, o) => cardHtml(j, { T, ...o }), view: w, stations: stationsOf(merged), now: NOW });
    assert.doesNotMatch(shut, /class="ghost"/);
    const open = boardHtml({ rows: productRows(w, STAGE_COLUMNS), columns: STAGE_COLUMNS, T, card: (j, o) => cardHtml(j, { T, ...o }), view: w, stations: stationsOf(merged), expanded: new Set(['merged']), now: NOW });
    assert.match(open, /class="ghost"[\s\S]*merged/);
  });
});

describe('the click', () => {
  const node = (props = {}) => ({ classList: { added: [], removed: [], add(c) { this.added.push(c); }, remove(c) { this.removed.push(c); } }, scrolled: null, scrollIntoView(o) { this.scrolled = o; }, ...props });

  test('goes to the card of the job and flashes it for a moment, then stops', () => {
    const card = node({ dataset: { ref: 'acme/web:312-pay' } });
    const other = node({ dataset: { ref: 'acme/web:999-x' } });
    const board = { querySelectorAll: (sel) => (sel === '.card[data-ref]' ? [other, card] : []) };
    let later;
    assert.equal(revealGhost(board, { dataset: { ghost: 'acme/web:312-pay' } }, { later: (fn) => { later = fn; } }), card);
    assert.deepEqual(card.classList.added, ['flash']);
    assert.equal(card.scrolled.block, 'center');
    assert.deepEqual(other.classList.added, []);
    later();
    assert.deepEqual(card.classList.removed, ['flash']);
  });

  test('a job that is not on the board any more does nothing', () => {
    assert.equal(revealGhost({ querySelectorAll: () => [] }, { dataset: { ghost: 'x:1' } }, { later: () => assert.fail('no timer') }), null);
  });

  test('dashboard.js reveals the card on a click of a ghost, before the card handler', () => {
    const js = source.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
    assert.match(js, /closest\('\.ghost'\)[\s\S]{0,120}revealGhost\(/);
    assert.ok(js.indexOf("closest('.ghost')") < js.indexOf("closest('.card, .row')"));
  });
});

describe('style and words', () => {
  test('the ghost is dashed, mono and 10.5px, and the flash respects reduced motion', () => {
    assert.match(source, /\.ghost \{[^}]*border: 1px dashed/);
    assert.match(source, /\.ghost \{[^}]*font: 10\.5px var\(--mono\)/);
    assert.match(source, /\.card\.flash \{[^}]*animation:/);
    assert.match(source, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.card\.flash \{ animation: none/);
  });

  test('in the repository list of a card the status word never gives way: it does not shrink, it drops under the name, and only the name is cut', () => {
    const rule = (selector) => source.match(new RegExp(`\\n  ${selector.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`))?.[1] ?? '';
    assert.match(rule('.rr i'), /flex: none/);
    assert.match(rule('.rr i'), /overflow-wrap: anywhere/);
    assert.doesNotMatch(rule('.rr i'), /text-overflow|overflow: hidden|nowrap/);
    assert.match(rule('.rr'), /flex-wrap: wrap/);
    assert.match(rule('.rr b'), /text-overflow: ellipsis/);
    assert.match(cardHtml(job('312-pay', 'build', [repoOf('api'), repoOf('web'), repoOf('docs')], { building: { repo: 'api' } }), { T }), /<b title="api">api<\/b><i class="t-run" title="building">building<\/i>/, 'the full word is in the title too');
  });

  test('the words exist in en, es and pt, with the same keys', () => {
    const keys = ['ghBuilding', 'ghLater', 'ghReady', 'ghReview', 'ghApprove', 'ghMerging', 'ghPlanned', 'ghPart', 'ghTitle'];
    for (const lang of ['en', 'es', 'pt']) for (const key of keys) assert.ok(i18n[lang][key]?.trim(), `${lang}.${key}`);
    assert.match(i18n.es.ghTitle, /\{id\}.*\{repo\}/);
    assert.deepEqual(Object.keys(i18n.es).sort(), Object.keys(i18n.en).sort());
    assert.deepEqual(Object.keys(i18n.pt).sort(), Object.keys(i18n.en).sort());
  });
});

describe('the guide', () => {
  test('explains one job with many repositories, its markers and tabs, the read-only drawer and the demo scenario', async () => {
    const { readFileSync } = await import('node:fs');
    const guide = readFileSync(new URL('../docs/guide.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
    for (const part of ['One job, many repositories', 'dashed marker', 'a click goes to the job\'s card', 'Summary tab', 'one tab per repository', 'checks-<name>.md', 'read-only drawer',
      '/related/<owner>/<name>/jobs/<id>/<file>', 'plain 404', '`?demo&scenario=waiting`', '`auto_merge`']) assert.ok(guide.includes(part), part);
  });
});
