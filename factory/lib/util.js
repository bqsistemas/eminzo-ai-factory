// Shared helpers for the factory scripts: paths, config, files and child processes.
// Node 22.13 ESM, no dependencies.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { relatedCheckoutsProblem } from './related-repos.js';

/** A job id: a 3-digit (or longer) number, then a lowercase slug. Never a path. */
export const JOB_ID = /^\d{3,}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A transition or request the rules do not allow. The CLI exits 1. */
export class Refused extends Error {}
/** Bad arguments. The CLI exits 2. */
export class Usage extends Error {}

/** Runs a command without a shell. Never throws; check `.status` and `.error`. */
export function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
}

/** Runs a command and returns stdout, or throws with its stderr. */
export function mustRun(cmd, args, opts = {}) {
  const res = run(cmd, args, opts);
  if (res.error || res.status !== 0) {
    const why = (res.stderr || res.error?.message || `exit ${res.status}`).trim().split('\n').slice(-3).join(' ');
    throw new Error(`${cmd} ${args.slice(0, 2).join(' ')} failed: ${why}`);
  }
  return res.stdout;
}

/**
 * The main checkout. FACTORY_ROOT wins; otherwise the folder holding git's common
 * directory, which is the main checkout's top level even when run from a worktree.
 */
export function factoryRoot() {
  if (process.env.FACTORY_ROOT) return resolve(process.env.FACTORY_ROOT);
  const res = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (res.status !== 0) throw new Error('not inside a git repository (set FACTORY_ROOT)');
  return dirname(res.stdout.trim());
}

/**
 * The engine folder (the one holding lib/, bin/, roles/, templates/ and the dashboard) when the
 * engine runs as the installed `eminzo` CLI, whose entry point sets EMINZO_ENGINE; null when the
 * engine is committed in the repo (this repo, a kit install), which keeps every path as before.
 */
export function installedEngine() {
  const dir = process.env.EMINZO_ENGINE;
  return dir ? resolve(dir) : null;
}

/** Where the engine's own files live: the installed engine, or <root>/factory. Repo data never comes from here. */
export function engineDir(root) {
  return installedEngine() ?? join(root, 'factory');
}

/** How a message names an engine command: `eminzo <name>` from the installed CLI, `factory/bin/<name>` otherwise. */
export function engineCommand(name) {
  return installedEngine() ? `eminzo ${name}` : `factory/bin/${name}`;
}

/** The effective config: factory/config.json plus the developer's factory/config.local.json (see effectiveConfig). */
export function loadConfig(root, opts) {
  return effectiveConfig(root, opts).config;
}

/** A per-developer, gitignored override of a few config.json keys, read from the main checkout. */
export const LOCAL_CONFIG = 'factory/config.local.json';
/** The only keys config.local.json may set. Every other key (routing, models, protected tests, ...) is team policy. */
export const OVERRIDABLE = Object.freeze(['concurrency', 'default_provider', 'language', 'max_rounds', 'auto_merge', 'spec_review', 'discovery', 'run_mode']);
/** Keys only config.local.json may set, with their own rule: personal data, not an override of a team value. */
export const LOCAL_ONLY = Object.freeze(['related_checkouts', 'sync']);
/** Capability switches (ADR 0004), read in layers by capabilities.js; every layer may carry them. Not overrides of a team value. */
export const CAPABILITY_KEYS = Object.freeze(['clarify', 'code_index', 'memory', 'issue_comments']);
/** Who may write issue comments the engine reads: the issue's author only, or the team. */
export const ISSUE_COMMENT_SOURCES = Object.freeze(['author', 'team']);
/** The discovery methods of the product stage (see discovery.js): Eminzo's basic one, and Google's Elephant-Goldfish. */
export const DISCOVERY_METHODS = Object.freeze(['eminzo', 'elephant-goldfish']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = (v) => Number.isInteger(v) && v >= 1;

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Why a `sync.url` is not allowed, or null: an absolute https:// URL (http:// only for localhost, 127.0.0.1 or ::1),
 * without user, password, query or fragment. A base path is allowed. The rule of config.local.json and ~/.eminzo/config.json.
 */
export function syncUrlProblem(value) {
  if (typeof value !== 'string' || !value.trim()) return 'url must be a non-empty string';
  let url;
  try { url = new URL(value); } catch { return 'url must be an absolute URL such as https://eminzo.example.com'; }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    return 'url must start with https:// (http:// only for localhost, 127.0.0.1 or ::1)';
  }
  if (url.username || url.password) return 'url must not carry a user or a password';
  if (url.search || url.hash || value.includes('?') || value.includes('#')) return 'url must not have a query or a fragment';
  return null;
}

