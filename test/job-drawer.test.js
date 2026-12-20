// The drawer of a job (design A3-J): a job that spans several repositories gets a Resumen tab and one tab per repository; a job of
// another factory opens read only, from that checkout. Pure helpers; a job with one repository keeps the drawer it had.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  drawerIdLine, drawerLinksHtml, relatedFileUrl, relatedFiles, relatedStripHtml, relatedSummaryHtml, relatedTabs,
  repoSummaryHtml, repoTabHtml, repoTabsHtml,
} from '../factory/job-drawer.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const source = dashboardSource();
const i18n = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const T = i18n.en;
const ES = i18n.es;
const REPO = 'https://github.com/acme/web';

const repo = (name, extra = {}) => ({ name, slug: `acme/${name}`, main: name === 'web', role: name === 'web' ? 'main' : 'related', changes: '', surfaces: [], acs: [], pr: null, gate: null, checks: name === 'web' ? 'factory' : 'generated', merged: false, ...extra });
const job = (stage, repos, extra = {}) => ({
  id: '312-pay', issue: 312, title: 'Show the payment', stage, round: 1, max_rounds: 3, repository: 'acme/web', branch: 'factory/312-pay', repos,
  started: '2026-11-30T11:00:00Z', updated: '2026-11-30T11:52:00Z', cost_usd: 1.21, models: { builder: 'fable' }, reviews: { code: 'PASS', ui: 'PASS' }, ...extra,
});
const waiting = job('awaiting-merge', [
  repo('api', { pr: 76, gate: 'PASS', checks: 'factory', changes: 'GET /payments/{id}/detail', acs: ['AC-1', 'AC-2'] }),
  repo('docs', { pr: 24, gate: 'PASS', changes: 'Payment history guide', acs: ['AC-5'] }),
  repo('web', { pr: 330, gate: 'PASS', checks: 'factory', changes: 'Detail in the history', acs: ['AC-3', 'AC-4'] }),
], { pr: 330, gate: 'PASS' });
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

describe('the tabs', () => {
  test('Resumen first, then one tab per repository in plan order, each with the dot of its state; the active one is selected', () => {
    const html = repoTabsHtml(waiting, T, { active: 'summary' });
    assert.match(html, /^<div class="repo-tabs" id="repo-tabs" role="tablist" aria-label="Repositories of this job">/);
    const tabs = [...html.matchAll(/<button type="button" class="repo-tab" role="tab" data-tab="([^"]+)" aria-selected="(\w+)" tabindex="(-?\d)">(?:<span class="rd ?([^"]*)" aria-hidden="true"><\/span>)?([^<]+)<\/button>/g)].map((m) => [...m.slice(1, 4), m[4] ?? '', m[5]]);
    assert.deepEqual(tabs, [['summary', 'true', '0', '', 'Summary'], ['api', 'false', '-1', 'you', 'api'], ['docs', 'false', '-1', 'you', 'docs'], ['web', 'false', '-1', 'wait', 'web']]);
    assert.match(repoTabsHtml(waiting, T, { active: 'docs' }), /data-tab="docs" aria-selected="true" tabindex="0"/);
    assert.match(repoTabsHtml(waiting, ES, {}), />Resumen<\/button>/);
  });

  test('a job of one repository has none, and an active tab that is not one falls back to Resumen', () => {
    assert.equal(repoTabsHtml({ id: '1-x', stage: 'build' }, T, {}), '');
    assert.equal(repoTabsHtml(job('build', [repo('web')]), T, {}), '');
    assert.match(repoTabsHtml(waiting, T, { active: 'nope' }), /data-tab="summary" aria-selected="true"/);
  });

  test('a repository name is escaped', () => {
    const evil = job('build', [repo('web'), repo('"><img src=x>')]);
    assert.doesNotMatch(repoTabsHtml(evil, T, {}), /<img/);
  });
});

