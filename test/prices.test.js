// Model prices live in the engine (defaults) and in ~/.eminzo/config.json (overrides), never in a repository's factory/config.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_PRICES, DEFAULT_CODEX_PRICES, claudePriceKey, legacyRepoPrices, pricesFor, resolvePrices } from '../factory/lib/prices.js';
import { jobCostBreakdown } from '../factory/lib/cost.js';
import { tempDir } from './helpers/tmp.js';
import { tempHomeEnv } from './helpers/temp-home.js';

const ID = '020-prices';
const line = (o) => JSON.stringify(o);
const transcript = (model, usage) => `${[
  line({ type: 'user', message: { role: 'user', content: `Job folder: factory/jobs/${ID}/` } }),
  line({ type: 'assistant', message: { id: 'm1', model, role: 'assistant', content: [], usage } }),
].join('\n')}\n`;
const usd = (model, usage, prices = DEFAULT_PRICES) => jobCostBreakdown([transcript(model, usage)], ID, prices).cost_usd;
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const homeWith = (config) => {
  const env = tempHomeEnv(tempDir('prices-'));
  mkdirSync(join(env.HOME, '.eminzo'), { recursive: true });
  if (config !== undefined) writeFileSync(join(env.HOME, '.eminzo', 'config.json'), typeof config === 'string' ? config : JSON.stringify(config));
  return env;
};

test('the defaults carry every verified rate', () => {
  assert.deepEqual(DEFAULT_PRICES['opus-5-5'], { input: 4, output: 20, cache_write: 5, cache_write_1h: 8, cache_read: 0.2 });
  assert.deepEqual(DEFAULT_PRICES['fable-5-1'], { input: 10, output: 50, cache_write: 12.5, cache_write_1h: 20, cache_read: 0.25 });
  assert.equal(DEFAULT_PRICES['fable-5'].cache_read, 1);
  assert.deepEqual(DEFAULT_PRICES['mythos-5-2'], DEFAULT_PRICES['fable-5-2']);
  for (const [alias, latest] of [['fable', 'fable-5-2'], ['opus', 'opus-5-5'], ['sonnet', 'sonnet-5-5'], ['haiku', 'haiku-5-5']]) {
    assert.deepEqual(DEFAULT_PRICES[alias], DEFAULT_PRICES[latest], alias);
  }
  assert.deepEqual(DEFAULT_CODEX_PRICES['gpt-6-luna'], { input: 0.1, output: 0.5, cache_read: 0.01, cache_write: 0.125 });
});

test('the most specific key wins: opus-5-5 beats opus-5 beats opus', () => {
  const usage = { input_tokens: 1_000_000, output_tokens: 0 };
  close(usd('claude-opus-5-5-20260101', usage), 4);
  close(usd('claude-opus-5-20260101', usage), 5);
  close(usd('claude-opus-4-1', usage), 4); // an older generation falls back to the bare alias: the latest version
  close(usd('claude-fable-5-2', usage), 8);
  close(usd('claude-fable-5-1', usage), 10);
});

test('cache creation is priced per ttl when the transcript splits it, else at the 5 minute rate', () => {
  const split = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 2_000_000,
    cache_creation: { ephemeral_5m_input_tokens: 1_000_000, ephemeral_1h_input_tokens: 1_000_000 } };
  close(usd('claude-opus-5-5', split), 5 + 8);
  close(usd('claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000 }), 5);
  close(usd('claude-opus-5-5', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }), 0.2);
});

test('an entry without cache_write_1h bills the 1 hour tokens at cache_write (synthetic prices)', () => {
  const p = { m: { input: 0, output: 0, cache_write: 2, cache_read: 0 } };
  const usage = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1_000_000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1_000_000 } };
  close(usd('model-x', usage, p), 2);
});

test('an unknown model is left out of the cost, never priced at 0', () => {
  const r = jobCostBreakdown([transcript('mystery-1', { input_tokens: 5, output_tokens: 5 })], ID, DEFAULT_PRICES);
  assert.equal(r.cost_usd, 0);
  assert.deepEqual(r.by_role, {});
});

test('resolvePrices: no home file means the defaults', () => {
  const { claude, codex } = resolvePrices({ env: homeWith() });
  assert.deepEqual(claude, DEFAULT_PRICES);
  assert.deepEqual(codex, DEFAULT_CODEX_PRICES);
});

