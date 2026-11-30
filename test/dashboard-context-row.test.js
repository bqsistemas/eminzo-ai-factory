// One context row under the header, the same element in the Board and the Multi-repo tasks view: title and product line, then the
// scope switch, then the view switch. The header keeps the brand, the counters, the live status and the icons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardSource } from './helpers/dashboard-source.js';

const html = dashboardSource();
const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const header = html.match(/<header class="top">([\s\S]*?)<\/header>/)[1];
const context = html.match(/<\/header>\s*(<div class="context"[\s\S]*?)<div class="panels">/);

test('the header holds no switch: only the brand, the counters, the live status and the icons', () => {
  for (const id of ['view-switch', 'scope-switch', 'view-board', 'view-tasks', 'scope-repo', 'scope-product']) assert.ok(!header.includes(`id="${id}"`), id);
  for (const id of ['status', 'guide-toggle', 'theme-toggle', 'stat-jobs', 'stat-cost']) assert.ok(header.includes(`id="${id}"`), id);
});

test('the context row follows the header, hidden until there is a product, with the title, the product line and the scope switch before the view switch', () => {
  assert.ok(context, 'the row follows </header>');
  const row = context[1];
  assert.match(row, /^<div class="context" id="context-row"[^>]*\bhidden\b/);
  const at = (s) => row.indexOf(s);
  const order = ['id="context-name"', 'id="context-sub"', 'id="scope-switch"', 'id="scope-repo"', 'id="scope-product"', 'id="view-switch"', 'id="view-board"', 'id="view-tasks"'].map(at);
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), String(order));
  assert.match(row, /id="scope-switch" role="group"[^>]*hidden>/);
  assert.match(row, /id="view-switch" role="group"[^>]*hidden>/);
});

test('the tasks container is outside the row and the tasks view no longer binds its own switches', () => {
  assert.ok(context, 'the context row follows the header');
  assert.ok(!context[1].includes('id="tasks-view"'), 'the tasks view is not inside the row');
  assert.ok(html.indexOf('id="tasks-view"') > html.indexOf('id="context-row"'), 'the tasks view comes after the row');
  assert.ok(!script.includes("'[data-view], [data-scope]'"));
  assert.ok(!script.includes('tasks-live-text'));
});

test('the module fills the row from one place and shows it when a switch would show', () => {
  assert.match(script, /function renderContextRow\(/);
  assert.match(script, /\$\('context-row'\)\.hidden = /);
  assert.match(script, /contextOf\(/);
});

test('the scope switch shows only with a product, so "Product" is never a button that cannot take effect', () => {
  // effectiveScope falls back to the repository without product.json: a switch shown on tasks.json alone would ignore the click.
  assert.match(script, /const showScope = hasProduct\(product\);/);
});

test('choosing "This repository" while the tasks view is shown goes back to the board in one render', () => {
  assert.match(script, /\$\('scope-repo'\)\.addEventListener\('click', \(\) => \{[^}]*view\(\) === 'tasks'[^}]*storeView\('board'\)[^}]*chooseScope\('repo'\)/);
  assert.match(script, /function chooseView\(next\) \{\s*storeView\(next\);\s*rerender\(\);/);
});

test('the tasks view leaves the status, the switches and the context row on screen', () => {
  const viewTasks = [...css.matchAll(/body\.view-tasks[^{]*\{[^}]*\}/g)].map((m) => m[0]).join('\n');
  for (const id of ['#status', '#view-switch', '#scope-switch', '.context']) assert.ok(!viewTasks.includes(id), id);
  assert.ok(!/\.tasks-(head|title|name|live)\b|\.tseg\b|\.live-dot/.test(css), 'no styles left for the old title row');
});

test('the row is a fixed single line at desktop widths, and wraps instead of clipping on a narrow one', () => {
  const rule = css.match(/\n\s*\.context\s*\{([^}]*)\}/)[1];
  assert.match(rule, /display:\s*flex/);
  assert.match(rule, /flex-wrap:\s*wrap/);
  assert.match(css, /\.context\[hidden\]\s*\{\s*display:\s*none/);
});
