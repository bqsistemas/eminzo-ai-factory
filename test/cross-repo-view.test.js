// The dashboard's Cross-repo tasks view: pure helpers (factory/cross-repo-view.js) and how dashboard.html/js wire them.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { VIEW_KEY, effectiveView, formatMinutes, hasTasksView, tasksViewHtml } from '../factory/cross-repo-view.js';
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
  test('the inbox comes first, then one track per task, then the note about this computer', () => {
    const html = tasksViewHtml({ view: real(), T });
    const inbox = html.indexOf('class="tasks-inbox"');
    assert.ok(inbox >= 0 && inbox < html.indexOf('class="tasks-list"') && html.indexOf('class="tasks-list"') < html.indexOf('class="tasks-note'));
    assert.equal((html.match(/<article class="task"/g) ?? []).length, 3);
    assert.match(html, /From this computer/);
    assert.match(html, /<span class="count">7<\/span>/, 'seven things wait on a person in the fixture');
    for (const kind of ['approve-spec', 'merge', 'redo-plan', 'close-part', 'origin-unverified', 'decide']) assert.match(html, new RegExp(`data-kind="${kind}"`), kind);
  });

  test('a hosted part says who runs it and where its PR is; the merge entry says it is in the related repository', () => {
    const html = tasksViewHtml({ view: real(), T });
    assert.match(html, /Run by acme\/web/);
    assert.match(html, /href="https:\/\/github\.com\/acme\/docs\/pull\/3"/);
    assert.match(html, /href="https:\/\/github\.com\/acme\/api\/pull\/12"/);
    assert.match(html, /Merge the pull request in acme\/docs \(built by acme\/web\)/);
  });

  test('cost by repository with the hosted note, minutes, waits and the cross-repo failure flag', () => {
    const html = tasksViewHtml({ view: real(), T });
    assert.match(html, /built by a hosted job of acme\/web/);
    assert.match(html, /3 h of work/, 'elapsed: 180 minutes');
    assert.match(html, /5 h 7 min of work/, 'effort: 307 minutes');
    assert.match(html, /parts added together/);
    assert.match(html, /waits for acme\/api#7/);
    assert.match(html, /waited for acme\/docs · 002-hosted-docs/);
    assert.match(html, /wait failed: acme\/api#99/);
    assert.match(html, /<li data-cross-repo="true">[\s\S]*?cross-repo/);
    assert.match(html, /cost unavailable/, 'a part whose cost is unknown');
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
    assert.match(html, /Nothing waits on a person/);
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
    assert.ok(KEYS.length >= 30);
    for (const lang of ['en', 'es', 'pt']) for (const key of KEYS) assert.ok(typeof i18n[lang][key] === 'string' && i18n[lang][key].length > 0, `${lang}.${key}`);
  });

  test('the header has a hidden view switch with two buttons, and the page a hidden tasks container', () => {
    assert.match(source, /<span class="scope-switch" id="view-switch" role="group"[^>]*hidden>[\s\S]*?id="view-board"[\s\S]*?id="view-tasks"[\s\S]*?<\/span>/);
    assert.match(source, /<main class="tasks" id="tasks-view"[^>]*hidden><\/main>/);
  });

  test('the module fetches tasks.json (in the demo from demo/), remembers the view inside try/catch and re-renders only on a text change', () => {
    assert.match(script, /fetch\(BASE \+ 'tasks\.json'/);
    assert.match(script, /from '\.\/cross-repo-view\.js'/);
    assert.match(script, /try \{[^}]*localStorage\.(get|set)Item\(VIEW_KEY/);
    assert.match(script, /text !== lastTasksText/);
  });
});

test('the demo fixture (?demo reads demo/tasks.json) is a valid answer that the view renders, without a local path', async () => {
  const { readFileSync } = await import('node:fs');
  const raw = readFileSync(new URL('../factory/demo/tasks.json', import.meta.url), 'utf8');
  const demo = JSON.parse(raw);
  assert.equal(demo.schema, 1);
  assert.equal(hasTasksView(demo), true);
  assert.ok(demo.tasks.length >= 3);
  assert.ok(demo.tasks.some((t) => t.parts.some((p) => p.kind === 'hosted')) && demo.tasks.some((t) => t.failures.length));
  assert.ok(!/\/Users\/|\/tmp\/|\.worktrees/.test(raw));
  assert.match(tasksViewHtml({ view: demo, T }), /Run by acme\/web/);
});
