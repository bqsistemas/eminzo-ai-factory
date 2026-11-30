// The Calidad popover: a header icon button that opens a dialog with the metrics table. Escape and an outside click close it,
// and it is reachable and operable from the keyboard. The behavior (quality-popover.js) runs against stub elements; the page
// wiring (ids, i18n, styles) is read from the dashboard source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindQualityPopover } from '../factory/quality-popover.js';
import { renderMetricsTable } from '../factory/metrics-table.js';
import { dashboardSource } from './helpers/dashboard-source.js';

/** A stub element: attributes, a hidden flag, listeners, a focus record and a parent chain for `contains`. */
function el(name, parent = null) {
  const listeners = {};
  const node = {
    name, parent, hidden: false, attrs: {},
    addEventListener: (type, fn) => { (listeners[type] ??= []).push(fn); },
    setAttribute(key, value) { this.attrs[key] = String(value); },
    getAttribute(key) { return this.attrs[key] ?? null; },
    contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; },
    focus() { el.focused = this; },
    fire(type, event = {}) { for (const fn of listeners[type] ?? []) fn({ target: this, preventDefault() { event.prevented = true; }, ...event }); return event; },
    listeners,
  };
  return node;
}
function page() {
  const doc = el('document');
  const button = el('button');
  const pop = el('pop');
  const close = el('close', pop);
  const inside = el('inside', pop);
  const outside = el('outside');
  pop.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  el.focused = null;
  let opened = 0;
  const api = bindQualityPopover({ button, pop, close, doc, onOpen: () => { opened += 1; } });
  return { doc, button, pop, close, inside, outside, api, opened: () => opened };
}
const key = (doc, k) => doc.fire('keydown', { key: k });

test('the button opens the popover: aria-expanded, visible, focus on the close button, and the data is refreshed first', () => {
  const p = page();
  p.button.fire('click');
  assert.equal(p.pop.hidden, false);
  assert.equal(p.button.getAttribute('aria-expanded'), 'true');
  assert.equal(el.focused, p.close);
  assert.equal(p.opened(), 1);
  assert.equal(p.api.isOpen(), true);
});

test('the button toggles: a second click closes it and gives the focus back to the button', () => {
  const p = page();
  p.button.fire('click');
  p.button.fire('click');
  assert.equal(p.pop.hidden, true);
  assert.equal(p.button.getAttribute('aria-expanded'), 'false');
  assert.equal(el.focused, p.button);
});

test('Escape closes it, returns the focus to the button and is marked as handled so a drawer behind stays open', () => {
  const p = page();
  p.button.fire('click');
  const event = key(p.doc, 'Escape');
  assert.equal(p.pop.hidden, true);
  assert.equal(el.focused, p.button);
  assert.equal(event.prevented, true);
  const again = key(p.doc, 'Escape');
  assert.equal(again.prevented, undefined, 'closed already: Escape is left for the drawer and the guide');
  p.button.fire('click');
  key(p.doc, 'Enter');
  assert.equal(p.pop.hidden, false, 'other keys do nothing');
});

test('a click outside closes it without taking the focus; a click inside or on the button does not', () => {
  const p = page();
  p.button.fire('click');
  p.doc.fire('click', { target: p.inside });
  assert.equal(p.pop.hidden, false);
  p.doc.fire('click', { target: p.button });
  assert.equal(p.pop.hidden, false, 'the button has its own handler (it toggles)');
  el.focused = null;
  p.doc.fire('click', { target: p.outside });
  assert.equal(p.pop.hidden, true);
  assert.equal(p.button.getAttribute('aria-expanded'), 'false');
  assert.equal(el.focused, null, 'the click already moved the focus where the person pointed');
});

test('the close button closes it and the popover can be closed from code when the metrics disappear', () => {
  const p = page();
  p.button.fire('click');
  p.close.fire('click');
  assert.equal(p.pop.hidden, true);
  assert.equal(el.focused, p.button);
  p.button.fire('click');
  p.api.close({ restoreFocus: false });
  assert.equal(p.pop.hidden, true);
});

