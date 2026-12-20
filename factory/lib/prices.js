// Model prices, in USD per million tokens. They live in the engine (the defaults below, versioned with each release) and in
// ~/.eminzo/config.json (this machine's overrides: `prices` for Claude, `codex_prices` for Codex). A repository's factory/config.json
// does not carry prices: a repository that still has them is ignored, and `eminzo doctor` says they moved.
// Source of the Claude rates: https://platform.claude.com/docs/en/about-claude/pricing
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { homeOf } from './sync-local.js';

const entry = (input, output, cache_write, cache_write_1h, cache_read) => ({ input, output, cache_write, cache_write_1h, cache_read });
const FABLE_5_2 = entry(8, 40, 10, 16, 0.2);
const OPUS_5_5 = entry(4, 20, 5, 8, 0.2);
const SONNET_5_5 = entry(2, 10, 2.5, 4, 0.1);
// haiku-5-5 is priced for prompts up to 100k tokens; the dearer tier of longer prompts is not modelled (out of scope).
const HAIKU_5_5 = entry(0.1, 0.5, 0.125, 0.2, 0.01);

/**
 * Claude defaults. A key is matched as a substring of the transcript's model id, the longest key first (see claudePriceKey),
 * so `opus-5-5` wins over `opus`. The bare aliases are fallbacks and equal the latest version.
 * `cache_write` is the 5 minute rate, `cache_write_1h` the 1 hour rate.
 */
export const DEFAULT_PRICES = Object.freeze({
  'fable-5-2': FABLE_5_2,
  'mythos-5-2': FABLE_5_2,
  'fable-5-1': entry(10, 50, 12.5, 20, 0.25),
  'fable-5': entry(10, 50, 12.5, 20, 1),
  'opus-5-5': OPUS_5_5,
  'opus-5': entry(5, 25, 6.25, 10, 0.5),
  'sonnet-5-5': SONNET_5_5,
  'sonnet-5': entry(2, 10, 2.5, 4, 0.2),
  'haiku-5-5': HAIKU_5_5,
  fable: FABLE_5_2,
  opus: OPUS_5_5,
  sonnet: SONNET_5_5,
  haiku: HAIKU_5_5,
});

/** Codex prices are exact model ids (see codexAccounting). */
export const DEFAULT_CODEX_PRICES = Object.freeze({
  'gpt-6-luna': { input: 0.1, output: 0.5, cache_read: 0.01, cache_write: 0.125 },
  'gpt-6.1-sol': { input: 2, output: 10, cache_read: 0.1, cache_write: 2.5 },
});

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonNegative = (n) => Number.isFinite(n) && n >= 0;
const CLAUDE_FIELDS = ['input', 'output', 'cache_write', 'cache_read'];
const CODEX_FIELDS = ['input', 'output', 'cache_write', 'cache_read'];

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The Claude key that names `model`, the longest first, or null. A key must end at a version boundary, so an unknown
 * `opus-5-6` or `opus-50` is unknown (null), not priced as `opus-5`. A date suffix (`-20261201`, 3 or more digits) or any
 * non-digit after the key is fine. A bare alias (`opus`, no digit in the key) is the fallback for older generations too, as
 * before (`claude-opus-4-5`), but not for generation 5 or later, which the table either names or does not know.
 */
export function claudePriceKey(model, keys) {
  const id = typeof model === 'string' ? model : '';
  const named = (k) => {
    const alias = !/\d/.test(k);
    const re = new RegExp(`${escape(k)}(?:-?(\\d+))?`, 'g');
    for (const m of id.matchAll(re)) {
      const version = m[1];
      if (version === undefined || version.length >= 3 && m[0].includes('-')) return true; // nothing follows, or a date
      if (alias && Number(version) < 5 && m[0].includes('-')) return true;
    }
    return false;
  };
  return [...keys].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)).find(named) ?? null;
}

const warned = new Set();
export const warnOnce = (message) => {
  if (warned.has(message)) return;
  warned.add(message);
  process.stderr.write(`warning: ${message}\n`);
};

/** `defaults` with `overrides` applied per key; a key whose merged entry is not a full valid price is ignored with a warning. */
function overlay(defaults, overrides, fields, where, warn) {
  const out = { ...defaults };
  if (overrides === undefined) return out;
  if (!isObject(overrides)) {
    warn(`${where}: must be an object of prices by model; ignored`);
    return out;
  }
  for (const [key, value] of Object.entries(overrides)) {
    const merged = isObject(value) ? { ...(defaults[key] ?? {}), ...value } : null;
    // An overridden cache_write without its own 1 hour rate must not keep the default's: 1 hour falls back to the new cache_write.
    if (merged && Object.hasOwn(value, 'cache_write') && !Object.hasOwn(value, 'cache_write_1h')) delete merged.cache_write_1h;
    const optional = merged && Object.hasOwn(merged, 'cache_write_1h') ? ['cache_write_1h'] : [];
    if (!merged || ![...fields, ...optional].every((f) => nonNegative(merged[f]))) {
      warn(`${where}.${key}: needs non-negative numbers for ${fields.join(', ')}; ignored`);
      continue;
    }
    out[key] = merged;
  }
  return out;
}

/**
 * The prices in force on this machine: the engine defaults, then ~/.eminzo/config.json (`prices`, `codex_prices`).
 * Never throws: an unreadable file or a malformed entry is ignored with a warning and the defaults stand.
 * @returns {{claude: Record<string, object>, codex: Record<string, object>}}
 */
export function resolvePrices({ env = process.env, warn = warnOnce } = {}) {
  const file = join(homeOf(env), '.eminzo', 'config.json');
  let home = null;
  if (existsSync(file)) {
    try { home = JSON.parse(readFileSync(file, 'utf8')); } catch { warn('~/.eminzo/config.json is not valid JSON; its prices are ignored'); }
  }
  if (home !== null && !isObject(home)) warn('~/.eminzo/config.json is not a JSON object; its prices are ignored');
  const data = isObject(home) ? home : {};
  return {
    claude: overlay(DEFAULT_PRICES, data.prices, CLAUDE_FIELDS, '~/.eminzo/config.json prices', warn),
    codex: overlay(DEFAULT_CODEX_PRICES, data.codex_prices, CODEX_FIELDS, '~/.eminzo/config.json codex_prices', warn),
  };
}

/** The price settings a repository config still carries (they moved to the general config and are ignored). */
export function legacyRepoPrices(config) {
  const found = [];
  if (isObject(config) && Object.hasOwn(config, 'prices')) found.push('prices');
  if (isObject(config?.providers?.codex) && Object.hasOwn(config.providers.codex, 'prices')) found.push('providers.codex.prices');
  return found;
}

/** The one warning for a repository config that still carries prices; `found` is legacyRepoPrices' answer. */
export const legacyPricesMessage = (found) => `factory/config.json still has ${found.join(', ')}; the engine ignores them. Prices come from the engine defaults and ~/.eminzo/config.json (prices, codex_prices); remove them from the repository`;

/** `resolvePrices`, after warning once when this repository's config still has prices. Call it once per command. */
export function pricesFor(config, options) {
  const found = legacyRepoPrices(config);
  if (found.length) warnOnce(legacyPricesMessage(found));
  return resolvePrices(options);
}
