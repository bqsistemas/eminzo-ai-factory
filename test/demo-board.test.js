// The demo tells the story of design A3 in board.json and product.json at once: the same jobs in both, the multi-repository ones with their
// repositories and pull requests, one job of another factory (read only) with its files, and a variant where people are the ones waited for.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import { STAGE_COLUMNS } from '../factory/activity.js';
import { artifactFiles } from '../factory/job-files.js';
import { isMultiRepo, mergeOrder } from '../factory/job-repos.js';
import { boardHtml, ghostsFor, productRows } from '../factory/product-scope.js';
import { relatedFiles } from '../factory/job-drawer.js';
import { stationsOf } from '../factory/stations.js';
import { cardHtml } from '../factory/job-card.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const read = (path) => readFileSync(new URL(`../factory/demo/${path}`, import.meta.url), 'utf8');
const board = JSON.parse(read('board.json'));
const product = JSON.parse(read('product.json'));
const source = dashboardSource();
const T = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]).es;
const byId = (jobs, id) => jobs.find((j) => j.id === id);
const MAIN = 'example/tienda-web';

describe('board.json and product.json say the same', () => {
  test('every job of the board is in the product view with the same stage, and the product adds only the jobs of other repositories', () => {
    for (const job of board.jobs) {
      const other = byId(product.jobs, job.id);
      assert.ok(other, `${job.id} is in product.json`);
      assert.equal(other.stage, job.stage, job.id);
      assert.equal(other.repository, MAIN);
    }
    const extra = product.jobs.filter((j) => !byId(board.jobs, j.id));
    assert.deepEqual(extra.map((j) => [j.id, j.repository, j.stage]), [['081-merchant-tax-id', 'example/pagos-api', 'spec']]);
  });

  test('the board is the one of the main repository, in Spanish, and says who merges', () => {
    assert.equal(board.repo, `https://github.com/${MAIN}`);
    assert.equal(board.language, 'es');
    assert.equal(board.auto_merge, true);
    assert.ok(board.metrics.jobs > 0, 'the Calidad popover has data');
  });

  test('the product has the three repositories of the story: the main one, pagos-api with its factory and docs without one', () => {
    assert.deepEqual(product.product.repositories.map((r) => [r.name, r.role, r.factory]), [['tienda-web', 'main', 'installed'], ['pagos-api', 'related', 'installed'], ['docs', 'related', 'not-installed']]);
  });

  test('nothing local leaves the product view: no worktree, no path', () => {
    assert.doesNotMatch(JSON.stringify(product), /worktree|\/home\/|\.worktrees/);
  });
});

describe('the jobs of the story', () => {
  const at = (id) => byId(product.jobs, id);

  test('312 spans 3 repositories and builds pagos-api first; tienda-web and docs come later', () => {
    const j = at('312-payment-history');
    assert.equal(j.stage, 'build');
    assert.deepEqual(j.repos.map((r) => r.name), ['pagos-api', 'tienda-web', 'docs']);
    assert.equal(j.building.repo, 'pagos-api');
    assert.ok(j.repos.every((r) => r.pr === null));
  });

  test('318 spans 2 repositories, in review with a pull request each and the lenses code and ui', () => {
    const j = at('318-email-receipt');
    assert.equal(j.stage, 'review');
    assert.deepEqual(j.repos.map((r) => [r.name, r.pr]), [['tienda-web', 319], ['docs', 23]]);
    assert.deepEqual(Object.keys(j.reviews), ['code', 'ui']);
  });

  test('320 holds the slot of the checks, and 321 waits behind it', () => {
    assert.equal(at('320-cart-button').stage, 'gate');
    assert.equal(product.checks.holder.job, '320-cart-button');
    assert.equal(at('321-cart-total').stage, 'gate');
  });

  test('329 waits for people with a merge order: pagos-api, docs, then the main repository, which the factory merges', () => {
    const j = at('329-shipping-status');
    assert.equal(j.stage, 'awaiting-merge');
    assert.ok(isMultiRepo(j));
    assert.deepEqual(mergeOrder(j).map((e) => [e.name, e.by, e.pr]), [['pagos-api', 'person', 76], ['docs', 'person', 24], ['tienda-web', 'factory', 330]]);
  });

  test('081 is the one job of pagos-api, which has its own factory: it is read only here, with its files in demo/related', () => {
    const j = at('081-merchant-tax-id');
    assert.equal(j.repository, 'example/pagos-api');
    for (const file of ['issue.md', 'intake.md', 'spec.md']) assert.ok(existsSync(new URL(`../factory/demo/related/example/pagos-api/jobs/${j.id}/${file}`, import.meta.url)), file);
    assert.ok(relatedFiles(j).includes('spec.md'));
  });

  test('the board keeps a gate-FAIL round, a code-only job and five merged ones; the waiting scenario has the needs-human job with a PR and the spec-review one', () => {
    assert.ok(board.jobs.some((j) => j.history.some((r) => r.gate === 'FAIL')));
    assert.ok(board.jobs.some((j) => j.agents && Object.keys(j.agents.reviewers).join() === 'code'));
    assert.ok(board.jobs.filter((j) => j.stage === 'merged').length >= 5);
    const waiting = JSON.parse(read('board.waiting.json'));
    assert.ok(waiting.jobs.some((j) => j.stage === 'needs-human' && Number.isInteger(j.pr)));
    assert.ok(waiting.jobs.some((j) => j.stage === 'spec-review'));
    assert.ok(waiting.jobs.every((j) => Array.isArray(j.history)));
  });

  test('the files the drawer asks for exist for the jobs that have a folder: the per-repository checks report of each repository', () => {
    for (const id of ['329-shipping-status', '318-email-receipt']) {
      const job = byId(board.jobs, id);
      for (const file of artifactFiles(job).filter((f) => /^round-1\/checks(?:-[a-z-]+)?\.md$/.test(f))) assert.ok(existsSync(new URL(`../factory/demo/jobs/${id}/${file}`, import.meta.url)), `${id}/${file}`);
    }
  });
});

