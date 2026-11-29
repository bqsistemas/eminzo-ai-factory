// The dashboard's Cross-repo tasks view: pure helpers (factory/cross-repo-view.js) and how dashboard.html/js wire them.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { VIEW_KEY, effectiveView, formatMinutes, hasTasksView, impactOrder, kpisOf, tasksViewHtml } from '../factory/cross-repo-view.js';
import { crossRepoTasks } from '../factory/lib/state/cross-repo.js';
import { NOW, crossRepoFixture } from './helpers/cross-repo-fixture.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const source = dashboardSource();
const i18n = JSON.parse(source.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const script = source.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const T = i18n.en;

const real = () => {
  const f = crossRepoFixture();
  return crossRepoTasks(f.root, { env: f.env, now: NOW });
};
const part = (extra = {}) => ({ repository: 'acme/api', job: '007-x', title: 't', stage: 'build', kind: 'delegated', waits: [], cost_usd: 1, cost_status: 'available', ...extra });
const task = (extra = {}) => ({
  origin: { repo: 'acme/web', issue: 1, title: 'T' }, status: 'open', parts: [part()], inbox: [], minutes: { elapsed: { work: 5, wait: 70 }, effort: { work: 9, wait: 99 } }, cost_by_repository: [], failures: [], from_this_computer: true, ...extra,
});
const repos = (...r) => r.map(([repo, role, checkout]) => ({ repo, role, checkout }));
const withTasks = (...tasks) => ({ schema: 1, product: { main: 'acme/web', repositories: repos(['acme/web', 'main', 'ok'], ['acme/api', 'related', 'ok']) }, index: { available: true }, tasks });

describe('when the view applies', () => {
  test('only with a readable index and a product with related repositories', () => {
    assert.equal(hasTasksView(withTasks()), true);
    assert.equal(hasTasksView({ ...withTasks(), index: { available: false, reason: 'missing' } }), false);
    assert.equal(hasTasksView({ ...withTasks(), product: { repositories: repos(['acme/web', 'main', 'ok']) } }), false);
    // related repositories without a checkout here (missing, mismatch) do not count: there is nothing of them to cross
    assert.equal(hasTasksView({ ...withTasks(), product: { repositories: repos(['acme/web', 'main', 'ok'], ['acme/api', 'related', 'missing'], ['acme/x', 'related', 'mismatch']) } }), false);
    assert.equal(hasTasksView(null), false);
    assert.equal(hasTasksView({}), false);
  });

  test('the stored choice applies only when the view does; anything else is the board', () => {
    assert.equal(effectiveView('tasks', withTasks()), 'tasks');
    assert.equal(effectiveView('tasks', null), 'board');
    assert.equal(effectiveView('tasks', { ...withTasks(), index: { available: false } }), 'board');
    assert.equal(effectiveView('board', withTasks()), 'board');
    assert.equal(effectiveView('<script>', withTasks()), 'board');
    assert.equal(typeof VIEW_KEY, 'string');
    assert.notEqual(VIEW_KEY, 'eminzo-dashboard-scope');
  });

  test('minutes read as minutes, then as hours and minutes', () => {
    assert.deepEqual([0, 45, 59.6, 60, 125, -3, 'x'].map(formatMinutes), ['0 min', '45 min', '1 h', '1 h', '2 h 5 min', '0 min', '0 min']);
  });
});

describe('tasksViewHtml', () => {
  test('a real answer renders the inbox before the cards and one card per task plus the loose jobs and the note about this computer', () => {
    const html = tasksViewHtml({ view: real(), T });
    const inbox = html.indexOf('class="inbox"');
    assert.ok(inbox >= 0 && inbox < html.indexOf('class="req"') && html.indexOf('class="req"') < html.indexOf('class="tasks-note'));
    assert.equal((html.match(/<section class="req"/g) ?? []).length, 3);
    assert.match(html, /From this computer/);
    assert.match(html, /Waiting for a person · 7/, 'seven things wait on a person in the fixture');
    for (const kind of ['approve-spec', 'merge', 'redo-plan', 'close-part', 'origin-unverified', 'decide']) assert.match(html, new RegExp(`data-kind="${kind}"`), kind);
  });

  test('a hosted part says who runs it and where its PR is', () => {
    const html = tasksViewHtml({ view: real(), T });
    assert.match(html, /Run by web/);
    assert.match(html, /href="https:\/\/github\.com\/acme\/docs\/pull\/3"/);
    assert.match(html, /href="https:\/\/github\.com\/acme\/api\/pull\/12"/);
  });

  test('every value is escaped: hostile titles, repositories, jobs, notes and states never become markup', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const html = tasksViewHtml({
      T,
      view: withTasks(task({
        origin: { repo: 'acme/web', issue: 1, title: evil },
        parts: [part({ repository: evil, job: evil, stage: evil, kind: evil, waits: [{ repo: evil, issue: 1, state: evil, since: null }], pr: 4, pr_repo: evil, executed_by: evil })],
        inbox: [{ kind: evil, repository: evil, job: evil, text: evil }],
        cost_by_repository: [{ repository: evil, cost_usd: 1, note: evil }],
        failures: [{ repository: evil, job: evil, reason: evil, cross_repo: true }],
        status: evil,
      })),
    });
    assert.ok(!html.includes('<img'), html);
    assert.ok(!html.includes('onerror=alert(1)>'));
    assert.match(html, /&lt;img/);
  });

  test('an unsafe repository slug is text, never a link', () => {
    const html = tasksViewHtml({ T, view: withTasks(task({ origin: { repo: 'javascript:alert(1)//x', issue: 1, title: null } })) });
    assert.ok(!html.includes('href="javascript'), html);
  });

  test('no tasks: an empty inbox and a message, not a blank page', () => {
    const html = tasksViewHtml({ view: withTasks(), T });
    assert.ok(!html.includes('class="inbox"'), 'nothing waits on a person: no inbox box');
    assert.match(html, /No cross-repo tasks on this computer yet/);
    assert.doesNotThrow(() => tasksViewHtml({ view: null, T }));
  });

  test('it renders in every language the dashboard has', () => {
    for (const lang of ['en', 'es', 'pt']) {
      const html = tasksViewHtml({ view: real(), T: i18n[lang] });
      assert.ok(!/undefined|\{\w+\}/.test(html), `${lang}: a missing key or an unfilled slot`);
    }
  });
});

