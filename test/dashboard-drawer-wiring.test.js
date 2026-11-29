// How the dashboard wires the drawers of boards D and D2: the markup it needs, the three sources a card opens from, and the demo
// data that lets `?demo` show both drawers. The helpers themselves are tested in job-drawer.test.js and product-scope.test.js.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

import { jobSource } from '../factory/product-scope.js';
import { relatedFileUrl } from '../factory/job-drawer.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const source = dashboardSource();
const script = source.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const demo = (name) => JSON.parse(readFileSync(new URL(`../factory/demo/${name}`, import.meta.url), 'utf8'));

describe('the page', () => {
  test('the drawer has the two strips between the header and the summary, hidden until a job needs them', () => {
    assert.match(source, /id="d-source"[^>]*hidden>[\s\S]*?id="d-merge"[^>]*hidden>[\s\S]*?id="d-summary"/);
  });

  test('a job of a related repository is read through the /related route, never from this factory folder, and never by a prefixed id', () => {
    assert.match(script, /relatedFileUrl\(BASE, job, file\)/);
    assert.match(script, /async function load\(job, file, repo = null\)/);
    assert.doesNotMatch(script, /related\/\$\{[^}]*\}\/jobs/, 'the URL shape lives in one place');
  });

  test('one entry point for every card, row and office hotspot: openPartDrawer(repository, rawId)', () => {
    assert.match(script, /function openPartDrawer\(repository, job\)/);
    assert.match(script, /openPartDrawer\(c\.dataset\.repo, c\.dataset\.id\)/);
    assert.match(script, /openPartDrawer\(job\.repository, rawIdOf\(job\)\)/);
  });

  test('the tabs, the polls and the keyboard keep the repository of the open drawer', () => {
    assert.match(script, /openDrawer\(openJob, f\.dataset\.file, openRepo\)/);
    assert.match(script, /openDrawer\(openJob, next, openRepo\)/);
    assert.match(script, /openDrawer\(openJob, openFile, openRepo\)/);
  });

  test('every new text is in en, es and pt', () => {
    const i18n = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
    for (const key of ['hostedPartTitle', 'partOfName', 'hostedStripBody', 'mergeStripLead', 'mergeStripBody', 'openPrIn', 'relatedStripLead', 'relatedStripBody',
      'openRepoBtn', 'readOnlyChip', 'notOnComputer', 'drawerStage', 'drawerRunsIn', 'drawerAgent', 'drawerTask', 'drawerCost', 'drawerVerification', 'drawerBranch',
      'drawerStageValue', 'drawerTaskValue', 'drawerAgentWorking', 'noAutoVerification', 'linkIssueIn', 'linkPrIn', 'linkTaskIn']) {
      for (const lang of ['en', 'es', 'pt']) assert.ok(typeof i18n[lang][key] === 'string' && i18n[lang][key].length > 0, `${lang}.${key}`);
    }
    assert.equal(i18n.es.notOnComputer, 'No está en esta computadora');
    assert.equal(i18n.es.noAutoVerification, 'Sin verificación automática');
  });
});

describe('the demo shows both drawers', () => {
  const product = demo('product.json');
  const job = (id) => product.jobs.find((j) => j.id === id);

  test('product.json is the tienda product: three repositories, main first', () => {
    assert.deepEqual(product.product.repositories.map((r) => [r.name, r.role, r.factory]), [['tienda-web', 'main', 'installed'], ['pagos-api', 'related', 'installed'], ['docs', 'related', 'not-installed']]);
    assert.equal(product.index.available, true);
  });

  test('the pagos-api part has its own factory; the hosted docs part is run by tienda-web (board A shows it at spec)', () => {
    assert.equal(jobSource(job('312-hosted-docs'), product), 'hosted');
    assert.equal(job('312-hosted-docs').stage, 'spec');
    assert.equal(jobSource(job('074-detalle-de-pago'), product), 'related');
  });

  test('the hosted part awaits its merge with PR #41 in docs in board.json, which is where its drawer reads it from (board D2)', () => {
    const hosted = demo('board.json').jobs.find((j) => j.id === '312-hosted-docs');
    assert.equal(hosted.stage, 'awaiting-merge');
    assert.equal(hosted.pr, 41);
  });

  test('the hosted part is also in board.json (this factory runs it) with its files under demo/jobs', () => {
    const hosted = demo('board.json').jobs.find((j) => j.id === '312-hosted-docs');
    assert.equal(hosted.hosted.repo, 'tienda/docs');
    for (const file of ['issue.md', 'spec.md', 'plan.md', 'build.md', 'decision.md', 'round-1/checks.md']) assert.ok(existsSync(new URL(`../factory/demo/jobs/312-hosted-docs/${file}`, import.meta.url)), file);
    assert.match(readFileSync(new URL('../factory/demo/jobs/312-hosted-docs/issue.md', import.meta.url), 'utf8'), /^Checks: /m);
  });

  test('the related files sit at the URL the page asks for', () => {
    for (const file of ['issue.md', 'intake.md', 'spec.md', 'plan.md']) {
      assert.ok(existsSync(new URL(`../factory/${relatedFileUrl('demo/', job('074-detalle-de-pago'), file)}`, import.meta.url)), file);
    }
    assert.ok(!existsSync(new URL(`../factory/${relatedFileUrl('demo/', job('074-detalle-de-pago'), 'build.md')}`, import.meta.url)), 'build.md is still being written');
  });

  test('the ids agree with the tasks view demos', () => {
    for (const file of ['tasks.json', 'tasks-waiting.json']) {
      const parts = demo(file).tasks.flatMap((t) => t.parts);
      for (const id of ['074-detalle-de-pago', '312-hosted-docs']) assert.ok(parts.some((p) => p.job === id), `${file}: ${id}`);
    }
  });
});
