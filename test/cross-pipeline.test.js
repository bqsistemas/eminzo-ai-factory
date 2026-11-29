// "Pipeline for cross-repo task" (design board A): pick a cross-repo task and see one row of seven stages per repository.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { crossChoices, crossPipelineHtml, crossStats } from '../factory/cross-pipeline.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const source = dashboardSource();
const i18n = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const script = source.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const T = i18n.en;
const repo = (name, extra = {}) => ({ repo: `tienda/${name}`, name, role: 'related', checkout: 'ok', factory: 'installed', ...extra });
const product = { main: 'tienda/tienda-web', repositories: [repo('tienda-web', { role: 'main' }), repo('pagos-api'), repo('docs', { factory: 'not-installed' })] };
const part = (repository, job, stage, extra = {}) => ({ repository, job, stage, kind: 'delegated', waits: [], working: false, ...extra });
const tasks = {
  product,
  tasks: [{
    origin: { repo: 'tienda/tienda-web', issue: 312, title: 'Mostrar el detalle del pago' }, status: 'open',
    parts: [
      part('tienda/pagos-api', '074', 'build', { working: true }),
      part('tienda/tienda-web', '312', 'spec', { waits: [{ repo: 'tienda/pagos-api', issue: 74, state: 'waiting' }], approved: true }),
      part('tienda/docs', '312-hosted-docs', 'spec', { hosted: true, waits: [{ repo: 'tienda/pagos-api', issue: 74, state: 'waiting' }] }),
    ],
    minutes: { elapsed: { work: 12, wait: 40 }, effort: { work: 74, wait: 78 } },
  }, { origin: { repo: 'tienda/tienda-web', issue: 318, title: '<img src=x onerror=1>' }, status: 'open', parts: [part('tienda/tienda-web', '318', 'review')] },
  { origin: { repo: 'tienda/tienda-web', issue: 400, title: 'Done' }, status: 'done', parts: [part('tienda/tienda-web', '400', 'merged')] }],
};

describe('the choices of the select', () => {
  test('one per open cross-repo task, with its number and title', () => {
    assert.deepEqual(crossChoices(tasks).map((c) => [c.value, c.label]), [['task:312', '#312 Mostrar el detalle del pago'], ['task:318', '#318 <img src=x onerror=1>']]);
    assert.deepEqual(crossChoices(null), []);
  });
});

describe('the chips of the task', () => {
  test('repositories, total duration (work plus waiting), waiting time and jobs active', () => {
    assert.deepEqual(crossStats(tasks.tasks[0]), { repos: 3, minutes: 52, waiting: 40, active: 1, parts: 3 });
    assert.deepEqual(crossStats(tasks.tasks[1]), { repos: 1, minutes: null, waiting: null, active: 0, parts: 1 });
  });
});

describe('the markup', () => {
  const out = crossPipelineHtml({ tasks, value: 'task:312', T });

  test('a title and four chips', () => {
    assert.match(out.header, /#312<\/span> Mostrar el detalle del pago/);
    for (const chip of ['3 repositories', 'Total duration 52 min', '40 min waiting', '1 of 3 jobs active']) assert.ok(out.header.includes(chip), chip);
  });

  test('a row per part, the main repository first, each with seven stages', () => {
    const rows = [...out.rows.matchAll(/<div class="xp-row" data-repo="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(rows, ['tienda/tienda-web', 'tienda/pagos-api', 'tienda/docs']);
    assert.equal((out.rows.match(/class="xp-chev"/g) ?? []).length, 21);
  });

  test('done before the stage; the stage is running, waiting for another repository or for a person; pending after', () => {
    const rowOf = (name) => out.rows.split('<div class="xp-row"').find((r) => r.includes(`data-repo="tienda/${name}"`));
    const states = (row) => [...row.matchAll(/data-state="(\w*)"/g)].map((m) => m[1]);
    assert.deepEqual(states(rowOf('tienda-web')), ['done', 'wait', '', '', '', '', '']);
    assert.deepEqual(states(rowOf('pagos-api')), ['done', 'done', 'now', '', '', '', '']);
    assert.match(rowOf('pagos-api'), /data-stage="build" data-state="now"[^>]*><b>Build<\/b><small>running<\/small>/);
    assert.match(rowOf('tienda-web'), /data-stage="spec" data-state="wait"[^>]*><b>Spec<\/b><small>waiting<\/small>/);
    assert.match(rowOf('tienda-web'), /data-stage="intake" data-state="done"[^>]*><b>Intake<\/b><small>✓<\/small>/);
    assert.match(rowOf('tienda-web'), /data-stage="build" data-state=""[^>]*><b>Build<\/b><small>○<\/small>/);
  });

  test('every value is escaped; an unknown value has no pipeline', () => {
    const evil = crossPipelineHtml({ tasks, value: 'task:318', T });
    assert.doesNotMatch(evil.header + evil.rows, /<img/);
    assert.equal(crossPipelineHtml({ tasks, value: 'task:999', T }), null);
    assert.equal(crossPipelineHtml({ tasks: null, value: 'task:312', T }), null);
  });
});

describe('texts and wiring', () => {
  test('en, es and pt have the texts', () => {
    for (const lang of ['en', 'es', 'pt']) for (const key of ['crossNow', 'crossWait', 'crossYou', 'pipelineCrossTitle', 'pipelineCrossTask']) assert.ok(i18n[lang][key], `${lang}.${key}`);
    assert.equal(i18n.es.crossWait, 'en espera');
    assert.equal(i18n.es.pipelineCrossTitle, 'Pipeline de la tarea multi-repo');
  });
  test('the dashboard offers the cross-repo tasks in the select of the product scope and keeps single jobs as today', () => {
    assert.match(script, /from '\.\/cross-pipeline\.js'/);
    assert.match(script, /crossChoices\(/);
    assert.match(script, /crossPipelineHtml\(/);
    assert.match(script, /<optgroup/);
  });
});
