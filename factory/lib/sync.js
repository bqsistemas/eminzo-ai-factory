// factory/bin/sync (`eminzo sync`): the `job.snapshot` events of the local job index and the web they go to.
//
//   sync                       send each job to its workspace: the one it is marked with, else the active one (sync-send.js)
//   sync use [<workspace>]     set (or print) the active workspace, as one JSON object (sync-use.js; local, no network, no store)
//   sync login [--json] [--url <address>]   pair this computer with a workspace (sync-login.js; device flow, secure store)
//   sync forget <address> [--json]          remove the pairings of a web, their credentials and job marks (sync-forget.js; local only)
//   sync status                the pairings as one JSON object on stdout (sync-send.js)
//   sync share [--off] <owner/name>...   ask the paired workspace for repositories, or switch them off here (sync-share.js)
//   sync --dry-run [--job <owner>/<name>#<issue> | #<issue> | <issue>]
//
// This file only reads the index and dispatches: it never touches the network itself (no fetch, no hostname, no network or
// process module). The modules that do (sync-login.js, sync-send.js, sync-share.js, secret-store.js) are loaded with
// import() only for the subcommands that need them, so --dry-run and use load none of them and stay without network. The index is opened
// read-only (index-read.js) and the `title` column is never read.
//
// --dry-run: stdout is one JSON array with the snapshots that validate. stderr: one line per skipped job and per invalid
// snapshot (job key and reason or error paths; never a value, a title or a path) and a summary. Exit 0 when no snapshot is
// invalid, 1 when one is, the index is unavailable, the contract cannot be used or --job matches nothing, 2 for a wrong use.
import { isAbsolute, join } from 'node:path';

import { buildSnapshot, blockersOf, snapshotSchema, validateSnapshot } from './job-snapshot.js';
import { indexPath, requireSqlite, repositorySlug } from './index-db.js';
import { readIndex } from './index-read.js';
import { isRepoSlug } from './related-repos.js';
import { JOB_ID, Refused, Usage, effectiveConfig, factoryRoot, isMain, runCli } from './util.js';

const USAGE = 'sync [login [--json] [--url <address>] | forget <address> [--json] | status | --dry-run [--job <ref>]] | sync use [<workspace>] | sync share [--off] <owner/name>... (<ref>: <owner>/<name>#<issue>, #<issue> or <issue>; <workspace>: a workspace id or slug)';
const GITHUB_REPO = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}$/;
const MAX_ISSUE = 2147483647;

// The columns are named: `title` and `*` never appear. The folder of a job is local_path + factory/jobs + job_key.
const QUERY = `SELECT job.repository_id AS repository_id, job.job_key AS job_key, job.data AS data, repository.local_path AS local_path
  FROM job JOIN repository ON repository.id = job.repository_id`;

const positive = (v) => Number.isSafeInteger(v) && v >= 1 && v <= MAX_ISSUE;

/**
 * The snapshots of the jobs of the index, in a stable order (repository, issue, updated).
 * `only` is `{ repo, issue }` (repo as `owner/name`, any case) or null for every job.
 * @returns {{ available: true, snapshots: { key: string, snapshot: object, errors: object[] }[], skipped: { key: string, reason: string }[] }
 *   | { available: false, reason: string }}
 */
export function readSnapshots({ path = indexPath(), only = null, loadSqlite = requireSqlite } = {}) {
  const read = readIndex(path, (db) => db.prepare(QUERY).all(), { loadSqlite });
  if (!read.available) return { available: false, reason: read.reason };

  const items = [];
  const skipped = [];
  for (const row of read.value) {
    const repo = String(row.repository_id);
    let job = null;
    try { job = JSON.parse(String(row.data)); } catch { /* skipped below */ }
    const issue = job && typeof job === 'object' ? job.issue : null;
    if (only && (repo.toLowerCase() !== only.repo.toLowerCase() || issue !== only.issue)) continue;
    const key = `${repo}#${positive(issue) ? issue : '?'}`;
    const skip = (reason) => skipped.push({ key, reason });
    if (!job || typeof job !== 'object' || Array.isArray(job)) { skip('the job data is not a JSON object'); continue; }
    if (!GITHUB_REPO.test(repo)) { skip('the repository is not a GitHub owner/name'); continue; }
    if (!positive(issue)) { skip('the job has no issue number'); continue; }
    if (typeof job.updated !== 'string' || !job.updated) { skip('the job has no updated time'); continue; }
    const base = row.local_path;
    if (typeof base !== 'string' || !isAbsolute(base) || !JOB_ID.test(String(row.job_key))) { skip('the job folder is unknown'); continue; }
    const blockers = blockersOf(join(base, 'factory', 'jobs', String(row.job_key)));
    if (blockers === null) { skip('the job folder cannot be read'); continue; }
    try {
      const snapshot = buildSnapshot(job, { repo, blockers });
      items.push({ key, issue, updated: job.updated, snapshot, errors: validateSnapshot(snapshot) });
    } catch (err) {
      skip(String(err?.message ?? err));
    }
  }
  const by = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  items.sort((a, b) => by(a.key.split('#')[0], b.key.split('#')[0]) || a.issue - b.issue || by(a.updated, b.updated));
  skipped.sort((a, b) => by(a.key, b.key));
  return { available: true, snapshots: items.map(({ key, snapshot, errors }) => ({ key, snapshot, errors })), skipped };
}