describe('the summary', () => {
  const html = repoSummaryHtml(waiting, T, { repoUrl: REPO });

  test('stage with the merges that are yours, order, agents and cost', () => {
    assert.match(html, /<dl class="sum">/);
    assert.match(html, /<dt>Stage<\/dt><dd>Awaiting merge · your turn to merge 2 PR<\/dd>/);
    assert.match(html, /<dt>Order<\/dt><dd class="mono">api → docs → web<\/dd>/);
    assert.match(html, /<dt>Agents<\/dt><dd>builder fable · reviewers code, ui<\/dd>/);
    assert.match(html, /<dt>Cost<\/dt><dd>\$1\.21 · 52 min<\/dd>/);
    assert.match(repoSummaryHtml(waiting, ES, { repoUrl: REPO }), /<dd>Awaiting merge · te toca mergear 2 PR<\/dd>/);
    assert.match(repoSummaryHtml(waiting, T, { autoMerge: false }), /your turn to merge 3 PR/);
  });

  test('a worker job names the worker model; an old job still names its builder', () => {
    const w = repoSummaryHtml({ ...waiting, models: { worker: 'opus' } }, T, { repoUrl: REPO });
    assert.match(w, /<dt>Agents<\/dt><dd>worker opus · reviewers code, ui<\/dd>/);
  });

  test('the table: Repo, Changes (with its criteria), Checks and PR with who merges', () => {
    assert.deepEqual([...html.matchAll(/<th>([^<]+)<\/th>/g)].map((m) => m[1]), ['Repo', 'Changes', 'Checks', 'PR']);
    const rows = [...html.matchAll(/<tr data-repo="([^"]+)">([\s\S]*?)<\/tr>/g)].map((m) => [m[1], ...[...m[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => text(c[1]))]);
    assert.deepEqual(rows, [
      ['api', 'api', 'GET /payments/{id}/detail · AC-1, AC-2', '✓ its checks.sh', '#76 · your turn'],
      ['docs', 'docs', 'Payment history guide · AC-5', '✓ generated', '#24 · your turn'],
      ['web', 'web', 'Detail in the history · AC-3, AC-4', '✓ its checks.sh', '#330 · the factory, last'],
    ]);
    assert.match(html, /<span class="pill p-you"><a[^>]*href="https:\/\/github\.com\/acme\/api\/pull\/76"[^>]*>#76 · your turn<\/a><\/span>|<a class="pill p-you" href="https:\/\/github\.com\/acme\/api\/pull\/76"/);
    assert.match(html, /<span class="pill p-mute"><a [^>]*>#330 · the factory, last<\/a>/);
  });

  test('checks pills: own, generated, none, failed, pending; merged pull requests say merged', () => {
    const j = job('gate', [repo('api', { gate: 'PASS', checks: 'none' }), repo('docs', { gate: 'FAIL' }), repo('web')]);
    const cells = [...repoSummaryHtml(j, ES, {}).matchAll(/<tr data-repo="[^"]+"><td[^>]*>[^<]*<\/td><td>[^<]*<\/td><td><span class="pill (p-\w+)">([^<]+)<\/span><\/td>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(cells, [['p-mute', 'sin verificación'], ['p-bad', '✗ falló'], ['p-run', 'pendiente']]);
    const done = job('merged', [repo('api', { pr: 5, merged: true, gate: 'PASS' }), repo('web', { pr: 6, gate: 'PASS' })], { pr: 6 });
    assert.match(repoSummaryHtml(done, T, { repoUrl: REPO }), /#5 · merged/);
    assert.match(repoSummaryHtml(done, T, { repoUrl: REPO }), /#6 · merged/);
  });

  test('no pull request yet, no agents, no cost: a dash or the plain words, never "undefined"', () => {
    const bare = { id: '1-x', stage: 'build', round: 1, repos: [repo('api'), repo('web')] };
    const out = repoSummaryHtml(bare, T, {});
    assert.doesNotMatch(out, /undefined|NaN|null/);
    assert.match(out, /no PR yet/);
  });

  test('every job value is escaped', () => {
    const evil = job('review', [repo('api', { changes: '<img src=x onerror=1>', acs: ['<b>'], pr: 3 }), repo('web')]);
    assert.doesNotMatch(repoSummaryHtml(evil, T, { repoUrl: REPO }), /<img|<b>/);
  });
});

describe('one repository tab', () => {
  test('what it changes, its criteria and surfaces, its checks, its pull request and the diff on GitHub', () => {
    const j = job('awaiting-merge', [repo('api', { pr: 76, gate: 'PASS', checks: 'factory', changes: 'GET /payments/{id}/detail', acs: ['AC-1', 'AC-2'], surfaces: ['api'] }), repo('web', { pr: 330 })]);
    const html = repoTabHtml(j, 'api', T, {});
    assert.match(html, /<dt>Changes<\/dt><dd>GET \/payments\/\{id\}\/detail<\/dd>/);
    assert.match(html, /<dt>Criteria<\/dt><dd>AC-1, AC-2<\/dd>/);
    assert.match(html, /<dt>Surfaces<\/dt><dd>api<\/dd>/);
    assert.match(html, /<dt>Checks<\/dt><dd><span class="pill p-ok">✓ its checks\.sh<\/span><\/dd>/);
    assert.match(html, /<dt>Pull request<\/dt><dd><span class="pill p-you">#76 · your turn<\/span><\/dd>/);
    assert.match(html, /<a class="link" href="https:\/\/github\.com\/acme\/api\/pull\/76" target="_blank" rel="noopener">PR #76 in api<\/a>/);
    assert.match(html, /<a class="link" href="https:\/\/github\.com\/acme\/api\/pull\/76\/files" target="_blank" rel="noopener">Open diff<\/a>/);
  });

  test('without a pull request there is no link, and a repository that is not in the job says nothing', () => {
    const j = job('build', [repo('api'), repo('web')]);
    assert.doesNotMatch(repoTabHtml(j, 'api', T, {}), /<a /);
    assert.equal(repoTabHtml(j, 'nope', T, {}), '');
    assert.equal(repoTabHtml({ id: '1-x', stage: 'build' }, 'api', T, {}), '');
  });

  test('a slug that is not owner/name never becomes a link', () => {
    const j = job('review', [repo('api', { pr: 7, slug: 'javascript:alert(1)' }), repo('web')]);
    assert.doesNotMatch(repoTabHtml(j, 'api', T, {}), /href/);
    assert.doesNotMatch(repoSummaryHtml(j, T, {}), /href/);
  });
});

describe('the header of the drawer', () => {
  test('a job with several repositories says how many and which round; one with one repository keeps its line', () => {
    assert.equal(drawerIdLine(waiting, T), '312-pay · 3 repos · round 1/3');
    assert.equal(drawerIdLine({ id: '1-x', branch: 'factory/1-x', stage: 'build' }, T), '1-x · factory/1-x · build');
  });

  test('the links: the issue and one pull request per repository, with its name', () => {
    const html = drawerLinksHtml(waiting, REPO, T);
    assert.match(html, /href="https:\/\/github\.com\/acme\/web\/issues\/312"[^>]*>Issue #312</);
    for (const [slug, n] of [['api', 76], ['docs', 24], ['web', 330]]) assert.match(html, new RegExp(`href="https://github\\.com/acme/${slug}/pull/${n}"[^>]*>PR #${n} in ${slug}<`));
    assert.match(drawerLinksHtml({ id: '1-x', issue: 4, pr: 9, stage: 'review' }, REPO, T), /Issue #4[\s\S]*PR #9/);
    assert.equal(drawerLinksHtml(waiting, 'not a repo', T).includes('/pull/'), true, 'the repositories carry their own slug');
  });
});

describe('a job of another factory, read only', () => {
  const other = { id: '081-tax', issue: 81, title: 'Validate the tax id', stage: 'spec', round: 1, max_rounds: 3, repository: 'acme/api', started: '2026-11-30T11:57:00Z', updated: '2026-11-30T11:59:00Z', cost_usd: 0.09 };
  const ctx = { repositories: [{ repo: 'acme/api', name: 'api' }] };

  test('the strip says it, in the words of the board, with a link the desktop turns into "open that repository"', () => {
    const strip = relatedStripHtml(other, ctx, T);
    assert.equal(strip.tone, 'blue');
    assert.match(strip.html, /<b>Documents of api<\/b>, read from its checkout on this computer\. Read only/);
    assert.match(strip.html, /<a class="btn" data-open-repo="acme\/api" href="https:\/\/github\.com\/acme\/api" target="_blank" rel="noopener">Open api<\/a>/);
    assert.match(relatedStripHtml(other, ctx, ES).html, /Documentos de api<\/b>, leídos de su checkout/);
  });

  test('a repository that is not a slug has no link, and its name is escaped', () => {
    const bad = relatedStripHtml({ ...other, repository: '"><img src=x>' }, {}, T);
    assert.doesNotMatch(bad.html, /<img|data-open-repo/);
  });

  test('the summary: stage and round, the agent when it works, the cost', () => {
    const html = relatedSummaryHtml({ ...other, agents: undefined }, ctx, T, Date.parse('2026-11-30T12:00:00Z'));
    assert.match(html, /<dt>Stage<\/dt><dd>Spec · round 1 of 3<\/dd>/);
    assert.match(html, /<dt>Cost<\/dt><dd class="mono">\$0\.09<\/dd>/);
  });

  test('the files: only those directly in the job folder, the route url, and only the ones that exist', () => {
    const j = { ...other, round: 2, history: [{}, {}] };
    const files = relatedFiles(j);
    assert.ok(files.includes('spec.md') && files.every((f) => !f.includes('/')), 'no round folders: the route does not serve them');
    assert.equal(relatedFileUrl('demo/', other, 'spec.md'), 'demo/related/acme/api/jobs/081-tax/spec.md');
    assert.equal(relatedFileUrl('', { ...other, repository: 'acme/a b' }, 'spec.md'), 'related/acme/a%20b/jobs/081-tax/spec.md');
    assert.deepEqual(relatedTabs(other, (f) => f === 'issue.md' || f === 'spec.md'), [{ file: 'issue.md', missing: false }, { file: 'spec.md', missing: false }]);
    assert.deepEqual(relatedTabs({ ...other, stage: 'build' }, () => false), [{ file: 'build.md', missing: true }], 'the builder writes build.md while the drawer is open');
  });
});

describe('wired into the page', () => {
  const js = source.match(/<script type="module">([\s\S]*?)<\/script>/)[1];

  test('the page has the strip, the tabs and the summary between the header and the files', () => {
    const order = ['id="d-strip"', 'id="d-tabs"', 'id="d-summary"', 'id="files"', 'id="doc"'].map((s) => source.indexOf(s));
    assert.ok(order.every((n) => n > 0), 'all there');
    assert.deepEqual([...order].sort((a, b) => a - b), order);
  });

  test('tabs are drawn and listened to; related drawers read from the route; a card of another factory opens one', () => {
    assert.match(js, /repoTabsHtml\(/);
    assert.match(js, /repoSummaryHtml\(/);
    assert.match(js, /repoTabHtml\(/);
    assert.match(js, /\$\('d-tabs'\)\.addEventListener\('click'/);
    assert.match(js, /relatedFileUrl\(BASE,/);
    assert.match(js, /matches\?\.\('\.card\.ro'\)[\s\S]{0,160}openDrawer\(c\.dataset\.id, null, c\.dataset\.ref\)/);
  });

  test('the per-repository files are served from the same folder as the job files, only when allowlisted', () => {
    assert.match(js, /filesOf\(job\)\.includes\(file\)/);
  });

  test('the words exist in en, es and pt', () => {
    const keys = ['tabSummary', 'tabsAria', 'drawerIdRepos', 'drawerStage', 'drawerOrder', 'drawerAgents', 'drawerCost', 'drawerYourMerge', 'thRepo', 'thChanges', 'thChecks', 'thPr',
      'ckOwn', 'ckGenerated', 'ckFail', 'ckNone', 'ckPending', 'prYours', 'prFactory', 'prMerged', 'prPlain', 'prNone', 'prIn', 'tabOpenDiff', 'relatedStripLead', 'relatedStripBody', 'openRepoBtn'];
    for (const lang of ['en', 'es', 'pt']) for (const key of keys) assert.ok(i18n[lang][key]?.trim(), `${lang}.${key}`);
  });

  test('the summary table, the tabs and the pills are styled', () => {
    for (const rule of [/\.repo-tab\[aria-selected="true"\]/, /\.rsum th/, /\.pill\.p-you/, /\.sum \{/, /\.strip\.blue/]) assert.match(source, rule);
  });
});
