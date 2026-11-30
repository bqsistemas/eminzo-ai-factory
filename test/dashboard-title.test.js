import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dashboardSource } from './helpers/dashboard-source.js';

const html = dashboardSource();

test('AC-1: the header h1 is the name of the page; it reads "AI Software Factory" until a repository names it', () => {
  const h1 = html.match(/<header class="top"[^>]*>\s*<h1 class="brand" id="brand" title="AI Software Factory">[\s\S]*?<span class="brand-name" id="brand-name">([^<]*)<\/span><\/h1>/);
  assert.ok(h1, 'h1 is the first child of header.top');
  assert.equal(h1[1], 'AI Software Factory');
  assert.match(html, /<header class="top" id="top" aria-label="AI Software Factory">/, 'the header keeps the product name for assistive technology');
});

test('AC-2: the document title reads exactly "Eminzo Factory"', () => {
  assert.equal(html.match(/<title>([^<]*)<\/title>/)?.[1], 'Eminzo Factory');
});

test('AC-2: the guide eyebrow reads exactly "Eminzo Factory"', () => {
  assert.equal(html.match(/<span class="eyebrow">([^<]*)<\/span>/)?.[1], 'Eminzo Factory');
});

test('AC-2: the old product name "Samuel" appears nowhere on the dashboard', () => {
  assert.ok(!/samuel/i.test(html));
});

test('AC-3: no "Factory Board" and no h1 reading exactly "Software Factory"', () => {
  assert.ok(!html.includes('Factory Board'));
  assert.ok(!/<h1>Software Factory<\/h1>/.test(html));
});

test('AC-4: "AI Software Factory" appears only in the header (its label and the default name of the h1)', () => {
  const rest = html.replace(/<header class="top" id="top" aria-label="AI Software Factory">\s*<h1[\s\S]*?<\/h1>/, '<header class="top">');
  assert.ok(!rest.includes('AI Software Factory'));
});

test('AC-4: the i18n dictionaries do not contain the product name', () => {
  const json = html.match(/<script type="application\/json" id="i18n">([\s\S]*?)<\/script>/)[1];
  assert.ok(Object.keys(JSON.parse(json)).length > 0);
  assert.ok(!json.includes('Eminzo Factory'));
  assert.ok(!json.includes('AI Software Factory'));
});