describe('i18n and wiring', () => {
  const KEYS = Object.keys(i18n.en).filter((k) => /^(view|tasks)/.test(k));
  test('en, es and pt have the same non-empty view and task keys', () => {
    assert.ok(KEYS.length >= 120);
    for (const lang of ['en', 'es', 'pt']) for (const key of KEYS) assert.ok(typeof i18n[lang][key] === 'string' && i18n[lang][key].length > 0, `${lang}.${key}`);
  });

  test('the header has a hidden view switch with two buttons, and the page a hidden tasks container', () => {
    assert.match(source, /<span class="scope-switch" id="view-switch" role="group"[^>]*hidden>[\s\S]*?id="view-board"[\s\S]*?id="view-tasks"[\s\S]*?<\/span>/);
    assert.match(source, /<main class="tasks" id="tasks-view"[^>]*hidden><\/main>/);
  });

  test('the module fetches tasks.json (in the demo from demo/), remembers the view inside try/catch and re-renders only on a text change', () => {
    assert.match(script, /fetch\(BASE \+ TASKS_FILE/);
    assert.match(script, /const TASKS_FILE = [^;]*'tasks-waiting\.json'[^;]*'tasks\.json'/);
    assert.match(script, /from '\.\/cross-repo-view\.js'/);
    assert.match(script, /try \{[^}]*localStorage\.(get|set)Item\(VIEW_KEY/);
    assert.match(script, /text !== lastTasksText/);
  });
});

describe('the demo fixtures reproduce boards B and B2', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (name) => { const raw = readFileSync(new URL(`../factory/demo/${name}`, import.meta.url), 'utf8'); return { raw, view: JSON.parse(raw) }; };
  const strip = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  test('tasks.json is board B: tasks #312 and #318, a loose job, tienda-web at its limit, 3 agents and 1 check', () => {
    const { raw, view } = read('tasks.json');
    assert.equal(view.schema, 1);
    assert.equal(hasTasksView(view), true);
    assert.ok(!/\/Users\/|\/tmp\/|\.worktrees/.test(raw));
    assert.deepEqual(kpisOf(view), { tasks: 2, working: 4, repoWait: 2, person: 0, agents: 3 });
    assert.deepEqual(view.tasks.map((t) => [t.origin.issue, t.parts.length]), [[312, 3], [318, 2]]);
    assert.deepEqual(view.capacity, [{ repo: 'tienda/tienda-web', limit: 3, active: 3, hosted: 1 }, { repo: 'tienda/pagos-api', limit: 3, active: 1, hosted: 0 }]);
    assert.equal(view.loose_jobs[0].job, '320-boton-carrito');
    const text = strip(tasksViewHtml({ view, T: i18n.es, live: 'En vivo · actualizado ahora' }));
    for (const w of ['tienda-web está al tope', 'docs no tiene la factory', '#312 Mostrar el detalle del pago en el historial 1 trabajando · 2 en espera 0 de 3 mergeados 52 min, 40 en espera $0.93',
      '#318 Enviar el comprobante de pago por email 2 trabajando 0 de 2 mergeados 44 min $1.49', 'provee · issue #74', 'principal · issue #312', 'principal · issue #318 · PR #319', 'Run by tienda-web · sin issue',
      'Build · ronda 1 de 3 Builder trabajando · 31 min', 'Espera al paso 1 Plan aprobado · sin agente · 40 min', 'Espera al paso 1 Sin agente · 38 min', 'Review · ronda 1 de 3 Code reviewer trabajando · 3 min',
      'Jobs sueltos', 'issue #320 · Corregir el botón del carrito', 'Gate · ronda 1 de 3 Checks corriendo · 1 min', '3 corriendo sin tope · 1 check corriendo', '3 de 3 jobs · 1 es de docs', '1 de 3 jobs', 'usa el cupo de tienda-web',
      'Builder · pagos-api #312 Builder · docs, run by tienda-web #318 Code reviewer · tienda-web #318 Gate · tienda-web · checks #320', 'sin factory · lo corre tienda-web']) assert.ok(text.includes(w), w);
  });

  test('tasks-waiting.json is board B2: four things wait for a person, ordered by impact, and the machine is free', () => {
    const { view } = read('tasks-waiting.json');
    assert.deepEqual(kpisOf(view), { tasks: 2, working: 0, repoWait: 2, person: 4, agents: 0 });
    assert.deepEqual(impactOrder(view).map((r) => [r.item.kind, r.item.repository]), [['merge', 'tienda/pagos-api'], ['answer', 'tienda/pagos-api'], ['decide', 'tienda/tienda-web'], ['merge', 'tienda/docs']]);
    const text = strip(tasksViewHtml({ view, T: i18n.es, live: '' }));
    for (const w of ['Esperan a una persona · 4', 'Mergear PR PR #76 · Exponer el detalle de cada pago Aprobado. Destraba 2 partes de la tarea #312. pagos-api Tarea #312 · hace 3 h Abrir PR #76',
      '#318 · 3 rondas sin pasar la revisión de código', 'Tarea #318 · hace 20 min Ver el job', '1 espera a una persona 2 en espera', '3 esperan a una persona', 'Falta mergear el PR #76 Awaiting merge · aprobado hace 3 h',
      'Hay que decidir Needs human · ronda 3 de 3 · revisión de código', 'Falta responder una pregunta Needs info · en el issue #80', 'Falta mergear el PR #23 Lo mergea una persona de docs',
      'Sigue solo cuando se mergee el PR #76', '3 h 50 min, 3 h en espera', '2 h 10 min', '0 corriendo sin checks en cola', 'La máquina está libre. Lo que frena es la gente, no la capacidad.',
      'Por repositorio tienda-web 1 espera a una persona pagos-api 2 esperan a una persona docs 1 espera · sin factory']) assert.ok(text.includes(w), w);
  });
});