test('the metrics table of the popover holds the data the metrics block showed', () => {
  const rows = [];
  const doc = { createElement: (tag) => { const n = { tag, children: [], textContent: '', append(...c) { this.children.push(...c); }, replaceChildren(...c) { this.children = c; } }; return n; } };
  const table = doc.createElement('table');
  const T = { metricsMetric: 'Metric', metricsValue: 'Value', metricsGate: 'GATE: PASS in round 1', metricsRounds: 'Rounds per job (median)', metricsChanges: 'CHANGES rate, {lens} lens',
    metricsMinutes: 'Minutes, {kind}', metricsLessons: 'Repeated lessons', metricsNoLessons: 'None', metricsNA: 'n/a', metricsJobsShort: '{n} jobs' };
  const m = { jobs: 5, last: 20, gate_pass_round1: { passed: 3, total: 5, rate: 0.6 }, rounds_per_job: { median: 2 }, changes_by_lens: { code: { changes: 3, total: 8, rate: 0.375 } },
    minutes_by_kind: { check: { total: 19, jobs: 3 } }, repeated_lessons: [{ count: 2, text: 'Run formatter.' }] };
  renderMetricsTable(doc, table, m, T);
  const labels = table.children[1].children.map((tr) => tr.children[0].textContent);
  assert.deepEqual(labels, ['GATE: PASS in round 1', 'Rounds per job (median)', 'CHANGES rate, code lens', 'Minutes, check', 'Repeated lessons']);
  assert.ok(rows.length === 0);
});

const html = dashboardSource();
const i18n = JSON.parse(html.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];

test('the markup: a labelled icon button with a chart, and a dialog that holds the table; no details block', () => {
  assert.match(html, /<button[^>]*id="quality"[^>]*type="button"[^>]*aria-haspopup="dialog"[^>]*aria-controls="quality-pop"[^>]*aria-expanded="false"[^>]*hidden>\s*<svg[^>]*aria-hidden="true"/);
  assert.match(html, /<section[^>]*id="quality-pop"[^>]*role="dialog"[^>]*aria-labelledby="quality-title"[^>]*hidden>/);
  assert.match(html, /id="quality-pop"[\s\S]*?id="quality-title"[\s\S]*?id="quality-close"[\s\S]*?<table[^>]*id="metrics-table"/);
  assert.doesNotMatch(html, /<details[^>]*id="metrics"/);
  assert.doesNotMatch(html, /id="metrics-title"/);
});

test('the page binds the popover, fills the table from board.metrics and hides the button without metrics', () => {
  assert.match(script, /from '\.\/quality-popover\.js'/);
  assert.match(script, /bindQualityPopover\(\{[^}]*button: \$\('quality'\)[^}]*pop: \$\('quality-pop'\)/);
  assert.match(script, /\$\('quality'\)\.hidden = !hasMetrics\(m\)/);
  assert.match(script, /renderMetricsTable\(document, \$\('metrics-table'\), m, T\)/);
  assert.match(script, /T\.qualityTitle\.replace\('\{n\}'/);
  assert.match(script, /if \(e\.key !== 'Escape' \|\| e\.defaultPrevented\) return;/, 'Escape on an open popover does not also close the drawer');
});

test('i18n: the button label, the title with the last N jobs and the close label in en, es and pt; the old title key is gone', () => {
  const want = { en: 'Factory quality', es: 'Calidad de la factory', pt: 'Qualidade da factory' };
  for (const [lang, label] of Object.entries(want)) {
    assert.equal(i18n[lang].qualityLabel, label, lang);
    assert.match(i18n[lang].qualityTitle, /\{n\}/, lang);
    assert.ok(i18n[lang].qualityTitle.startsWith(label), lang);
    assert.ok(i18n[lang].qualityClose, lang);
    assert.ok(!('metricsTitle' in i18n[lang]), lang);
  }
});

test('the styles: the popover is fixed under the header, above the board, with theme tokens and a focus ring', () => {
  assert.match(css, /\.quality-pop\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /\.quality-pop\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(css, /\.quality-pop\s*\{[^}]*background:\s*var\(--panel\)/);
  assert.match(css, /\.quality-pop\s*\{[^}]*max-height:/);
  assert.match(css, /\.quality-toggle:focus-visible/);
  assert.match(css, /\.quality-toggle\[aria-expanded="true"\]/);
  assert.match(css, /\.quality-toggle\[hidden\]\s*\{\s*display:\s*none/);
});
