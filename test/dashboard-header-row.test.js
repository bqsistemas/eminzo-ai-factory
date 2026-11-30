// One compact header row: the name, the counters as short text, then (pushed right) the scope switch, the Calidad button, the live
// status and the icon buttons. The board comes directly under it: no panels, no second row, no view or group switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashboardSource } from './helpers/dashboard-source.js';

const html = dashboardSource();
const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const i18n = JSON.parse(html.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const header = html.match(/<header class="top"[^>]*>([\s\S]*?)<\/header>/)?.[1] ?? '';
const rule = (selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`(?:^|[}\\s,])${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'gm'))].map((m) => m[1]).join(';');
};

test('the header is one row followed directly by the board: no panels, no tagline, no view or group switch', () => {
  assert.ok(header, 'there is a header');
  assert.match(html, /<\/header>\s*<section[^>]*id="quality-pop"[\s\S]*?<\/section>\s*<main class="board" id="board">/, 'the popover, then the board');
  for (const gone of ['brand-sub', 'AI Agents ·', 'class="panels"', 'id="office"', 'id="pipeline"', 'view-switch', 'group-switch', 'board-bar', 'parked-product', 'tasks-view', 'id="parked"']) {
    assert.ok(!html.includes(gone), gone);
  }
  assert.ok(!/\.brand-sub\b|\.panels\b|\.board-bar\b/.test(css));
});

test('the row order: name, counters, then the scope switch, the Calidad button, the status and the icon buttons', () => {
  const ids = ['id="brand"', 'class="brand-icon"', 'id="brand-name"', 'id="stat-jobs"', 'id="stat-running"', 'id="stat-agents"', 'id="stat-waiting"',
    'class="top-end"', 'id="scope-switch"', 'id="scope-repo"', 'id="scope-product"', 'id="quality"', 'id="status"', 'id="guide-toggle"', 'id="theme-toggle"', 'id="demo"'];
  const at = ids.map((s) => header.indexOf(s));
  assert.ok(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1])), String(at));
  assert.match(header, /id="scope-switch" role="group"[^>]*hidden>/);
  assert.match(header, /id="demo" hidden/);
  assert.ok(!header.includes('id="stat-cost"'), 'A3 shows no cost tile in the header');
});

test('the counters are plain text: no box, no icon; the number is bold ink and the label muted, 12px', () => {
  assert.ok(!/class="ico/.test(header));
  for (const k of ['jobs', 'running', 'agents']) {
    assert.match(header, new RegExp(`<span class="stat" data-visual-check id="stat-${k}"[^>]*><span class="v">[^<]*</span> <span class="l"></span></span>`), k);
  }
  assert.match(header, /<a class="stat" data-visual-check id="stat-waiting"[^>]*><span class="v">[^<]*<\/span> <span class="l"><\/span><\/a>/);
  const stat = rule('.stat');
  assert.match(stat, /font-size:\s*12px/);
  assert.doesNotMatch(stat, /border|background/);
  assert.match(rule('.stat .v'), /font-weight:\s*700/);
  assert.match(rule('.stat .v'), /color:\s*var\(--ink\)/);
  assert.match(rule('.stat .l'), /color:\s*var\(--muted\)/);
  assert.ok(!/\.ico\b/.test(css), 'no icon styles left');
});

test('the waiting counter turns orange above 0 and links to the first waiting lane; it replaces the pill', () => {
  assert.match(rule('.stat.waiting'), /color:\s*var\(--alert\)/);
  assert.match(rule('.stat.waiting .v'), /color:\s*var\(--alert\)/);
  assert.match(script, /waitingStats\(jobs\)/);
  assert.match(script, /classList\.toggle\('waiting', count > 0\)/);
  assert.match(script, /setAttribute\('href', href \|\| `#col-\$\{lane\}`\)|\.href = href \|\| `#col-\$\{lane\}`/);
  assert.match(script, /removeAttribute\('href'\)/);
  assert.ok(!/renderParked|parkedHuman|parkedInfo/.test(script + html));
  for (const l of ['en', 'es', 'pt']) assert.ok(i18n[l].statWaiting, l);
  assert.equal(i18n.es.statWaiting, 'en espera');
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
  assert.match(script, /scrollWidth\s*<=\s*top\.clientWidth/);
});

test('the counters keep their words for assistive technology and the tooltip when the label is hidden', () => {
  assert.match(script, /tile\.title = `\$\{label\}\$\{loaded \? note : ''\}`/);
  assert.match(script, /tile\.setAttribute\('aria-label', `\$\{loaded \? String\(value\) : '–'\} \$\{label\}\$\{loaded \? note : ''\}`\)/);
});

test('the live status is a dot and one short word; the "updated … ago" text lives in its tooltip', () => {
  assert.match(header, /<span class="status" id="status" role="status"><span class="status-text">[^<]*<\/span><\/span>/);
  for (const [l, word] of [['en', 'Live'], ['es', 'En vivo'], ['pt', 'Ao vivo']]) assert.equal(i18n[l].statusLiveShort, word, l);
  assert.match(script, /T\.statusLiveShort/);
  assert.match(script, /status\.title = full/);
  assert.match(rule('.status::before'), /background:\s*var\(--pass\)/);
  assert.match(rule('.status.off::before'), /background:\s*var\(--alert\)/);
});

test('the scope switch has the short labels in en, es and pt and shows only with a product', () => {
  assert.equal(i18n.en.scopeRepo, 'This repo');
  assert.equal(i18n.en.scopeProduct, 'Product · {n} repos');
  assert.equal(i18n.es.scopeRepo, 'Este repo');
  assert.equal(i18n.es.scopeProduct, 'Producto · {n} repos');
  assert.equal(i18n.pt.scopeRepo, 'Este repo');
  assert.equal(i18n.pt.scopeProduct, 'Produto · {n} repos');
  assert.match(script, /\$\('scope-product'\)\.textContent = T\.scopeProduct\.replace\('\{n\}'/);
  assert.match(script, /\$\('scope-switch'\)\.hidden = !hasProduct\(product\)/);
});

test('the name is the product main, else the open repository, else the page name; the page name stays as the label and tooltip', () => {
  assert.match(script, /function renderHeader\(/);
  assert.match(script, /brandName\(product\?\.product, board\.repo, BRAND_DEFAULT\)/);
  assert.match(script, /\$\('brand-name'\)\.textContent = name/);
  assert.match(script, /\$\('brand'\)\.title = /);
  assert.match(script, /from '\.\/header-stats\.js'/);
});

test('the total cost is the tooltip of the jobs counter, not a tile of the row', () => {
  assert.match(script, /'stat-jobs': \[s\.total, T\.statJobs, ` · \$\{cost\}`\]/);
  assert.match(script, /formatCost\(s\.cost, s\.cost_unavailable, T\)/);
  assert.ok(!/statCost|stat-cost/.test(script + html));
});