/** `--job` value to `{ repo, issue }` (repo null: the one of the current directory), or a Usage error. */
function parseRef(ref) {
  const full = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})#([1-9]\d{0,9})$/.exec(ref);
  const bare = /^#?([1-9]\d{0,9})$/.exec(ref);
  const issue = Number(full ? full[3] : bare?.[1]);
  if ((!full && !bare) || !positive(issue)) throw new Usage(`--job takes <owner>/<name>#<issue>, #<issue> or <issue> (a job id is not accepted)\n${USAGE}`);
  return { repo: full ? `${full[1]}/${full[2]}` : null, issue };
}

function parseArgs(args) {
  if (args.length === 0) return { kind: 'send' };
  if (args[0] === 'login') return parseLogin(args.slice(1));
  if (args[0] === 'forget') return parseForget(args.slice(1));
  if (args[0] === 'status') {
    if (args.length === 1) return { kind: 'status' };
    throw new Usage(`status takes no option (its output is always JSON)\n${USAGE}`);
  }
  if (args[0] === 'share') return parseShare(args.slice(1));
  if (args[0] === 'use') return parseUse(args.slice(1));
  let dryRun = false;
  let ref = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--dry-run') dryRun = true;
    else if (args[i] === '--job') {
      if (ref !== null) throw new Usage(`--job given twice\n${USAGE}`);
      const value = args[++i];
      if (value === undefined || value.startsWith('--')) throw new Usage(`--job needs a value\n${USAGE}`);
      ref = value;
    } else throw new Usage(`unknown option ${JSON.stringify(String(args[i]).slice(0, 40))}\n${USAGE}`);
  }
  if (!dryRun) throw new Usage(USAGE);
  return { kind: 'dry-run', only: ref === null ? null : parseRef(ref) };
}

/** `login [--json] [--url <address>]`: each option at most once; --url takes one value (validated by login, which refuses a bad one). */
function parseLogin(args) {
  let json = false;
  let url = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') {
      if (json) throw new Usage(`--json given twice\n${USAGE}`);
      json = true;
    } else if (args[i] === '--url') {
      if (url !== null) throw new Usage(`--url given twice\n${USAGE}`);
      const value = args[++i];
      if (value === undefined || value.startsWith('--')) throw new Usage(`--url needs a value\n${USAGE}`);
      url = value;
    } else throw new Usage(`login takes only --json and --url <address>\n${USAGE}`);
  }
  return { kind: 'login', json, url };
}

/** `forget <address> [--json]`: exactly one address (not an option); it is validated by forget. */
function parseForget(args) {
  let json = false;
  const addresses = [];
  for (const arg of args) {
    if (arg === '--json') {
      if (json) throw new Usage(`--json given twice\n${USAGE}`);
      json = true;
    } else if (arg.startsWith('-')) throw new Usage(`unknown option ${JSON.stringify(String(arg).slice(0, 40))}\n${USAGE}`);
    else addresses.push(arg);
  }
  if (addresses.length !== 1) throw new Usage(`forget takes one web address\n${USAGE}`);
  return { kind: 'forget', json, address: addresses[0] };
}

/** `use [<workspace>]`: at most one argument, not an option, without control characters, at most 256 characters. Never echoed. */
function parseUse(args) {
  if (args.length === 0) return { kind: 'use', target: null };
  if (args.length > 1) throw new Usage(`use takes at most one workspace\n${USAGE}`);
  const [target] = args;
  if (target.startsWith('-')) throw new Usage(`use takes no option\n${USAGE}`);
  if (!target || target.length > 256 || /\p{Cc}/u.test(target)) throw new Usage(`use takes a workspace id or slug (1 to 256 characters, no control characters)\n${USAGE}`);
  return { kind: 'use', target };
}

