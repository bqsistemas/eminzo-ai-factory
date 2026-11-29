// The drawer of a job that is not a plain job of the open repository (boards D and D2): a part hosted by this factory in a repository
// without one, and a job of a related repository with its own factory, read only. Pure helpers (factory/job-drawer.js).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  drawerIdLine, drawerLinksHtml, drawerStrips, drawerSummaryHtml, drawerTitle, partTitle, relatedFileUrl, relatedFiles, relatedTabs, taskOf,
} from '../factory/job-drawer.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const i18n = JSON.parse(dashboardSource().match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const T = i18n.en;
const XSS = '"><img src=x onerror=alert(1)>';

const repositories = [
  { repo: 'acme/tienda-web', name: 'tienda-web', role: 'main', checkout: 'ok', factory: 'installed' },
  { repo: 'acme/pagos-api', name: 'pagos-api', role: 'related', checkout: 'ok', factory: 'installed' },
  { repo: 'acme/docs', name: 'docs', role: 'related', checkout: 'ok', factory: 'not-installed' },
];
const NOW = Date.parse('2026-11-28T12:00:00Z');
const hosted = {
  id: '312-hosted-docs', issue: 312, pr: 41, title: 'Show the payment detail (docs part)', stage: 'awaiting-merge', round: 1, max_rounds: 3, branch: 'factory/312-hosted-docs',
  executed_by: 'acme/tienda-web', hosted: { repo: 'acme/docs', name: 'docs' }, gate_verification: 'none', cost_usd: 0.31, cost_status: 'available',
  started: '2026-11-28T11:00:00Z', repository: 'acme/docs',
};
const related = {
  id: '074-detalle-de-pago', issue: 74, title: 'Expose the detail of each payment', stage: 'build', round: 1, max_rounds: 3, repository: 'acme/pagos-api',
  origin: { repo: 'acme/tienda-web', issue: 312 }, cost_usd: 0.64, cost_status: 'available', started: '2026-11-28T11:29:00Z', reviews: {}, agents: { builder: 'sonnet' },
};
const tasks = {
  product: { main: 'acme/tienda-web', repositories },
  tasks: [{ origin: { repo: 'acme/tienda-web', issue: 312, title: 'Show it' }, parts: [
    { repository: 'acme/pagos-api', job: '074-detalle-de-pago', step: 1, steps: 3, role: 'provides' },
    { repository: 'acme/docs', job: '312-hosted-docs', step: 3, steps: 3, role: 'consumes', hosted: true },
    { repository: 'acme/tienda-web', job: '312-main', step: 2, steps: 3, role: 'main' },
  ] }],
};
const ctxOf = (job) => ({ main: 'acme/tienda-web', repositories, ...taskOf(tasks, job.repository, job.id) });

describe('the title of a hosted part', () => {
  test('puts the part first and drops the "(docs part)" suffix at display time, never in the data', () => {
    assert.equal(partTitle(hosted, T), 'Part docs · Show the payment detail');
    assert.equal(drawerTitle(hosted, 'hosted', T), 'Part docs · Show the payment detail');
    assert.equal(hosted.title, 'Show the payment detail (docs part)', 'job.json stays as it is');
  });

  test('a title without the suffix, or with another part name in it, is kept whole', () => {
    assert.equal(partTitle({ ...hosted, title: 'Show it' }, T), 'Part docs · Show it');
    assert.equal(partTitle({ ...hosted, title: 'Show it (api part)' }, T), 'Part docs · Show it (api part)');
  });

  test('a job of any other kind keeps its own title', () => {
    assert.equal(drawerTitle(related, 'related', T), 'Expose the detail of each payment');
    assert.equal(drawerTitle({ id: '001-a' }, 'own', T), '001-a');
  });
});