/** Why a capability value (any layer) is not allowed, or null: a switch is `{ enabled: boolean }`, issue_comments has `from` and `answers_needs_info`. */
export function capabilityProblem(key, value) {
  if (!isPlainObject(value)) return 'must be an object';
  const allowed = key === 'issue_comments' ? ['from', 'answers_needs_info'] : ['enabled'];
  for (const [leaf, v] of Object.entries(value)) {
    if (!allowed.includes(leaf)) return `${leaf} is not a key of ${key} (allowed: ${allowed.join(', ')})`;
    if (key === 'issue_comments' ? !ISSUE_COMMENT_SOURCES.includes(v) : typeof v !== 'boolean') {
      return `${leaf} must be ${key === 'issue_comments' ? ISSUE_COMMENT_SOURCES.map((x) => `"${x}"`).join(' or ') : 'true or false'}`;
    }
  }
  return null;
}

/** Why a local value is not allowed, or null when it is. Reads the team config only through own keys. */
function localProblem(team, key, value) {
  switch (key) {
    case 'concurrency':
      return isCount(value) ? null : 'must be an integer >= 1';
    case 'language':
      return typeof value === 'string' && LANGUAGES.includes(value) ? null : `must be one of ${LANGUAGES.join(', ')}`;
    case 'max_rounds': {
      const limit = Object.hasOwn(team, 'max_rounds') ? team.max_rounds : 3;
      return isCount(value) && value <= limit ? null : `must be an integer from 1 to the team max_rounds (${JSON.stringify(limit)})`;
    }
    case 'auto_merge':
      return value === false ? null : 'can only be false (a local file may turn auto-merge off, never on)';
    case 'default_provider': {
      const providers = Object.hasOwn(team, 'providers') && isPlainObject(team.providers) ? team.providers : {};
      return typeof value === 'string' && Object.hasOwn(providers, value) ? null : 'must be a provider declared in the team providers';
    }
    case 'spec_review':
      // No limit from the team value: a developer turns the review on or off for themselves.
      return specReviewProblem(value);
    case 'discovery':
      // A person's own way of exploring an idea; it never changes what the factory builds.
      return typeof value === 'string' && DISCOVERY_METHODS.includes(value) ? null : `must be one of ${DISCOVERY_METHODS.join(', ')}`;
    case 'run_mode':
      // Narrowing only: a local "own" stops one developer from taking the queue; a local "queue" would claim teammates' issues.
      return value === 'own' ? null : 'can only be "own" (a local file may stop taking the queue, never start it)';
    case 'related_checkouts':
      // Where this person cloned each related repository; a slug the team list lacks is tolerated.
      return relatedCheckoutsProblem(value);
    case 'sync':
      // The web this person pairs with (`eminzo sync login`): { "url": "<base URL>" } and nothing else.
      if (!isPlainObject(value) || Object.keys(value).length !== 1 || !Object.hasOwn(value, 'url')) return 'must be an object with only "url", like { "url": "https://eminzo.example.com" }';
      return syncUrlProblem(value.url);
    case 'clarify': case 'code_index': case 'memory': case 'issue_comments':
      return capabilityProblem(key, value);
    default:
      return `not an overridable key (allowed: ${[...OVERRIDABLE, ...LOCAL_ONLY, ...CAPABILITY_KEYS].join(', ')})`;
  }
}

/**
 * Validates a parsed config.local.json against the team config, all or nothing: returns
 * nothing when every key is allowed and every value is within its rule, or throws Refused
 * for the first bad key in file order. Never mutates either object.
 */
export function validateLocal(team, local) {
  if (!isPlainObject(local)) throw new Refused('config.local.json: must be a JSON object');
  for (const key of Object.keys(local)) {
    const problem = localProblem(isPlainObject(team) ? team : {}, OVERRIDABLE.includes(key) || LOCAL_ONLY.includes(key) || CAPABILITY_KEYS.includes(key) ? key : null, local[key]);
    if (problem) throw new Refused(`config.local.json: ${key}: ${problem}`);
  }
}

