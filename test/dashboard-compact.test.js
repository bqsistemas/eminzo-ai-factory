import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';

import { splitMerged, olderMergedHtml } from '../factory/activity.js';
import { dashboardSource } from './helpers/dashboard-source.js';

const html = dashboardSource();
const demo = JSON.parse(await readFile(new URL('../factory/demo/board.json', import.meta.url), 'utf8'));
const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const script = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
const i18n = JSON.parse(html.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1]);
const renderBody = script.match(/function render\(\)\s*\{([\s\S]*?)\n\}/)[1];
const scopeSource = readFileSync(new URL('../factory/product-scope.js', import.meta.url), 'utf8');

// Split the stylesheet into top-level text and the contents of @media blocks.
const media = [];
const top = css.replace(/@media[^{]*\{((?:[^{}]*\{[^}]*\})*[^{}]*)\}/g, (m, inner) => { media.push({ head: m.slice(0, m.indexOf('{')), inner }); return ''; });
const decls = (src, selector) => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...src.matchAll(new RegExp(`(?:^|[}\\s,])${esc}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'g'))].map((m) => m[1]).join(';');
};
const rule = (s) => decls(top, s);
const mobile = media.find((m) => /max-width:\s*640px/.test(m.head)).inner;

const job = (id, extra = {}) => ({ id, title: `T ${id}`, stage: 'merged', ...extra });

test('AC-1: i18n has no columns, shares keys with olderMerged, render uses STAGE_COLUMNS labels', () => {
  const keys = Object.keys(i18n.en).sort();
  assert.ok(keys.includes('olderMerged'));
  for (const l of ['en', 'es', 'pt']) {
    assert.ok(!('columns' in i18n[l]));
    assert.deepEqual(Object.keys(i18n[l]).sort(), keys);
    assert.match(i18n[l].olderMerged, /\{n\}/);
  }
  assert.doesNotMatch(renderBody, /T\.columns/);
  assert.match(renderBody, /columns: STAGE_COLUMNS/);
  assert.match(scopeSource, /columns\.map\(\(\[key, label\], index\)/);
  assert.match(scopeSource, /aria-label="\$\{esc\(label\)\}"/);
  assert.match(scopeSource, /class="lane-title">\$\{esc\(label\)\}/);
});

test('AC-2: splitMerged orders by recency and splits', () => {
  const jobs = [
    job('nodate'),
    job('b', { finished: '2026-01-02T00:00:00Z' }),
    job('c', { updated: '2026-01-04T00:00:00Z', finished: 'junk' }),
    job('a', { finished: '2026-01-05T00:00:00Z', updated: '2026-01-01T00:00:00Z' }),
    job('d', { finished: '2026-01-03T00:00:00Z' }),
  ];
  const { recent, older } = splitMerged(jobs);
  assert.deepEqual(recent.map((j) => j.id), ['a', 'c', 'd']);
  assert.deepEqual(older.map((j) => j.id), ['b', 'nodate']);
  assert.deepEqual(splitMerged(jobs.slice(0, 2)).older, []);
  assert.equal(splitMerged(jobs, 1).recent.length, 1);
  assert.deepEqual(splitMerged(null), { recent: [], older: [] });
});

test('AC-3: olderMergedHtml renders escaped one-line rows', () => {
  const out = olderMergedHtml([job('x1', { title: 'One' }), { id: 'x2' }], '+2 older', false);
  assert.equal(out.match(/<details class="older">/g).length, 1);
  assert.doesNotMatch(out, /<details[^>]* open/);
  assert.match(out, /<summary>\+2 older<\/summary>/);
  const rows = [...out.matchAll(/<button type="button" class="row" data-id="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(rows, ['x1', 'x2']);
  assert.match(out, /x2<\/span> <span class="row-title">x2</);
  assert.match(olderMergedHtml([job('x1')], 'l', true), /<details class="older" open>/);
  assert.equal(olderMergedHtml([], 'x', false), '');
  const evil = '<img src=x onerror=alert(1)>';
  const bad = olderMergedHtml([{ id: evil, title: evil }], evil, false);
  assert.ok(!bad.includes('<img'));
});

test('AC-4: dashboard wires the older group, row clicks and toggle capture', () => {
  assert.match(scopeSource, /import \{[^}]*\bolderMergedHtml\b[^}]*\bsplitMerged\b[^}]*\} from '\.\/activity\.js'|import \{[^}]*\bsplitMerged\b[^}]*\bolderMergedHtml\b[^}]*\} from '\.\/activity\.js'/);
  assert.match(scopeSource, /splitMerged\(/);
  assert.match(scopeSource, /olderMergedHtml\(older, T\.olderMerged\.replace\([^\n]*olderOpen, now, T\)/);
  assert.match(script, /closest\('\.card, \.row'\)/);
  assert.match(script, /addEventListener\('toggle'[\s\S]*?olderOpen = [\s\S]*?,\s*true\)/);
  assert.match(rule('.row:focus-visible'), /outline/);
  assert.match(rule('.older summary:focus-visible'), /outline/);
  assert.ok(demo.jobs.filter((j) => j.stage === 'merged').length >= 5);
});

test('AC-5: one-page layout rules', () => {
  const body = rule('body');
  assert.match(body, /display:\s*flex/);
  assert.match(body, /flex-direction:\s*column/);
  assert.match(body, /height:\s*100d?vh/);
  assert.match(body, /overflow:\s*hidden/);
  // The board is one scroll area for the one grid of lanes; the lanes and their cells never scroll on their own.
  const board = rule('.board');
  assert.match(board, /overflow:\s*auto/);
  assert.match(board, /min-height:\s*0/);
  assert.match(rule('.cell'), /min-height:\s*0/);
  assert.match(rule('.col'), /min-height:\s*0/);
  assert.match(rule('.col'), /grid-template-rows:\s*subgrid/);
  assert.match(rule('.pgrid'), /min-width:\s*\d+px/);
  assert.match(decls(mobile, 'body'), /overflow:\s*(visible|auto)/);
});

test('AC-6: empty lanes collapse to a rail', () => {
  assert.match(scopeSource, /\$\{thin \? 'quiet' : ''\}/);
  assert.match(scopeSource, /shut\(key\) \? '30px'/);
  assert.match(rule('.col.quiet'), /flex-direction:\s*column/);
  assert.match(rule('.col.quiet .lane-title'), /writing-mode:\s*vertical-rl/);
});

const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('AC-7: compact sizes and AA contrast in both themes', () => {
  // 11px, except the station and card detail text of design A3 (10px to 10.5px, monospace).
  for (const m of css.matchAll(/font-size:\s*([\d.]+)px/g)) assert.ok(Number(m[1]) >= 10.5, m[0]);
  for (const m of css.matchAll(/[;{\s]font:\s*(?:\d+\s+)?([\d.]+)px/g)) assert.ok(Number(m[1]) >= 10, m[0]);
  assert.match(rule('body'), /font:\s*13px/);
  const pad = rule('.card').match(/padding:\s*(\d+)px\s+(\d+)px/);
  assert.ok(Number(pad[1]) <= 8, 'the card is compact (its right side leaves room for the agent avatar)');
  const themes = {
    navy: css.match(/:root, :root\[data-theme="navy"\]\s*\{([^}]*)\}/)[1],
    light: css.match(/:root\[data-theme="light"\]\s*\{([^}]*)\}/)[1],
  };
  for (const [name, block] of Object.entries(themes)) {
    const v = (k) => block.match(new RegExp(`${k}:\\s*(#[0-9a-fA-F]{6})`))[1];
    const pairs = [];
    for (const fg of ['--ink', '--muted']) for (const bg of ['--bg', '--col', '--panel']) pairs.push([fg, bg]);
    pairs.push(['--pass', '--pass-bg'], ['--changes', '--changes-bg'], ['--alert', '--alert-bg'], ['--alert', '--col']);
    for (const [fg, bg] of pairs) assert.ok(ratio(v(fg), v(bg)) >= 4.5, `${name} ${fg}/${bg}`);
  }
});

test('AC-8: closed drawer casts no shadow', () => {
  assert.doesNotMatch(rule('.drawer'), /box-shadow:\s+(?!none)/);
  assert.match(rule('.drawer.open'), /box-shadow:[^;]*var\(--shadow\)/);
});
