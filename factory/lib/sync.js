// factory/bin/sync: the `job.snapshot` events the engine would send to the web, built from the local job index and
// validated against the pinned contract. Today only `--dry-run` exists: nothing is sent and nothing here touches the
// network (no gh, no fetch, no hostname). The index is opened read-only (index-read.js) and the `title` column is never read.
//
//   sync --dry-run [--job <owner>/<name>#<issue> | #<issue> | <issue>]
//
// stdout: one JSON array with the snapshots that validate. stderr: one line per skipped job and per invalid snapshot
// (job key and reason or error paths; never a value, a title or a path) and a summary. Exit 0 when no snapshot is invalid,
// 1 when one is, the index is unavailable, the contract cannot be used or --job matches nothing, 2 for a wrong use.
import { isAbsolute, join } from 'node:path';

import { buildSnapshot, blockersOf, snapshotSchema, validateSnapshot } from './job-snapshot.js';
import { indexPath, requireSqlite, repositorySlug } from './index-db.js';
import { readIndex } from './index-read.js';
import { JOB_ID, Refused, Usage, effectiveConfig, factoryRoot, isMain, runCli } from './util.js';

const USAGE = 'sync --dry-run [--job <owner>/<name>#<issue> | #<issue> | <issue>] (sending to the web does not exist yet: only --dry-run)';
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
  return { only: ref === null ? null : parseRef(ref) };
}

export function main(args, { env = process.env } = {}) {
  const { only } = parseArgs(args);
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
