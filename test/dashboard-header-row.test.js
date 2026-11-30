// One compact header row, the same element in the Board and the Multi-repo tasks view: the name, the counters as short text, then
// (pushed right) the scope switch, the view switch, the live status and the icon buttons.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardSource } from './helpers/dashboard-source.js';

const html = dashboardSource();
const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const i18n = JSON.parse(html.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const header = html.match(/<header class="top"[^>]*>([\s\S]*?)<\/header>\s*<div class="panels">/)?.[1] ?? '';
const rule = (selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`(?:^|[}\\s,])${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'gm'))].map((m) => m[1]).join(';');
};

test('the waiting pill: whole above the board, ellipsized with a tooltip only in the one-row header', () => {
  assert.match(rule('.parked'), /display:\s*inline-block/, 'text-overflow only shows the ellipsis on a block box, not a flex one');
  assert.doesNotMatch(rule('.parked'), /display:\s*inline-flex/);
  assert.match(rule('.board-bar .parked'), /max-width:\s*none/, 'the board bar has room for the whole text');
  assert.match(script, /node\.title = text;/, 'a cut pill keeps its whole text in the tooltip');
});

test('the header is one row followed directly by the panels: no context row, no tagline, no product line', () => {
  assert.ok(header, 'the header is followed by the panels');
  for (const gone of ['context-row', 'context-name', 'context-sub', 'brand-sub', 'AI Agents ·']) assert.ok(!html.includes(gone), gone);
  assert.ok(!/\.context\b/.test(css), 'no styles left for the context row');
  assert.ok(!/\.brand-sub\b/.test(css));
});

test('the row order: name, counters, then the scope switch, the view switch, the status and the icon buttons', () => {
  const ids = ['id="brand"', 'class="brand-icon"', 'id="brand-name"', 'id="stat-jobs"', 'id="stat-running"', 'id="stat-agents"', 'id="stat-waiting"', 'id="stat-cost"',
    'class="top-end"', 'id="scope-switch"', 'id="scope-repo"', 'id="scope-product"', 'id="view-switch"', 'id="view-board"', 'id="view-tasks"',
    'id="status"', 'id="guide-toggle"', 'id="theme-toggle"', 'id="demo"', 'id="parked"'];
  const at = ids.map((s) => header.indexOf(s));
  assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1])), String(at));
  assert.match(header, /id="scope-switch" role="group"[^>]*hidden>/);
  assert.match(header, /id="view-switch" role="group"[^>]*hidden>/);
});

test('the counters are plain text: no box, no icon; the number is bold ink and the label muted, 12px', () => {
  assert.ok(!/class="ico/.test(header) && !/class="stat[^"]*"[^>]*>\s*<span class="ico/.test(header));
  for (const k of ['jobs', 'running', 'agents', 'waiting', 'cost']) {
    assert.match(header, new RegExp(`<span class="stat" data-visual-check id="stat-${k}"[^>]*><span class="v">[^<]*</span> <span class="l"></span></span>`), k);
  }
  const stat = rule('.stat');
  assert.match(stat, /font-size:\s*12px/);
  assert.doesNotMatch(stat, /border|background/);
  assert.match(rule('.stat .v'), /font-weight:\s*700/);
  assert.match(rule('.stat .v'), /color:\s*var\(--ink\)/);
  assert.match(rule('.stat .l'), /color:\s*var\(--muted\)/);
  assert.ok(!/\.ico\b/.test(css), 'no icon styles left');
});

test('the row is one line: a nowrap flex row whose right part is pushed with margin-left: auto', () => {
  const top = rule('.top');
  assert.match(top, /display:\s*flex/);
  assert.match(top, /flex-wrap:\s*nowrap/);
  assert.match(top, /align-items:\s*center/);
  assert.match(rule('.top-end'), /margin-left:\s*auto/);
  assert.match(rule('.top-end'), /flex-wrap:\s*nowrap/);
  assert.match(rule('.stats'), /flex-wrap:\s*nowrap/);
});

test('it compacts in steps instead of clipping: labels first, then the live text, and it wraps only as a last resort or on a narrow screen', () => {
  assert.match(css, /\.top\[data-fit="1"\] \.stat \.l,\s*\.top\[data-fit="2"\] \.stat \.l,\s*\.top\[data-fit="3"\] \.stat \.l\s*\{\s*display:\s*none/);
  assert.match(css, /\.top\[data-fit="2"\] \.status-text,\s*\.top\[data-fit="3"\] \.status-text\s*\{\s*display:\s*none/);
  assert.match(css, /\.top\[data-fit="3"\]\s*\{[^}]*flex-wrap:\s*wrap/);
  const narrow = css.match(/@media \(max-width: 720px\)\s*\{([\s\S]*?)\n  \}/)?.[1] ?? '';
  assert.match(narrow, /\.top\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(script, /function fitHeader\(/);
  assert.match(script, /new ResizeObserver\(/);
  assert.match(script, /scrollWidth\s*>\s*\$\('top'\)\.clientWidth|scrollWidth\s*<=\s*top\.clientWidth|scrollWidth\s*>\s*top\.clientWidth/);
});

test('the counters keep their words for assistive technology and the tooltip when the label is hidden', () => {
  assert.match(script, /tile\.title = |tile\.setAttribute\('title'/);
  assert.match(script, /tile\.setAttribute\('aria-label', `\$\{[^`]*\} \$\{label\}`\)|aria-label', `\$\{value\} \$\{label\}`/);
});

test('the live status is a dot and one short word; the "updated … ago" text lives in its tooltip', () => {
  assert.match(header, /<span class="status" id="status"[^>]*><span class="status-text">[^<]*<\/span><\/span>/);
  for (const [l, word] of [['en', 'Live'], ['es', 'En vivo'], ['pt', 'Ao vivo']]) assert.equal(i18n[l].statusLiveShort, word, l);
  assert.match(script, /T\.statusLiveShort/);
  assert.match(script, /status\.title = liveText\(\)|setStatus\(T\.statusLiveShort, liveText\(\)/);
  assert.match(rule('.status::before'), /background:\s*var\(--pass\)/);
});

test('the scope switch has the short labels in en, es and pt', () => {
  assert.equal(i18n.en.scopeRepo, 'This repo');
  assert.equal(i18n.en.scopeProduct, 'Product · {n} repos');
  assert.equal(i18n.es.scopeRepo, 'Este repo');
  assert.equal(i18n.es.scopeProduct, 'Producto · {n} repos');
  assert.equal(i18n.pt.scopeRepo, 'Este repo');
  assert.equal(i18n.pt.scopeProduct, 'Produto · {n} repos');
  for (const l of ['en', 'es', 'pt']) { assert.ok(!('tasksSubtitle' in i18n[l]) && !('tasksSubtitleOne' in i18n[l]), l); assert.ok(i18n[l].viewBoard && i18n[l].viewTasks, l); }
});

test('the name is the product main, else the open repository, else the page name; the page name stays as the label and tooltip', () => {
  assert.match(script, /function renderHeader\(/);
  assert.match(script, /brandName\(productInfo\(\), board\.repo, /);
  assert.match(script, /\$\('brand-name'\)\.textContent = /);
  assert.match(script, /\$\('brand'\)\.title = /);
  assert.ok(!script.includes("$('context-row')"));
});

test('the tasks container comes after the header and the tasks view binds no switches of its own', () => {
  assert.ok(html.indexOf('id="tasks-view"') > html.indexOf('id="view-switch"'), 'the tasks view comes after the switches');
  assert.ok(!script.includes("'[data-view], [data-scope]'"));
  assert.ok(!script.includes('tasks-live-text'));
});

test('the scope switch shows only with a product, so "Product" is never a button that cannot take effect', () => {
  // effectiveScope falls back to the repository without product.json: a switch shown on tasks.json alone would ignore the click.
  assert.match(script, /const showScope = hasProduct\(product\);/);
  assert.match(script, /\$\('view-switch'\)\.hidden = !showView/);
});

test('choosing "This repo" while the tasks view is shown goes back to the board in one render', () => {
  assert.match(script, /\$\('scope-repo'\)\.addEventListener\('click', \(\) => \{[^}]*view\(\) === 'tasks'[^}]*storeView\('board'\)[^}]*chooseScope\('repo'\)/);
  assert.match(script, /function chooseView\(next\) \{\s*storeView\(next\);\s*rerender\(\);/);
});

test('the tasks view leaves the header on screen: nothing in it hides the status, the switches or the counters', () => {
  const viewTasks = [...css.matchAll(/body\.view-tasks[^{]*\{[^}]*\}/g)].map((m) => m[0]).join('\n');
  for (const id of ['#status', '#view-switch', '#scope-switch', '.top', '.stat']) assert.ok(!viewTasks.includes(id), id);
  assert.ok(!/\.tasks-(head|title|name|live)\b|\.tseg\b|\.live-dot/.test(css), 'no styles left for the old title row');
});