describe('what the board draws from it', () => {
  const rows = productRows(product, STAGE_COLUMNS);
  const html = boardHtml({ rows, columns: STAGE_COLUMNS, T, card: (j, o) => cardHtml(j, { T, ...o }), view: product, stations: stationsOf(product.jobs), now: Date.parse('2026-11-30T06:30:00Z') });

  test('the ghosts of 312, 318 and 329 are in the rows of the other repositories, in the lane of the stage', () => {
    const ghosts = (name) => rows.find((r) => r.entry.name === name);
    const words = (name, id) => product.jobs.filter((j) => j.id === id).flatMap((j) => ghostsFor(j, ghosts(name), { T })).map((g) => g.text);
    assert.deepEqual(words('pagos-api', '312-payment-history'), ['construyendo acá']);
    assert.deepEqual(words('docs', '312-payment-history'), ['sigue después']);
    assert.deepEqual(words('docs', '318-email-receipt'), ['en review · PR #23']);
    assert.deepEqual(words('pagos-api', '329-shipping-status'), ['te toca · PR #76']);
    assert.ok((html.match(/class="ghost"/g) ?? []).length >= 5);
  });

  test('the read-only card of 081 opens its drawer: its repository has a factory and a checkout', () => {
    assert.match(html, /<article class="card [^"]*ro" data-id="081-merchant-tax-id"/);
    assert.doesNotMatch(html, /<button class="open" data-id="081-merchant-tax-id"[^>]*disabled>/);
  });

  test('the station of the awaiting-merge lane says it is the person\'s turn to merge 2 pull requests', () => {
    assert.match(html, /Te toca · mergear 2 PR/);
  });
});

describe('the variant where people are waited for', () => {
  const waiting = JSON.parse(read('board.waiting.json'));
  const waitingProduct = JSON.parse(read('product.waiting.json'));
  const spec = (product2) => product2.jobs.filter((j) => j.stage === 'spec-review').flatMap((j) => ghostsFor(j, productRows(product2, STAGE_COLUMNS).find((r) => r.entry.name === 'pagos-api'), { T })).map((g) => g.text);

  test('is a subset of the same story: the jobs that need a person, and what explains them', () => {
    assert.deepEqual(waiting.jobs.map((j) => j.id).sort(), ['003-rate-limiting', '301-search-bar', '302-empty-cart', '325-checkout-copy', '329-shipping-status', '335-wishlist']);
    for (const job of waiting.jobs.filter((j) => byId(board.jobs, j.id))) assert.deepEqual(job, byId(board.jobs, job.id), `${job.id} is the same job in both boards`);
    assert.equal(waitingProduct.checks.state, 'free');
    assert.ok(waitingProduct.jobs.every((j) => byId(waiting.jobs, j.id)));
    assert.ok(waiting.jobs.filter((j) => ['spec-review', 'awaiting-merge', 'needs-human'].includes(j.stage)).length >= 4);
  });

  test('at spec review the ghosts come from the plan: pagos-api is in the plan of 335', () => {
    assert.deepEqual(spec(waitingProduct), ['en el plan']);
  });

  test('the page reads it only in the demo, and only for a plain word', () => {
    assert.match(source, /const SCENARIO = DEMO \? new URLSearchParams\(location\.search\)\.get\('scenario'\) \?\? '' : ''/);
    assert.match(source, /\/\^\[a-z\]\{1,20\}\$\/\.test\(SCENARIO\)/);
    assert.match(source, /fetch\(BASE \+ 'board' \+ VARIANT \+ '\.json'/);
  });
});