/** True when git tracks config.local.json in the root (index included). Git failing means not tracked. */
function localTracked(root) {
  const res = run('git', ['ls-files', '--error-unmatch', '--', LOCAL_CONFIG], { cwd: root });
  return !res.error && res.status === 0;
}

/**
 * factory/config.json merged with factory/config.local.json. Without the local file the team
 * config is returned as is (git is not asked). A local file tracked by git is ignored with a
 * warning: a shared file is not a local override. Otherwise it is parsed and validated whole
 * before anything is merged; any failure is a Refused. `overrides` lists the applied OVERRIDABLE keys, sorted;
 * `localOnly` the LOCAL_ONLY keys present (they enter `config` but are not overrides).
 * @param {{ tracked?: (root: string) => boolean, warn?: (text: string) => void }} [opts]
 * @returns {{ config: object, team: object, local: object | null, overrides: string[], localOnly: string[] }}
 */
export function effectiveConfig(root, { tracked = localTracked, warn = (text) => process.stderr.write(`${text}\n`) } = {}) {
  const team = JSON.parse(readFileSync(join(root, 'factory/config.json'), 'utf8'));
  const file = join(root, LOCAL_CONFIG);
  if (!existsSync(file)) return { config: team, team, local: null, overrides: [], localOnly: [] };
  if (tracked(root)) {
    warn(`warning: ${LOCAL_CONFIG} is tracked by git, so it is ignored; untrack it with git rm --cached ${LOCAL_CONFIG}`);
    return { config: team, team, local: null, overrides: [], localOnly: [] };
  }
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    throw new Refused(`config.local.json: cannot be read (${err.code ?? err.message})`);
  }
  let local;
  try {
    local = JSON.parse(text);
  } catch (err) {
    throw new Refused(`config.local.json: not valid JSON (${err.message})`);
  }
  validateLocal(team, local);
  const overrides = Object.keys(local).filter((k) => OVERRIDABLE.includes(k)).sort();
  const localOnly = Object.keys(local).filter((k) => LOCAL_ONLY.includes(k)).sort();
  const config = { ...team };
  for (const key of [...overrides, ...localOnly]) config[key] = local[key];
  return { config, team, local, overrides, localOnly };
}

/** The default `selfcheck.ac_pattern`: how a test names the acceptance criterion it proves. */
export const DEFAULT_AC_PATTERN = 'AC-\\d+';

/**
 * The base ref of the factory: `base` in config.json, shaped `<remote>/<branch>`.
 * There is no default: a repo must say where its jobs start from.
 * @returns {{base: string, remote: string, branch: string}}
 */
export function baseRef(config) {
  const base = config?.base;
  const match = typeof base === 'string' ? /^([^/\s]+)\/(\S+)$/.exec(base) : null;
  if (!match) {
    throw new Error(`factory/config.json: base must be "<remote>/<branch>", got ${JSON.stringify(base) ?? String(base)}`);
  }
  return { base, remote: match[1], branch: match[2] };
}

/** Languages the factory writes in. Missing config means English. */
export const LANGUAGES = Object.freeze(['en', 'es', 'pt']);

/** The configured language: 'en' when absent, a member of LANGUAGES, or an error. */
export function configLanguage(config) {
  const value = config?.language;
  if (value === undefined) return 'en';
  if (typeof value === 'string' && LANGUAGES.includes(value)) return value;
  throw new Error(`factory/config.json: language must be "en", "es" or "pt", got ${JSON.stringify(value) ?? String(value)}`);
}

/** True unless `learnings.share` is false in the config (records are then kept on this machine). Anything else is an error. */
export function learningsShare(config) {
  const value = config?.learnings;
  if (value === undefined) return true;
  if (!isPlainObject(value) || (value.share !== undefined && typeof value.share !== 'boolean')) {
    throw new Error(`factory/config.json: learnings must be an object like { "share": false }, got ${JSON.stringify(value) ?? String(value)}`);
  }
  return value.share !== false;
}

/** The risk levels a `spec_review` list may name. */
export const SPEC_REVIEW_RISKS = Object.freeze(['low', 'medium', 'high']);

