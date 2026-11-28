// The local job index: a SQLite file written by the engine so Eminzo can group the factory jobs of several
// repositories into one product. It is DERIVED data. factory/jobs/<id>/job.json stays the source of truth and
// `job index rebuild` recreates every row of a repository from those files, so losing or corrupting the index
// never loses anything.
//
// The file is shared by every factory on the machine (WAL mode + a busy timeout), by default
// ~/.eminzo/index.sqlite. EMINZO_INDEX_PATH overrides it ("off" turns the index off); under the Node test runner
// the index is off unless that variable is set, so tests never touch the home folder.
//
// Every public function catches its own errors and never throws: an index problem writes one line to stderr and
// must never stop or change a job. Imports stay literal (the desktop vendors this file's static import closure).
// Node 22.13+ (node:sqlite).
import { createRequire } from 'node:module';
import { mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';

export const SCHEMA_VERSION = 2;
export const TABLES = Object.freeze([
  'product', 'repository', 'cross_repo_task', 'job', 'job_wait', 'stage_event', 'round_check', 'agent_run', 'meta',
]);

const require = createRequire(import.meta.url);

const SCHEMA = [
  `CREATE TABLE product (
    id TEXT PRIMARY KEY, name TEXT, main_repository_id TEXT, created_at TEXT)`,
  `CREATE TABLE repository (
    id TEXT PRIMARY KEY, product_id TEXT REFERENCES product(id) ON DELETE SET NULL, slug TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK (role IN ('main', 'related')), local_path TEXT, has_factory INTEGER NOT NULL DEFAULT 0,
    description TEXT, checked_at TEXT)`,
  `CREATE TABLE cross_repo_task (
    id INTEGER PRIMARY KEY, product_id TEXT REFERENCES product(id) ON DELETE CASCADE,
    origin_repository_id TEXT REFERENCES repository(id) ON DELETE SET NULL, origin_issue INTEGER, title TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'stopped')), created_at TEXT, closed_at TEXT)`,
  `CREATE TABLE job (
    id TEXT PRIMARY KEY, repository_id TEXT NOT NULL REFERENCES repository(id) ON DELETE CASCADE,
    cross_repo_task_id INTEGER REFERENCES cross_repo_task(id) ON DELETE SET NULL,
    executed_by_repository_id TEXT REFERENCES repository(id) ON DELETE SET NULL, job_key TEXT NOT NULL,
    issue_number INTEGER, pr_number INTEGER, stage TEXT, state TEXT NOT NULL CHECK (state IN ('active', 'waiting', 'done')),
    risk TEXT, round INTEGER, cost_usd REAL, started_at TEXT, updated_at TEXT, finished_at TEXT, source_mtime REAL,
    title TEXT, data TEXT,
    UNIQUE (repository_id, job_key))`,
  `CREATE TABLE job_wait (
    id INTEGER PRIMARY KEY, job_id TEXT NOT NULL REFERENCES job(id) ON DELETE CASCADE,
    waits_for_repository_id TEXT REFERENCES repository(id) ON DELETE CASCADE, waits_for_issue INTEGER,
    waits_for_job_id TEXT REFERENCES job(id) ON DELETE SET NULL, condition TEXT NOT NULL DEFAULT 'pr_merged',
    since TEXT, satisfied_at TEXT)`,
  `CREATE TABLE stage_event (
    id INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL REFERENCES job(id) ON DELETE CASCADE, stage TEXT NOT NULL,
    round INTEGER, entered_at TEXT, left_at TEXT)`,
  `CREATE TABLE round_check (
    id INTEGER PRIMARY KEY, job_id TEXT NOT NULL REFERENCES job(id) ON DELETE CASCADE, round INTEGER NOT NULL,
    kind TEXT NOT NULL, result TEXT, UNIQUE (job_id, round, kind))`,
  `CREATE TABLE agent_run (
    id INTEGER PRIMARY KEY, job_id TEXT NOT NULL REFERENCES job(id) ON DELETE CASCADE, role TEXT, started_at TEXT,
    heartbeat_at TEXT, ended_at TEXT, cost_usd REAL)`,
  `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)`,
  'CREATE INDEX job_by_repository ON job (repository_id)',
  'CREATE INDEX stage_event_by_job ON stage_event (job_id)',
];

const warn = (err) => {
  try { process.stderr.write(`index: ${String(err?.message ?? err).split('\n')[0]}\n`); } catch { /* nowhere to write */ }
};

// --- node:sqlite ---------------------------------------------------------------

let sqlite;

/**
 * node:sqlite, loaded once, without its "SQLite is an experimental feature" warning (and only that warning).
 * Throws when this Node does not have it.
 */
export function requireSqlite() {
  if (sqlite) return sqlite;
  const emit = process.emitWarning;
  process.emitWarning = function emitWarning(warning, ...rest) {
    const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
    const text = typeof warning === 'string' ? warning : warning?.message;
    if ((type ?? warning?.name) === 'ExperimentalWarning' && /sqlite/i.test(String(text))) return undefined;
    return Reflect.apply(emit, this, [warning, ...rest]);
  };
  try {
    sqlite = require('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
  return sqlite;
}

/** `{ ok: true }` when node:sqlite loads on this Node, else `{ ok: false, error }`. For `eminzo doctor`. */
export function probeSqlite() {
  try {
    const { DatabaseSync } = requireSqlite();
    new DatabaseSync(':memory:').close();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err) };
  }
}

// --- where ---------------------------------------------------------------------

/** The index file, or null when the index is off. A pure function of the environment. */
export function indexPath(env = process.env) {
  const set = env.EMINZO_INDEX_PATH;
  if (set === 'off') return null;
  if (set) return set;
  if (env.NODE_TEST_CONTEXT) return null; // the Node test runner: never write to the home folder
  return join(env.HOME || env.USERPROFILE || homedir(), '.eminzo', 'index.sqlite');
}

// --- open and schema -------------------------------------------------------------

const rows = (db, sql, ...args) => db.prepare(sql).all(...args);
const one = (db, sql, ...args) => db.prepare(sql).get(...args);

function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already closed by the failure */ }
    throw err;
  }
}

