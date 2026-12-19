// Capability switches (ADR 0004), read in layers, lowest to highest:
//   default (everything off) < ~/.eminzo/config.json (this machine) < factory/config.json (the team) < factory/config.local.json (the person).
// A layer that lacks a key falls through to the layers below, per leaf, so turning a capability on commits nothing.
// resolveCapabilities() is pure; readCapabilities() reads the files. The home file is read only here: a broken one
// stops `capabilities` and whatever asks for a switch, never a command that does not.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CAPABILITY_KEYS, ISSUE_COMMENT_SOURCES, Refused, capabilityProblem, effectiveConfig } from './util.js';
import { homeOf } from './sync-local.js';

export const HOME_CONFIG = '~/.eminzo/config.json';
export const TEAM_CONFIG = 'factory/config.json';
const LAYERS = ['home', 'team', 'local']; // lowest to highest, above the default

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The default of every leaf: Clarify on, the code index and memory off, issue comments from the issue's author only. */
const DEFAULTS = Object.freeze({
  clarify: { enabled: true },
  code_index: { enabled: false },
  memory: { enabled: false },
  issue_comments: { from: ISSUE_COMMENT_SOURCES[0], answers_needs_info: ISSUE_COMMENT_SOURCES[0] },
});

/**
 * The answer for each capability. `layers` is `{ home, team, local }`, each a parsed (validated) config object or null.
 * Each leaf takes the highest layer that sets it; `sources` says which layer set each leaf; `source` is the highest layer that set any of them.
 */
export function resolveCapabilities({ home = null, team = null, local = null } = {}) {
  const layers = { home, team, local };
  const out = {};
  for (const key of CAPABILITY_KEYS) {
    const value = { ...DEFAULTS[key] };
    const sources = Object.fromEntries(Object.keys(value).map((leaf) => [leaf, 'default']));
    let source = 'default';
    for (const layer of LAYERS) {
      const set = isObject(layers[layer]?.[key]) ? layers[layer][key] : null;
      if (!set) continue;
      for (const leaf of Object.keys(DEFAULTS[key])) {
        if (Object.hasOwn(set, leaf)) { value[leaf] = set[leaf]; sources[leaf] = layer; source = layer; }
      }
    }
    out[key] = { ...value, source, sources };
  }
  return out;
}

/** The capability keys of one layer, each checked; a bad one is a Refused naming the file and the key. */
function checked(where, data) {
  if (data === undefined) return null;
  if (!isObject(data)) throw new Refused(`${where}: must be a JSON object`);
  for (const key of CAPABILITY_KEYS) {
    const problem = Object.hasOwn(data, key) ? capabilityProblem(key, data[key]) : null;
    if (problem) throw new Refused(`${where}: ${key}: ${problem}`);
  }
  return data;
}

function readHome(env) {
  const file = join(homeOf(env), '.eminzo', 'config.json');
  if (!existsSync(file)) return null;
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Refused(`${HOME_CONFIG}: the file is not valid JSON`); }
  return checked(HOME_CONFIG, data);
}

/**
 * The capabilities of this machine and, when `root` is a factory checkout, of this repository.
 * `tracked` and `warn` are effectiveConfig's (a config.local.json that git tracks is ignored).
 */
export function readCapabilities({ root = null, env = process.env, tracked, warn } = {}) {
  const home = readHome(env);
  if (!root || !existsSync(join(root, TEAM_CONFIG))) return resolveCapabilities({ home });
  const opts = {};
  if (tracked) opts.tracked = tracked;
  if (warn) opts.warn = warn;
  const { team, local } = effectiveConfig(root, opts); // validates config.local.json whole, naming the file and key
  return resolveCapabilities({ home, team: checked(TEAM_CONFIG, team), local });
}

/** One line per value: "<key>.<leaf> <value> <source>". */
export function capabilitiesText(caps) {
  return CAPABILITY_KEYS.flatMap((key) => Object.keys(DEFAULTS[key]).map((leaf) => `${key}.${leaf} ${caps[key][leaf]} ${caps[key].sources[leaf]}`)).join('\n');
}