describe('the mono line and the links of the header', () => {
  test('hosted: the id and the repository it is a part of; related: the id and the repository', () => {
    assert.equal(drawerIdLine(hosted, 'hosted', ctxOf(hosted), T), '312-hosted-docs · part of docs');
    assert.equal(drawerIdLine(related, 'related', ctxOf(related), T), '074-detalle-de-pago · pagos-api');
  });

  test('an own job keeps id, branch and stage', () => {
    assert.equal(drawerIdLine({ id: '001-a', branch: 'factory/001-a', stage: 'build' }, 'own', {}, T), '001-a · factory/001-a · build');
  });

  test('hosted: the PR in docs and the task in tienda-web, never a main pull request', () => {
    const html = drawerLinksHtml(hosted, 'hosted', 'https://github.com/acme/tienda-web', T);
    assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ['https://github.com/acme/docs/pull/41', 'https://github.com/acme/tienda-web/issues/312']);
    assert.match(html, /PR #41 in docs/);
    assert.match(html, /Task #312 in tienda-web/);
  });

  test('related: the issue in its repository and the task of the repository that delegated it', () => {
    const html = drawerLinksHtml(related, 'related', 'https://github.com/acme/pagos-api', T);
    assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), ['https://github.com/acme/pagos-api/issues/74', 'https://github.com/acme/tienda-web/issues/312']);
    assert.match(html, /Issue #74 in pagos-api/);
    assert.match(html, /Task #312 in tienda-web/);
  });
});

describe('the strips', () => {
  test('hosted: a teal strip says who runs it and where the branch and the pull request are', () => {
    const { source, merge } = drawerStrips(hosted, 'hosted', ctxOf(hosted), T);
    assert.equal(source.tone, 'teal');
    assert.match(source.html, /<b>Run by tienda-web\.<\/b>/);
    assert.match(source.html, /docs has no factory/);
    assert.match(source.html, /the pull request are in docs/);
    assert.equal(merge.tone, 'amber');
    assert.match(merge.html, /<b>Waiting for a person:<\/b> the factory never merges a hosted part\. Someone at docs reviews and merges PR #41\./);
    assert.match(merge.html, /<a class="btn primary" href="https:\/\/github\.com\/acme\/docs\/pull\/41" target="_blank" rel="noopener">Open PR #41 in docs<\/a>/);
  });

  test('hosted: the amber strip only while the part awaits its merge, and only with a pull request', () => {
    for (const stage of ['build', 'gate', 'review', 'merged']) assert.equal(drawerStrips({ ...hosted, stage }, 'hosted', ctxOf(hosted), T).merge, null, stage);
    assert.equal(drawerStrips({ ...hosted, pr: null }, 'hosted', ctxOf(hosted), T).merge, null);
    assert.ok(drawerStrips({ ...hosted, pr: null }, 'hosted', ctxOf(hosted), T).source, 'the teal strip stays');
  });

  test('related: a blue strip with the source, "read only" and a link that the desktop can intercept', () => {
    const { source, merge } = drawerStrips(related, 'related', ctxOf(related), T);
    assert.equal(merge, null);
    assert.equal(source.tone, 'blue');
    assert.match(source.html, /<b>Documents of pagos-api<\/b>, read from its checkout on this computer\. Read only/);
    assert.match(source.html, /<a class="btn" data-open-repo="acme\/pagos-api" href="https:\/\/github\.com\/acme\/pagos-api" target="_blank" rel="noopener">Open pagos-api<\/a>/);
  });

  test('a job of the open repository has no strip', () => {
    assert.deepEqual(drawerStrips({ id: '001-a', stage: 'build' }, 'own', {}, T), { source: null, merge: null });
  });

  test('nothing the data says is markup', () => {
    const evil = { ...hosted, hosted: { repo: 'acme/docs', name: XSS }, pr: 41 };
    const html = [drawerStrips(evil, 'hosted', { main: XSS, repositories: [{ repo: 'acme/docs', name: XSS }] }, T), drawerSummaryHtml(evil, 'hosted', { main: XSS, repositories }, T, NOW)]
      .map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join('');
    assert.doesNotMatch(html, /<img/);
  });
});

describe('the summary', () => {
  test('hosted (board D2): stage and round, who runs it, the task step, cost, verification and branch', () => {
    const html = drawerSummaryHtml(hosted, 'hosted', ctxOf(hosted), T, NOW);
    assert.match(html, /<dt>Stage<\/dt><dd>Awaiting merge · round 1 of 3<\/dd>/);
    assert.match(html, /<dt>Runs in<\/dt><dd>tienda-web<\/dd>/);
    assert.match(html, /<dt>Task<\/dt><dd>#312, step 3 of 3 · consumes<\/dd>/);
    assert.match(html, /<dt>Cost<\/dt><dd class="mono">\$0\.31<\/dd>/);
    assert.match(html, /<dt>Verification<\/dt><dd><span class="vchip warn">No automatic verification<\/span><\/dd>/);
    assert.match(html, /<dt>Branch<\/dt><dd class="mono"><a [^>]*href="https:\/\/github\.com\/acme\/docs\/tree\/factory%2F312-hosted-docs"[^>]*>factory\/312-hosted-docs<\/a><\/dd>/);
  });

  test('hosted with checks: no chip', () => {
    assert.doesNotMatch(drawerSummaryHtml({ ...hosted, gate_verification: undefined }, 'hosted', ctxOf(hosted), T, NOW), /Verification|vchip/);
  });

  test('related (board D): stage, the agent at work and for how long, the task step, cost', () => {
    const html = drawerSummaryHtml(related, 'related', ctxOf(related), T, NOW);
    assert.match(html, /<dt>Stage<\/dt><dd>Build · round 1 of 3<\/dd>/);
    assert.match(html, /<dt>Agent<\/dt><dd>Builder working · 31 min<\/dd>/);
    assert.match(html, /<dt>Task<\/dt><dd>#312, step 1 of 3 · provides<\/dd>/);
    assert.match(html, /<dt>Cost<\/dt><dd class="mono">\$0\.64<\/dd>/);
    assert.doesNotMatch(html, /Runs in|Verification|Branch/);
  });

  test('without a task for the part the Task row is omitted; a main or independent part has no role word', () => {
    assert.doesNotMatch(drawerSummaryHtml(related, 'related', { main: 'acme/tienda-web', repositories }, T, NOW), /<dt>Task<\/dt>/);
    const main = { ...related, repository: 'acme/tienda-web', id: '312-main' };
    assert.match(drawerSummaryHtml(main, 'related', ctxOf(main), T, NOW), /<dd>#312, step 2 of 3<\/dd>/);
  });

  test('no agent running: no Agent row; an unknown cost says so', () => {
    const html = drawerSummaryHtml({ ...related, stage: 'needs-human', cost_usd: null, cost_status: 'unavailable' }, 'related', ctxOf(related), T, NOW);
    assert.doesNotMatch(html, /<dt>Agent<\/dt>/);
    assert.match(html, /<dt>Cost<\/dt><dd class="mono">Cost unavailable<\/dd>/);
  });

  test('the Spanish dictionary says it with the board wording', () => {
    const es = i18n.es;
    assert.equal(partTitle(hosted, es), 'Parte docs · Show the payment detail');
    assert.match(drawerStrips(hosted, 'hosted', ctxOf(hosted), es).merge.html, /Abrir PR #41 en docs/);
    assert.match(drawerStrips(related, 'related', ctxOf(related), es).source.html, /Abrir pagos-api/);
    assert.match(drawerSummaryHtml(hosted, 'hosted', ctxOf(hosted), es, NOW), /Sin verificación automática/);
  });
});

describe('the files of a related repository', () => {
  test('they are read through a relative URL of the page, one path segment at a time', () => {
    assert.equal(relatedFileUrl('', related, 'spec.md'), 'related/acme/pagos-api/jobs/074-detalle-de-pago/spec.md');
    assert.equal(relatedFileUrl('demo/', related, 'spec.md'), 'demo/related/acme/pagos-api/jobs/074-detalle-de-pago/spec.md');
    assert.equal(relatedFileUrl('', { ...related, repository: 'a/b c' }, 'spec.md'), 'related/a/b%20c/jobs/074-detalle-de-pago/spec.md');
  });

  test('the candidates are only the files directly in the job folder (the route serves nothing deeper)', () => {
    assert.deepEqual(relatedFiles({ ...related, stage: 'review', round: 2, history: [{}] }), ['issue.md', 'intake.md', 'spec.md', 'plan.md', 'build.md', 'decision.md', 'merge-checks.md']);
  });

  test('the tabs list only the files that exist; build.md shows dashed while the builder is still writing it', () => {
    const exists = (names) => (f) => names.includes(f);
    assert.deepEqual(relatedTabs(related, exists(['issue.md', 'intake.md', 'spec.md', 'plan.md'])), [
      { file: 'issue.md', missing: false }, { file: 'intake.md', missing: false }, { file: 'spec.md', missing: false }, { file: 'plan.md', missing: false }, { file: 'build.md', missing: true },
    ]);
    assert.deepEqual(relatedTabs({ ...related, stage: 'review' }, exists(['issue.md', 'spec.md'])).map((t) => t.file), ['issue.md', 'spec.md']);
    assert.deepEqual(relatedTabs(related, exists(['issue.md', 'build.md'])).map((t) => [t.file, t.missing]), [['issue.md', false], ['build.md', false]]);
  });
});

describe('the task of a part', () => {
  test('taskOf joins the part by repository and raw job id', () => {
    assert.equal(taskOf(tasks, 'acme/docs', '312-hosted-docs').part.step, 3);
    assert.equal(taskOf(tasks, 'acme/docs', '312-hosted-docs').task.origin.issue, 312);
    assert.equal(taskOf(tasks, 'acme/docs', '999-other'), null);
    assert.equal(taskOf(null, 'acme/docs', '312-hosted-docs'), null);
  });
});