/** `share [--off] <owner/name>...`: at least one repository, each `owner/name`, in lower case and without duplicates. */
function parseShare(args) {
  let off = false;
  const repos = [];
  for (const arg of args) {
    if (arg === '--off') {
      if (off) throw new Usage(`--off given twice\n${USAGE}`);
      off = true;
    } else if (arg.startsWith('-')) throw new Usage(`unknown option ${JSON.stringify(String(arg).slice(0, 40))}\n${USAGE}`);
    else if (!isRepoSlug(arg)) throw new Usage(`${JSON.stringify(String(arg).slice(0, 140))} is not <owner>/<name>\n${USAGE}`);
    else repos.push(arg.toLowerCase());
  }
  if (!repos.length) throw new Usage(`share needs at least one <owner>/<name>\n${USAGE}`);
  return { kind: 'share', off, repos: [...new Set(repos)] };
}

/**
 * `args` as given on the command line. `deps` replaces parts for tests (root, out, err, fetch, sleep, random, now,
 * hostname, store, limits, pauseMs). Returns the exit status, or a promise of it for the subcommands that use the network.
 */
export function main(args, { env = process.env, deps = {} } = {}) {
  const command = parseArgs(args);
  if (command.kind === 'dry-run') return dryRun(command.only, env);
  if (command.kind === 'use') return useActive(command.target, env, deps);
  return online(command, env, deps);
}

/** `use`: loaded before online() and without it, so the secure store and the network modules are never loaded. */
async function useActive(target, env, deps) {
  const out = deps.out ?? ((text) => process.stdout.write(text));
  const err = deps.err ?? ((text) => process.stderr.write(text));
  const { use } = await import('./sync-use.js');
  return use({ env, target, out, err });
}

/** The root of the factory checkout of the current folder, or null outside one. */
function rootOrNull() {
  try { return factoryRoot(); } catch { return null; }
}

async function online(command, env, deps) {
  const out = deps.out ?? ((text) => process.stdout.write(text));
  const err = deps.err ?? ((text) => process.stderr.write(text));
  const store = deps.store ?? (await import('./secret-store.js')).secretStore({ env });
  const parts = { ...deps, env, out, err, store };
  if (command.kind === 'login') {
    const { login } = await import('./sync-login.js');
    return login({ ...parts, root: deps.root === undefined ? rootOrNull() : deps.root, json: command.json, url: command.url });
  }
  if (command.kind === 'forget') {
    const { forget } = await import('./sync-forget.js');
    return forget({ ...parts, address: command.address, json: command.json });
  }
  if (command.kind === 'share') {
    const { share } = await import('./sync-share.js');
    return share({ ...parts, repos: command.repos, off: command.off });
  }
  const send = await import('./sync-send.js');
  if (command.kind === 'status') {
    out(`${JSON.stringify(await send.status(parts), null, 2)}\n`);
    return 0;
  }
  return send.sendPending(parts);
}

function dryRun(only, env) {
  const err = (text) => process.stderr.write(`${text}\n`);
  if (only && only.repo === null) {
    let root;
    try { root = factoryRoot(); } catch { throw new Refused('--job needs <owner>/<name>#<issue> outside a git repository'); }
    only.repo = repositorySlug(effectiveConfig(root).config, root);
  }
  try {
    snapshotSchema();
  } catch (e) {
    err(`error: the pinned job.snapshot contract cannot be used (${String(e.message).split('\n')[0]})`);
    return 1;
  }
  const result = readSnapshots({ path: indexPath(env), only });
  if (!result.available) {
    err(`sync: the job index is not available (${result.reason})`);
    return 1;
  }
  const wanted = only ? `${only.repo}#${only.issue}` : null;
  if (only && result.snapshots.length === 0 && result.skipped.length === 0) {
    err(`sync: no job of ${wanted} in the index`);
    return 1;
  }
  for (const { key, reason } of result.skipped) err(`skipped ${key}: ${reason}`);
  const valid = [];
  let invalid = 0;
  for (const { key, snapshot, errors } of result.snapshots) {
    if (errors.length === 0) { valid.push(snapshot); continue; }
    invalid++;
    err(`invalid ${key}: ${errors.map((e) => `${e.path || '/'} (${e.keyword})`).join(', ')}`);
  }
  process.stdout.write(`${JSON.stringify(valid, null, 2)}\n`);
  err(`sync --dry-run: ${valid.length} to send, ${invalid} invalid, ${result.skipped.length} skipped (nothing was sent)`);
  return invalid ? 1 : 0;
}

if (isMain(import.meta.url)) runCli(main);
