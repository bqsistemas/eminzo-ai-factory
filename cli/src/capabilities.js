// The capability switches the installer and `eminzo capabilities` write (ADR 0004). Two files can hold them: the machine's
// ~/.eminzo/config.json and a repository's factory/config.local.json. Both are merged key by key and never rewritten whole:
// only `<key>.enabled` of the switches asked for changes, every other key and leaf stays, and a file that is not a JSON object
// is refused, never replaced. Reading the layers (default, machine, repository) is the engine's own resolver.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writeAtomic } from './fs-atomic.js';

/** The switches a person can set, by the name they type: the config key, a label, and the managed tool behind it (null: none). */
export const SWITCHES = Object.freeze({
  clarify: { key: 'clarify', label: 'Clarify', tool: null },
  codegraph: { key: 'code_index', label: 'Code index (CodeGraph)', tool: 'codegraph' },
  engram: { key: 'memory', label: 'Memory (Engram)', tool: 'engram' },
});
export const SWITCH_NAMES = Object.freeze(Object.keys(SWITCHES));
/** The switches the installer owns: Clarify is not offered there. */
export const TOOL_SWITCHES = Object.freeze({ codegraph: 'code_index', engram: 'memory' });

export const homeConfigPath = (home) => join(home, '.eminzo', 'config.json');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** @returns {{ data: object | null, exists: boolean, problem: string | null }} */
function readJson(file) {
  if (!existsSync(file)) return { data: null, exists: false, problem: null };
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { return { data: null, exists: true, problem: 'the file is not valid JSON' }; }
  if (!isObject(data)) return { data: null, exists: true, problem: 'the file is not a JSON object' };
  return { data, exists: true, problem: null };
}

/**
 * Sets `<key>.enabled` for each key of `switches` (`{ code_index: true, memory: false, clarify: ... }`) in `file`.
 * @returns {{ action: 'create' | 'update' | 'same' | 'refuse', file: string, reason?: string }}
 */
export function writeSwitchesTo(file, switches, { dryRun = false } = {}) {
  const { data, exists, problem } = readJson(file);
  if (problem) return { action: 'refuse', file, reason: `${file}: ${problem}; it was left as it is` };
  const next = { ...(data ?? {}) };
  for (const [key, enabled] of Object.entries(switches)) {
    if (enabled === undefined) continue;
    next[key] = { ...(isObject(next[key]) ? next[key] : {}), enabled };
  }
  if (exists && JSON.stringify(next) === JSON.stringify(data)) return { action: 'same', file };
  if (!dryRun) writeAtomic(file, `${JSON.stringify(next, null, 2)}\n`, { mode: exists ? undefined : 0o644 });
  return { action: exists ? 'update' : 'create', file };
}

/** The machine's switches (~/.eminzo/config.json). */
export const writeSwitches = (home, switches, opts) => writeSwitchesTo(homeConfigPath(home), switches, opts);

/** What ~/.eminzo/config.json says per tool: true, false, or undefined when the key is absent (or the file unreadable). */
export function homeChoices(home) {
  const { data } = readJson(homeConfigPath(home));
  const of = (key) => (typeof data?.[key]?.enabled === 'boolean' ? data[key].enabled : undefined);
  return { codegraph: of(TOOL_SWITCHES.codegraph), engram: of(TOOL_SWITCHES.engram) };
}

/**
 * What a text install (no installer screen) writes, from its flags. `installed` says per tool whether it is on this machine after
 * the run (a tool that failed to install is never turned on). `--no-tools` turns both off, `--with` turns those on and touches
 * nothing else, `--yes` takes the defaults (both on) unless the file already chose. No flag, no change.
 * @returns {{ action: 'create' | 'update' | 'same' | 'refuse' | 'none', file?: string, reason?: string }}
 */
export function applyInstallChoice(home, { yes = false, noTools = false, with: names = [], installed = {}, dryRun = false } = {}) {
  const ready = (tool) => installed[tool] !== false;
  const switches = {};
  if (noTools) for (const key of Object.values(TOOL_SWITCHES)) switches[key] = false;
  else if (names.length) { for (const tool of names) if (TOOL_SWITCHES[tool] && ready(tool)) switches[TOOL_SWITCHES[tool]] = true; }
  else if (yes) {
    const before = homeChoices(home);
    for (const [tool, key] of Object.entries(TOOL_SWITCHES)) if (ready(tool) || before[tool] === false) switches[key] = before[tool] ?? true;
  }
  if (!Object.keys(switches).length) return { action: 'none' };
  return writeSwitches(home, switches, { dryRun });
}