let warnedNewer = false;

/**
 * Makes sure the file has this engine's schema. `{ recreated }` when it is usable (recreated: this call created the tables), else null. A file with no `meta` table, or an older
 * schema_version, is recreated (only the tables this module owns are dropped). A NEWER version (written by a newer
 * engine) is left untouched and the index is unavailable for this process. A read error propagates: never a drop.
 */
function ensureSchema(db) {
  const stored = () => {
    const hasMeta = one(db, "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'meta'");
    if (!hasMeta) return null;
    const value = one(db, "SELECT value FROM meta WHERE key = 'schema_version'")?.value;
    const version = Number(value);
    return Number.isInteger(version) ? version : null;
  };
  const check = () => {
    const version = stored();
    if (version === SCHEMA_VERSION) return 'ok';
    return version !== null && version > SCHEMA_VERSION ? 'newer' : 'recreate';
  };
  let state = check();
  let recreated = false;
  if (state === 'recreate') {
    db.exec('PRAGMA foreign_keys = OFF'); // dropping tables in any order; a no-op inside a transaction, so set it first
    try {
      state = transaction(db, () => {
        const again = check(); // another factory may have migrated while we waited for the lock
        if (again !== 'recreate') return again;
        for (const name of TABLES) db.exec(`DROP TABLE IF EXISTS "${name}"`); // never a table of someone else
        for (const statement of SCHEMA) db.exec(statement);
        db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('schema_version', String(SCHEMA_VERSION));
        db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)').run('change_counter', '0');
        recreated = true;
        return 'ok';
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
  if (state === 'newer' && !warnedNewer) {
    warnedNewer = true;
    warn('the job index was written by a newer engine; leaving it untouched (update eminzo to use it)');
  }
  return state === 'ok' ? { recreated } : null;
}

/**
 * Opens the index (creating it, and its folder), or returns null when it is off or node:sqlite is missing.
 * The caller closes it with closeIndex. Never throws.
 */
export function openIndex(path = indexPath()) {
  if (!path) return null;
  let db = null;
  try {
    let DatabaseSync;
    try { ({ DatabaseSync } = requireSqlite()); } catch { return null; } // older Node: the index is simply unavailable
    mkdirSync(dirname(path), { recursive: true });
    db = new DatabaseSync(path);
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    db.exec('PRAGMA foreign_keys = ON');
    const schema = ensureSchema(db);
    if (!schema) { db.close(); return null; }
    return { db, path, recreated: schema.recreated };
  } catch (err) {
    warn(err);
    try { db?.close(); } catch { /* nothing to close */ }
    return null;
  }
}

export function closeIndex(handle) {
  try { handle?.db.close(); } catch { /* already closed */ }
}

/** Runs `fn(db)` on a fresh connection, closing it after. Null when the index is off or `fn` fails. */
function withIndex(fn, path) {
  const handle = openIndex(path);
  if (!handle) return null;
  try {
    return fn(handle.db, handle.path, handle);
  } catch (err) {
    warn(err);
    return null;
  } finally {
    closeIndex(handle);
  }
}

const bump = (db) => db.exec("UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'change_counter'");

// --- what goes in ----------------------------------------------------------------

const DONE = new Set(['merged', 'rejected']);
const WAITING = new Set(['needs-info', 'spec-review', 'awaiting-merge', 'needs-human']);

/** True while the job waits for an issue of another repository (`repo_wait`, see repo-wait.js): some entry is not satisfied. */
const waitsForRepository = (job) => Array.isArray(job?.repo_wait) && job.repo_wait.some((w) => w && typeof w === 'object' && w.state !== 'satisfied');

/** `done` for a finished job, `waiting` when it waits for a person, for the base branch or for another repository, else `active`. */
export function jobState(job) {
  if (DONE.has(job?.stage)) return 'done';
  if (WAITING.has(job?.stage) || job?.base_wait || waitsForRepository(job)) return 'waiting';
  return 'active';
}

/**
 * The repository id of a checkout: the lowercased `owner/name` of config.repo, else its folder name plus a short hash of
 * its absolute path (two checkouts called `app` must not collide).
 */
export function repositorySlug(config, root) {
  const match = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(config?.repo ?? ''));
  if (match) return match[1].toLowerCase();
  let real;
  try { real = realpathSync(String(root)); } catch { real = resolve(String(root)); } // a symlinked root is the same checkout
  const hash = createHash('sha256').update(real).digest('hex').slice(0, 8);
  return `${basename(real)}-${hash}`.toLowerCase();
}

/**
 * Appends to job.stage_log when the stage changed from `from` (the stage in the file being replaced: null for a
 * new job, undefined when it could not be read). A job saved before the log existed gets it seeded from `started`.
 * Mutates and returns the job's log.
 */
export function appendStageLog(job, from, at) {
  // A hand-edited log may hold anything: keep only well-formed entries (stageLogOf does the same). Never throws.
  job.stage_log = (Array.isArray(job.stage_log) ? job.stage_log : []).filter((e) => e && typeof e === 'object' && typeof e.stage === 'string');
  const log = job.stage_log;
  if (log.length === 0) {
    const first = typeof from === 'string' && from !== job.stage ? from : job.stage;
    log.push({ stage: first, round: first === job.stage ? job.round ?? null : null, at: job.started ?? at });
  }
  if (log[log.length - 1].stage !== job.stage) log.push({ stage: job.stage, round: job.round ?? null, at });
  return log;
}

/** The stage log of a job without touching it: its own, or one seeded from `started` and the current stage. */
export const stageLogOf = (job) => (Array.isArray(job.stage_log) && job.stage_log.length
  ? job.stage_log
  : [{ stage: job.stage, round: job.round ?? null, at: job.started ?? null }]);

/** The gate and every review lens of each round: rounds 1..n-1 from `history`, round n from the job itself. */
export function roundChecks(job) {
  const checks = [];
  const add = (round, gate, reviews) => {
    if (gate) checks.push({ round, kind: 'gate', result: String(gate) });
    for (const [lens, verdict] of Object.entries(reviews ?? {})) checks.push({ round, kind: `review:${lens}`, result: String(verdict) });
  };
  (Array.isArray(job.history) ? job.history : []).forEach((h, i) => add(i + 1, h?.gate, h?.reviews));
  if (job.round >= 1) add(job.round, job.gate, job.reviews);
  return checks;
}

const text = (v) => (v === undefined || v === null ? null : String(v));
const whole = (v) => (Number.isSafeInteger(v) ? v : null);

function ensureRepository(db, { root, config }, at) {
  const slug = repositorySlug(config, root);
  const name = slug.split('/').pop();
  db.prepare('INSERT INTO product (id, name, main_repository_id, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
    .run(slug, name, slug, at);
  db.prepare(`INSERT INTO repository (id, product_id, slug, role, local_path, has_factory, checked_at) VALUES (?, ?, ?, 'main', ?, 1, ?)
    ON CONFLICT(id) DO UPDATE SET local_path = excluded.local_path, has_factory = 1, checked_at = excluded.checked_at`)
    .run(slug, slug, slug, root, at);
  return slug;
}

// --- cross-repository tasks (derived from job.json only) ---------------------------------------------------------------

const slugOf = (v) => (typeof v === 'string' && /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(v) ? v.toLowerCase() : null);
const positive = (v) => (Number.isSafeInteger(v) && v > 0 ? v : null);

/** True for the job that asked other repositories for work: it has delegations, or its plan names a repository other than its own. */
export function isOriginJob(job, repoId) {
  if (job?.hosted !== undefined && job.hosted !== null) return false; // a hosted part is built for an origin, it is never one
  if (Array.isArray(job?.delegations) && job.delegations.some((d) => slugOf(d?.repo))) return true;
  const own = String(repoId).split('/').pop();
  return Array.isArray(job?.plan?.repositories) && job.plan.repositories.some((r) => typeof r?.name === 'string' && r.name.toLowerCase() !== own);
}

/** A related repository the job mentions (a provider, a delegation, an origin). A repository that is already known keeps its row. */
function ensureRelated(db, productId, slug) {
  db.prepare(`INSERT INTO repository (id, product_id, slug, role, local_path, has_factory) VALUES (?, ?, ?, 'related', NULL, 0)
    ON CONFLICT(id) DO NOTHING`).run(slug, productId, slug);
}

/**
 * The rows a job adds for cross-repository work, all derived from its job.json: `job_wait` (from repo_wait and the history repo_waits),
 * the related repository rows, the `cross_repo_task` of an origin job and the link of a job whose verified origin has its task on this
 * machine. A job without any of this leaves its rows (and an earlier link) alone.
 */
function writeCrossRepo(db, repoId, id, job) {
  const waits = [...(Array.isArray(job.repo_waits) ? job.repo_waits : []), ...(Array.isArray(job.repo_wait) ? job.repo_wait : [])]
    .filter((w) => w && typeof w === 'object' && slugOf(w.repo) && (positive(w.issue) || hostedWait(w)));
  db.prepare('DELETE FROM job_wait WHERE job_id = ?').run(id);
  const insertWait = db.prepare(`INSERT INTO job_wait (job_id, waits_for_repository_id, waits_for_issue, waits_for_job_id, condition, since, satisfied_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const w of waits) {
    const slug = slugOf(w.repo);
    ensureRelated(db, repoId, slug);
    // A wait on an issue finds the job that builds it here; a wait on a hosted job names that job (its row, once it exists).
    const local = hostedWait(w) ? one(db, 'SELECT id FROM job WHERE id = ?', `${repoId}:${w.job}`)?.id ?? null
      : one(db, `SELECT id FROM job WHERE repository_id = ? AND issue_number = ? AND json_extract(data, '$.hosted') IS NULL`, slug, w.issue)?.id ?? null;
    insertWait.run(id, slug, hostedWait(w) ? null : w.issue, local, text(w.condition) ?? 'pr_merged', text(w.since), w.state === 'satisfied' ? text(w.until ?? w.last_activity ?? w.since) : null);
  }
  for (const d of Array.isArray(job.delegations) ? job.delegations : []) if (slugOf(d?.repo)) ensureRelated(db, repoId, slugOf(d.repo));

  if (isOriginJob(job, repoId) && positive(job.issue)) {
    const status = job.stage === 'merged' ? 'done' : job.stage === 'rejected' ? 'stopped' : 'open';
    const closed = status === 'open' ? null : text(job.finished);
    const found = one(db, 'SELECT id FROM cross_repo_task WHERE origin_repository_id = ? AND origin_issue = ?', repoId, job.issue);
    let taskId = found?.id;
    if (taskId === undefined) {
      taskId = Number(db.prepare(`INSERT INTO cross_repo_task (product_id, origin_repository_id, origin_issue, title, status, created_at, closed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(repoId, repoId, job.issue, text(job.title), status, text(job.started), closed).lastInsertRowid);
    } else {
      db.prepare('UPDATE cross_repo_task SET title = ?, status = ?, closed_at = ? WHERE id = ?').run(text(job.title), status, closed, taskId);
    }
    db.prepare('UPDATE job SET cross_repo_task_id = ? WHERE id = ?').run(taskId, id);
    // The hosted jobs of this task (they belong to related repositories and are executed here) join it.
    db.prepare(`UPDATE job SET cross_repo_task_id = ? WHERE executed_by_repository_id = ? AND json_extract(data, '$.hosted.origin_job') = ?`).run(taskId, repoId, job.id);
    // The parts that were saved before this task existed on this machine find it now.
    db.prepare(`UPDATE job SET cross_repo_task_id = ? WHERE cross_repo_task_id IS NULL AND json_extract(data, '$.origin.issue') = ?
      AND lower(json_extract(data, '$.origin.repo')) = ?`).run(taskId, job.issue, repoId);
  }
  if (hostedSlug(job)) {
    const task = one(db, 'SELECT id FROM cross_repo_task WHERE origin_repository_id = ? AND origin_issue = ?', repoId, job.issue);
    if (task) db.prepare('UPDATE job SET cross_repo_task_id = ? WHERE id = ?').run(task.id, id);
    // A job that waited for this one before its row existed learns it now.
    for (const { wid, data } of rows(db, `SELECT w.id AS wid, j.data AS data FROM job_wait w JOIN job j ON j.id = w.job_id
        WHERE w.waits_for_job_id IS NULL AND w.waits_for_issue IS NULL AND w.waits_for_repository_id = ?`, hostedSlug(job))) {
      let waiting = null;
      try { waiting = JSON.parse(data); } catch { /* an unreadable job has no waits to link */ }
      const named = [...(waiting?.repo_waits ?? []), ...(waiting?.repo_wait ?? [])].some((w) => w?.job === job.id);
      if (named) db.prepare('UPDATE job_wait SET waits_for_job_id = ? WHERE id = ?').run(id, wid);
    }
  }
  const origin = slugOf(job.origin?.repo);
  if (origin && positive(job.origin?.issue)) {
    ensureRelated(db, repoId, origin);
    const task = one(db, 'SELECT id FROM cross_repo_task WHERE origin_repository_id = ? AND origin_issue = ?', origin, job.origin.issue);
    if (task) db.prepare('UPDATE job SET cross_repo_task_id = ? WHERE id = ?').run(task.id, id);
  }
}

/** The slug of the related repository a hosted job builds (job.json `hosted.repo`), or null for any other job. */
function hostedSlug(job) {
  const h = job?.hosted;
  return h !== null && typeof h === 'object' && !Array.isArray(h) ? slugOf(h.repo) : null;
}

/** True for a wait on a hosted job (`job`, no `issue`): see repo-wait.js. */
const hostedWait = (w) => typeof w?.job === 'string' && w.job !== '' && w.issue === undefined;

function writeJob(db, repoId, job, sourceMtime) {
  const id = `${repoId}:${job.id}`;
  // A hosted job belongs to the repository it changes and is executed by this one; its issue is the origin's (of this repository),
  // so it is not recorded as an issue of the related one.
  const owner = hostedSlug(job);
  if (owner) ensureRelated(db, repoId, owner);
  db.prepare(`INSERT INTO job (id, repository_id, cross_repo_task_id, executed_by_repository_id, job_key, issue_number, pr_number,
      stage, state, risk, round, cost_usd, started_at, updated_at, finished_at, source_mtime, title, data)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET repository_id = excluded.repository_id, executed_by_repository_id = excluded.executed_by_repository_id, issue_number = excluded.issue_number,
      pr_number = excluded.pr_number, stage = excluded.stage, state = excluded.state, risk = excluded.risk, round = excluded.round,
      cost_usd = excluded.cost_usd, started_at = excluded.started_at, updated_at = excluded.updated_at,
      finished_at = excluded.finished_at, source_mtime = excluded.source_mtime, title = excluded.title, data = excluded.data`)
    .run(id, owner ?? repoId, repoId, String(job.id), owner ? null : whole(job.issue), whole(job.pr), text(job.stage), jobState(job), text(job.intake?.risk),
      whole(job.round), Number.isFinite(job.cost_usd) ? job.cost_usd : null, text(job.started), text(job.updated), text(job.finished),
      Number.isFinite(sourceMtime) ? sourceMtime : null, text(job.title), JSON.stringify(job));

  writeCrossRepo(db, repoId, id, job);

  db.prepare('DELETE FROM stage_event WHERE job_id = ?').run(id);
  const log = stageLogOf(job).filter((e) => e && typeof e.stage === 'string');
  const insertEvent = db.prepare('INSERT INTO stage_event (job_id, stage, round, entered_at, left_at) VALUES (?, ?, ?, ?, ?)');
  log.forEach((e, i) => insertEvent.run(id, e.stage, whole(e.round), text(e.at), text(log[i + 1]?.at)));

  db.prepare('DELETE FROM round_check WHERE job_id = ?').run(id);
  const insertCheck = db.prepare('INSERT OR REPLACE INTO round_check (job_id, round, kind, result) VALUES (?, ?, ?, ?)');
  for (const c of roundChecks(job)) insertCheck.run(id, c.round, c.kind, c.result);
}

// --- public API --------------------------------------------------------------------

/**
 * Writes (or updates) the row of one job with its stage events and round checks. `ctx` is `{ root, config }` of the
 * checkout. When this call had to recreate the file (a schema change), `currentJobs()` (`[{ job, sourceMtime }]`, read
 * from the job folders) refills this checkout's repository so the product view is not empty; the other repositories
 * refill when their factories save a job or run `job index rebuild`. Returns true when it wrote. Never throws.
 */
export function indexJob(ctx, job, { sourceMtime = null, at = new Date().toISOString(), path, currentJobs } = {}) {
  return withIndex((db, file, handle) => transaction(db, () => {
    const repoId = ensureRepository(db, ctx, at);
    writeJob(db, repoId, job, sourceMtime);
    const marker = `needs_refill:${repoId}`;
    if (handle.recreated) db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(marker, '1');
    if (typeof currentJobs === 'function' && one(db, 'SELECT 1 AS found FROM meta WHERE key = ?', marker) && refillAttempt(file)) {
      // Best effort: a failure keeps the marker (the next save tries again, a few times per process) and never loses this job.
      db.exec('SAVEPOINT refill');
      try {
        for (const entry of currentJobs()) writeJob(db, repoId, entry.job, entry.sourceMtime ?? null);
        writeJob(db, repoId, job, sourceMtime); // the job being saved is newer than its file read above
        db.prepare('DELETE FROM meta WHERE key = ?').run(marker);
        db.exec('RELEASE refill');
      } catch (err) {
        db.exec('ROLLBACK TO refill');
        db.exec('RELEASE refill');
        warn(err);
      }
    }
    bump(db);
    return true;
  }), path) === true;
}

const REFILL_ATTEMPTS = 3;
const refills = new Map();
/** True while this process may still try a refill of the index at `file` (bounded, so a broken folder is not re-read forever). */
function refillAttempt(file) {
  const n = refills.get(file) ?? 0;
  if (n >= REFILL_ATTEMPTS) return false;
  refills.set(file, n + 1);
  return true;
}

/**
 * Brings this checkout's repository in line with the given jobs (read by the caller from the job folders): each job is
 * upserted (so waits, agent runs and a cross-repo task link survive) and only the rows whose job no longer exists on
 * disk are deleted. Returns how many jobs it indexed, or null when it could not. Never throws.
 */
export function rebuildJobs(ctx, jobs, { at = new Date().toISOString(), path } = {}) {
  return withIndex((db) => transaction(db, () => {
    const repoId = ensureRepository(db, ctx, at);
    // Hosted jobs first: the waits and the task link of the others find their rows.
    const ordered = [...jobs].sort((a, b) => Number(Boolean(hostedSlug(b.job))) - Number(Boolean(hostedSlug(a.job))));
    for (const { job, sourceMtime } of ordered) writeJob(db, repoId, job, sourceMtime ?? null);
    const keep = new Set(jobs.map(({ job }) => String(job.id)));
    for (const { job_key: key } of rows(db, 'SELECT job_key FROM job WHERE repository_id = ?', repoId)) {
      if (!keep.has(key)) db.prepare('DELETE FROM job WHERE repository_id = ? AND job_key = ?').run(repoId, key); // children cascade
    }
    // The hosted jobs this checkout runs belong to related repositories: they go when their job folder does.
    for (const { id } of rows(db, 'SELECT id FROM job WHERE executed_by_repository_id = ? AND repository_id != ?', repoId, repoId)) {
      if (!keep.has(id.slice(repoId.length + 1))) db.prepare('DELETE FROM job WHERE id = ?').run(id);
    }
    // A task whose origin job is gone from the disk goes with it (tasks are derived from the origin job's job.json).
    const origins = new Set(jobs.filter(({ job }) => isOriginJob(job, repoId)).map(({ job }) => job.issue));
    for (const { id, origin_issue: issue } of rows(db, 'SELECT id, origin_issue FROM cross_repo_task WHERE origin_repository_id = ?', repoId)) {
      if (!origins.has(issue)) db.prepare('DELETE FROM cross_repo_task WHERE id = ?').run(id); // jobs that pointed at it keep a NULL link
    }
    bump(db);
    return jobs.length;
  }), path);
}

/** The change counter: it grows with every write, so a reader can tell the index moved. Null when unavailable. */
export function changeCounter(path) {
  return withIndex((db) => Number(one(db, "SELECT value FROM meta WHERE key = 'change_counter'")?.value ?? 0), path);
}

/** `{ path, schemaVersion, changeCounter, jobs }`, or null when the index is off or unavailable. */
export function indexStatus(path) {
  return withIndex((db, file) => ({
    path: file,
    schemaVersion: Number(one(db, "SELECT value FROM meta WHERE key = 'schema_version'")?.value),
    changeCounter: Number(one(db, "SELECT value FROM meta WHERE key = 'change_counter'")?.value ?? 0),
    jobs: one(db, 'SELECT COUNT(*) AS n FROM job').n,
  }), path);
}