/** Why a `spec_review` value is not allowed, or null: false, true, or a list of SPEC_REVIEW_RISKS (empty means false). */
function specReviewProblem(value) {
  if (value === false || value === true) return null;
  if (Array.isArray(value) && value.every((risk) => SPEC_REVIEW_RISKS.includes(risk))) return null;
  return `must be false, true or a list of risk levels (${SPEC_REVIEW_RISKS.join(', ')})`;
}

/**
 * Whether a job of this risk stops at spec-review after the spec: the one place that reads the
 * effective `spec_review`. Missing or false: never; true: always; a list: when it names the risk.
 * Any other value is a Refused that names the key.
 */
export function specReviewFor(config, risk) {
  const value = config !== null && typeof config === 'object' && Object.hasOwn(config, 'spec_review') ? config.spec_review : false;
  const problem = specReviewProblem(value);
  if (problem) throw new Refused(`spec_review ${problem}, got ${JSON.stringify(value) ?? String(value)}`);
  if (value === true) return true;
  if (value === false) return false;
  return value.includes(risk);
}

export function jobDir(root, id) {
  if (typeof id !== 'string' || !JOB_ID.test(id)) throw new Usage(`not a job id: ${JSON.stringify(id)}`);
  return join(root, 'factory/jobs', id);
}

/** Claude Code's transcript folder for this checkout. */
export function transcriptsDir(root) {
  return process.env.FACTORY_TRANSCRIPTS || join(homedir(), '.claude/projects', root.replace(/[/.]/g, '-'));
}

/** Codex account home, with an isolated override for tests/operators. */
export function codexSessionsDir() {
  return process.env.FACTORY_CODEX_SESSIONS || join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
}

export function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** First line of a file without its line ending, or null when the file is missing. */
export function firstLine(file) {
  const text = readText(file);
  return text === null ? null : text.replace(/^﻿/, '').split(/\r?\n/, 1)[0];
}

/** Writes through a temp file and a rename, so readers never see half a file. */
export function writeAtomic(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

export function tail(text, n) {
  return String(text).replace(/\n+$/, '').split('\n').slice(-n).join('\n');
}

export const now = () => new Date().toISOString();

/** True when this module is the script node was started with. */
export function isMain(url) {
  try {
    return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(url));
  } catch {
    return false;
  }
}

/**
 * Runs a CLI main, mapping Refused/Usage/other errors to exit codes 1/2/1. A main that returns a promise is awaited
 * (the same mapping applies to its rejection); a synchronous main runs as before.
 */
export function runCli(main) {
  const fail = (err) => {
    if (err instanceof Usage) {
      process.stderr.write(`usage: ${err.message}\n`);
      process.exitCode = 2;
    } else if (err instanceof Refused) {
      process.stderr.write(`refused: ${err.message}\n`);
      process.exitCode = 1;
    } else {
      process.stderr.write(`error: ${err.message}\n`);
      process.exitCode = 1;
    }
  };
  try {
    const result = main(process.argv.slice(2));
    if (result && typeof result.then === 'function') return result.then((code) => { process.exitCode = code ?? 0; }, fail);
    process.exitCode = result ?? 0;
  } catch (err) {
    fail(err);
  }
  return undefined;
}

/**
 * The engine's version: EMINZO_VERSION (set by the CLI entry point), else the version the CLI build
 * recorded next to the installed engine (EMINZO_ENGINE/../build.json), else cli/package.json of the
 * repo that commits the engine. null when none can be read.
 */
/** The npm name of the engine package (cli/package.json). */
export const ENGINE_PACKAGE = '@eminzo/factory';

export function engineVersion(env = process.env, here = dirname(fileURLToPath(import.meta.url))) {
  const fromEnv = String(env.EMINZO_VERSION ?? '').trim();
  if (fromEnv) return fromEnv;
  const candidates = [
    ...(env.EMINZO_ENGINE ? [{ path: join(resolve(env.EMINZO_ENGINE), '..', 'build.json') }] : []),
    // A user repo may have its own cli/package.json: only the engine package's counts.
    { path: join(here, '..', '..', 'cli', 'package.json'), name: ENGINE_PACKAGE },
  ];
  for (const { path, name } of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(path, 'utf8'));
      if (name && pkg.name !== name) continue;
      const version = pkg.version;
      if (typeof version === 'string' && version.trim()) return version.trim();
    } catch { /* try the next place */ }
  }
  return null;
}