test('resolvePrices: ~/.eminzo/config.json overrides and extends per key', () => {
  const env = homeWith({
    prices: { 'opus-5-5': { input: 1 }, 'zeta-1': { input: 1, output: 2, cache_write: 3, cache_read: 4 } },
    codex_prices: { 'gpt-x': { input: 1, output: 2, cache_read: 0.5, cache_write: 1 } },
  });
  const { claude, codex } = resolvePrices({ env });
  assert.deepEqual(claude['opus-5-5'], { ...DEFAULT_PRICES['opus-5-5'], input: 1 });
  assert.deepEqual(claude['zeta-1'], { input: 1, output: 2, cache_write: 3, cache_read: 4 });
  assert.deepEqual(claude.sonnet, DEFAULT_PRICES.sonnet);
  assert.ok(codex['gpt-x'] && codex['gpt-6-luna']);
});

test('resolvePrices: a malformed entry or file is ignored with a warning, the rest still applies', () => {
  const warnings = [];
  const env = homeWith({ prices: { 'opus-5-5': { input: -1 }, 'sonnet-5-5': 'free', 'zeta-1': { input: 1 }, 'haiku-5-5': { output: 9 } } });
  const { claude } = resolvePrices({ env, warn: (m) => warnings.push(m) });
  assert.deepEqual(claude['opus-5-5'], DEFAULT_PRICES['opus-5-5']);
  assert.deepEqual(claude['sonnet-5-5'], DEFAULT_PRICES['sonnet-5-5']);
  assert.equal(Object.hasOwn(claude, 'zeta-1'), false); // incomplete and not in the defaults
  assert.equal(claude['haiku-5-5'].output, 9);
  assert.equal(warnings.length, 3);
  const broken = [];
  assert.deepEqual(resolvePrices({ env: homeWith('{nope'), warn: (m) => broken.push(m) }).claude, DEFAULT_PRICES);
  assert.equal(broken.length, 1);
  assert.deepEqual(resolvePrices({ env: homeWith({ prices: [] }), warn: () => {} }).claude, DEFAULT_PRICES);
});

test('legacyRepoPrices names what a repository config still carries', () => {
  assert.deepEqual(legacyRepoPrices({ prices: { opus: {} }, providers: { codex: { prices: {}, models: {} } } }), ['prices', 'providers.codex.prices']);
  assert.deepEqual(legacyRepoPrices({ providers: { codex: { models: {} } } }), []);
  assert.deepEqual(legacyRepoPrices(null), []);
});

test('a key ends at a version boundary: an unknown version is unknown, never an older price', () => {
  const keys = Object.keys(DEFAULT_PRICES);
  for (const model of ['claude-opus-5-6', 'claude-opus-50', 'claude-sonnet-5-6', 'claude-fable-5-3', 'claude-opus-6']) {
    assert.equal(claudePriceKey(model, keys), null, model);
  }
  assert.equal(claudePriceKey('claude-opus-5-5', keys), 'opus-5-5');
  assert.equal(claudePriceKey('claude-opus-5-5-20261201', keys), 'opus-5-5');
  assert.equal(claudePriceKey('claude-opus-5-20261201', keys), 'opus-5');
  assert.equal(claudePriceKey('claude-opus-5', keys), 'opus-5');
  assert.equal(claudePriceKey('claude-opus-4-5-20251101', keys), 'opus'); // an older generation keeps the alias fallback
  assert.equal(usd('claude-opus-5-6', { input_tokens: 1_000_000, output_tokens: 0 }), 0);
  assert.deepEqual(jobCostBreakdown([transcript('claude-opus-5-6', { input_tokens: 5, output_tokens: 5 })], ID, DEFAULT_PRICES).by_role, {});
});

test('an override of cache_write alone drops the inherited 1 hour rate', () => {
  const { claude } = resolvePrices({ env: homeWith({ prices: { 'opus-5-5': { cache_write: 1 } } }) });
  assert.equal(claude['opus-5-5'].cache_write, 1);
  assert.equal(Object.hasOwn(claude['opus-5-5'], 'cache_write_1h'), false);
  const keep = resolvePrices({ env: homeWith({ prices: { 'opus-5-5': { cache_write: 1, cache_write_1h: 3 } } }) }).claude;
  assert.equal(keep['opus-5-5'].cache_write_1h, 3);
});

test('a home config that is valid JSON but not an object warns', () => {
  const warnings = [];
  resolvePrices({ env: homeWith('[1]'), warn: (m) => warnings.push(m) });
  resolvePrices({ env: homeWith('"x"'), warn: (m) => warnings.push(m) });
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /not a JSON object/);
});

test('pricesFor warns once about legacy repository prices and still returns the general prices', () => {
  const messages = [];
  const write = process.stderr.write;
  process.stderr.write = (m) => { messages.push(String(m)); return true; };
  try {
    const found = pricesFor({ prices: { opus: { input: 0 } } }, { env: homeWith() });
    pricesFor({ prices: {} }, { env: homeWith() });
    assert.deepEqual(found.claude, DEFAULT_PRICES);
  } finally { process.stderr.write = write; }
  assert.equal(messages.filter((m) => /still has prices/.test(m)).length, 1);
});
