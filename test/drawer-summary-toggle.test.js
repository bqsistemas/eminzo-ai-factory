// The drawer's summary (the card, or the table of repositories) folds away so the documents of the job get the room. One toggle
// above it says what a click does, the choice is kept per browser, and a missing or unknown stored value keeps the summary open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { SUMMARY_KEY, summaryCollapsed, summaryToggleLabel } from '../factory/job-drawer.js';

const html = readFileSync(new URL('../factory/dashboard.html', import.meta.url), 'utf8');
const js = readFileSync(new URL('../factory/dashboard.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../factory/dashboard.css', import.meta.url), 'utf8');
const i18n = JSON.parse(html.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);

test('only the stored value "collapsed" folds the summary away', () => {
  assert.equal(summaryCollapsed('collapsed'), true);
  for (const other of [null, undefined, '', 'open', 'Collapsed', 'true', 1]) assert.equal(summaryCollapsed(other), false, String(other));
  assert.match(SUMMARY_KEY, /^[a-z-]+-dashboard-drawer-summary$/);
});

test('the toggle says what a click does, in every language of the board', () => {
  for (const [lang, T] of Object.entries(i18n)) {
    assert.equal(typeof T.summaryHide, 'string', `${lang}.summaryHide`);
    assert.equal(typeof T.summaryShow, 'string', `${lang}.summaryShow`);
    assert.notEqual(T.summaryHide, T.summaryShow, lang);
    assert.equal(summaryToggleLabel(false, T), T.summaryHide, lang);
    assert.equal(summaryToggleLabel(true, T), T.summaryShow, lang);
  }
  assert.equal(summaryToggleLabel(true, null), 'summaryShow', 'a missing dictionary shows the key, never throws');
});

test('the toggle is a button between the repository tabs and the summary, and it controls the summary', () => {
  const drawer = html.slice(html.indexOf('<aside class="drawer"'), html.indexOf('</aside>', html.indexOf('<aside class="drawer"')));
  const order = ['id="d-tabs"', 'id="d-sum-toggle"', 'id="d-summary"', 'id="files"', 'id="doc"'].map((id) => drawer.indexOf(id));
  assert.ok(order.every((i, n) => i > -1 && (n === 0 || i > order[n - 1])), `drawer order: ${order}`);
  const button = drawer.match(/<button[^>]*id="d-sum-toggle"[^>]*>/)[0];
  assert.match(button, /type="button"/);
  assert.match(button, /aria-controls="d-summary"/);
  assert.match(button, /aria-expanded="true"/);
});

test('the board keeps the choice per browser and applies it on every render of the drawer', () => {
  assert.match(js, /localStorage\.getItem\(SUMMARY_KEY\)/);
  assert.match(js, /localStorage\.setItem\(SUMMARY_KEY, summaryClosed \? 'collapsed' : 'open'\)/);
  assert.match(js, /\$\('d-summary'\)\.hidden = summaryClosed/);
  assert.match(js, /setAttribute\('aria-expanded', String\(!summaryClosed\)\)/);
  const open = js.slice(js.indexOf('async function openDrawer'), js.indexOf('function closeDrawer'));
  assert.match(open, /syncSummary\(\);/, 'polling re-renders the summary, so the toggle state is applied again');
  assert.match(css, /\.drawer-summary\[hidden\] \{ display: none; \}/);
  assert.match(css, /\.sum-toggle:focus-visible \{/);
});
