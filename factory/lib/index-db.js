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
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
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

/** `done` for a finished job, `waiting` when it waits for a person or for the base branch, else `active`. */
export function jobState(job) {
  if (DONE.has(job?.stage)) return 'done';
  if (WAITING.has(job?.stage) || job?.base_wait) return 'waiting';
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

function writeJob(db, repoId, job, sourceMtime) {
  const id = `${repoId}:${job.id}`;
  db.prepare(`INSERT INTO job (id, repository_id, cross_repo_task_id, executed_by_repository_id, job_key, issue_number, pr_number,
      stage, state, risk, round, cost_usd, started_at, updated_at, finished_at, source_mtime, title, data)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET executed_by_repository_id = excluded.executed_by_repository_id, issue_number = excluded.issue_number,
      pr_number = excluded.pr_number, stage = excluded.stage, state = excluded.state, risk = excluded.risk, round = excluded.round,
      cost_usd = excluded.cost_usd, started_at = excluded.started_at, updated_at = excluded.updated_at,
      finished_at = excluded.finished_at, source_mtime = excluded.source_mtime, title = excluded.title, data = excluded.data`)
    .run(id, repoId, repoId, String(job.id), whole(job.issue), whole(job.pr), text(job.stage), jobState(job), text(job.intake?.risk),
      whole(job.round), Number.isFinite(job.cost_usd) ? job.cost_usd : null, text(job.started), text(job.updated), text(job.finished),
      Number.isFinite(sourceMtime) ? sourceMtime : null, text(job.title), JSON.stringify(job));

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
    for (const { job, sourceMtime } of jobs) writeJob(db, repoId, job, sourceMtime ?? null);
    const keep = new Set(jobs.map(({ job }) => String(job.id)));
    for (const { job_key: key } of rows(db, 'SELECT job_key FROM job WHERE repository_id = ?', repoId)) {
      if (!keep.has(key)) db.prepare('DELETE FROM job WHERE repository_id = ? AND job_key = ?').run(repoId, key); // children cascade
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

// --- what the web confirmed (eminzo sync) -------------------------------------------
//
// sync_confirmed keeps, per paired workspace and job, the last `updated` the web acknowledged (no copy of the payload).
// It is created on first use with IF NOT EXISTS and is not in TABLES or SCHEMA: SCHEMA_VERSION does not change, a
// recreation of the index does not drop it, and writing it never moves change_counter. `job_ref` is the job's identity in
// the web, `owner/name#issue` in lower case. Losing the file only makes every job pending again (a resend reuses the
// same event_id, so the web does not duplicate).

const CONFIRMED = `CREATE TABLE IF NOT EXISTS sync_confirmed (
  workspace_id TEXT NOT NULL, job_ref TEXT NOT NULL, updated TEXT NOT NULL, PRIMARY KEY (workspace_id, job_ref))`;

/** `Map<job_ref, updated>` of what `workspaceId` confirmed, or null when the index is unavailable. Never throws. */
export function confirmedFor(workspaceId, path) {
  return withIndex((db) => {
    db.exec(CONFIRMED);
    const map = new Map();
    for (const row of rows(db, 'SELECT job_ref, updated FROM sync_confirmed WHERE workspace_id = ?', String(workspaceId))) map.set(row.job_ref, row.updated);
    return map;
  }, path);
}

/**
 * Records that `workspaceId` confirmed each `{ job_ref, updated }` (a later `updated` never goes back). True when it
 * wrote, false when the index is unavailable. Never throws.
 */
export function confirm(workspaceId, entries, path) {
  return withIndex((db) => {
    db.exec(CONFIRMED);
    return transaction(db, () => {
      const upsert = db.prepare(`INSERT INTO sync_confirmed (workspace_id, job_ref, updated) VALUES (?, ?, ?)
        ON CONFLICT(workspace_id, job_ref) DO UPDATE SET updated = excluded.updated WHERE excluded.updated > sync_confirmed.updated`);
      for (const { job_ref: ref, updated } of entries) upsert.run(String(workspaceId), String(ref), String(updated));
      return true;
    });
  }, path) === true;
}

/**
 * Forgets what `workspaceId` confirmed, so every job is pending again (a new pairing: the backfill). An index file that
 * does not exist has nothing to forget and is not created. True when done. Never throws.
 */
export function clearConfirmed(workspaceId, path = indexPath()) {
  if (!path || !existsSync(path)) return true;
  return withIndex((db) => {
    db.exec(CONFIRMED);
    db.prepare('DELETE FROM sync_confirmed WHERE workspace_id = ?').run(String(workspaceId));
    return true;
  }, path) === true;
}

// --- where each job goes (eminzo sync use) ----------------------------------------
//
// sync_destination keeps, per job (`job_ref`, `owner/name#issue` in lower case), the one workspace it goes to: the active
// workspace when the save hook first saw it, or when it first entered a batch to the active workspace. A mark is written
// once: it changes only when `eminzo sync forget` releases the workspace's marks (releaseWorkspaces) or when the mark names
// a workspace no pairing has any more (an orphan: claimDestination replaces it). Like sync_confirmed it is created on use,
// outside TABLES and SCHEMA (SCHEMA_VERSION and change_counter do not move); losing the index loses the marks and what was
// confirmed together, and the jobs take the active workspace again on their first send.

const DESTINATION = `CREATE TABLE IF NOT EXISTS sync_destination (
  job_ref TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, marked_at TEXT NOT NULL)`;

/** `Map<job_ref, workspace_id>` of every mark, or null when the index is unavailable. Never throws. */
export function destinationsFor(path) {
  return withIndex((db) => {
    db.exec(DESTINATION);
    const map = new Map();
    for (const row of rows(db, 'SELECT job_ref, workspace_id FROM sync_destination')) map.set(row.job_ref, row.workspace_id);
    return map;
  }, path);
}

/**
 * Marks each of `refs` with `workspaceId` unless it has a mark already (which stays). `known` (an array of workspace ids,
 * the ones of every pairing in sync.json) makes a mark naming a workspace outside it an orphan that is replaced. Returns the Set of the `refs` whose
 * mark is now `workspaceId` (the new ones and the ones that already were), or null when the index is unavailable. Never
 * throws.
 */
export function claimDestination(workspaceId, refs, at = new Date().toISOString(), path, known = null) {
  return withIndex((db) => {
    db.exec(DESTINATION);
    return transaction(db, () => {
      const ids = known === null ? null : [...new Set(known.map(String))];
      const insert = db.prepare(ids === null
        ? `INSERT INTO sync_destination (job_ref, workspace_id, marked_at) VALUES (?, ?, ?)
          ON CONFLICT(job_ref) DO NOTHING`
        : `INSERT INTO sync_destination (job_ref, workspace_id, marked_at) VALUES (?, ?, ?)
          ON CONFLICT(job_ref) DO UPDATE SET workspace_id = excluded.workspace_id, marked_at = excluded.marked_at
          WHERE sync_destination.workspace_id NOT IN (${ids.map(() => '?').join(', ') || "''"})`);
      const read = db.prepare('SELECT workspace_id FROM sync_destination WHERE job_ref = ?');
      const mine = new Set();
      for (const ref of refs) {
        insert.run(String(ref), String(workspaceId), String(at), ...(ids ?? []));
        if (read.get(String(ref))?.workspace_id === String(workspaceId)) mine.add(String(ref));
      }
      return mine;
    });
  }, path);
}

/**
 * Releases the jobs of `workspaceIds` (a forgotten pairing): deletes their marks from sync_destination, so each job takes
 * the active workspace again on the next send, and what they confirmed from sync_confirmed. Returns the number of jobs
 * whose mark was deleted, or null when the index is unavailable. An index file that does not exist has nothing to release
 * (0) and is not created. Never throws.
 */
export function releaseWorkspaces(workspaceIds, path = indexPath()) {
  const ids = [...new Set(workspaceIds.map(String))];
  if (!ids.length || !path || !existsSync(path)) return path ? 0 : null;
  return withIndex((db) => {
    db.exec(DESTINATION);
    db.exec(CONFIRMED);
    return transaction(db, () => {
      let released = 0;
      const marks = db.prepare('DELETE FROM sync_destination WHERE workspace_id = ?');
      const confirmed = db.prepare('DELETE FROM sync_confirmed WHERE workspace_id = ?');
      for (const id of ids) {
        released += Number(marks.run(id).changes);
        confirmed.run(id);
      }
      return released;
    });
  }, path);
}

// --- what each workspace decided about each repository (eminzo sync share) ----------------------
//
// sync_repository keeps, per paired workspace and repository (`owner/name` in lower case), the local switch (`switch`:
// null when nobody set it, which sends as before; `on` or `off`, set by `eminzo sync share [--off]`), the last state read
// from GET /v1/sync/repositories (`registered`, `pending`, `declined` or `none`) and when it was shared from this
// computer (`shared_at`). The `related` column of older index files is no longer written or read (nothing is sent
// about `related_repos` any more); it stays in the table so existing files keep working. Like sync_confirmed it is created on
// use, outside TABLES and SCHEMA, and SCHEMA_VERSION does not change. It is never a queue: what is pending is computed on
// each run, so a declined repository has nothing to drop and a later registration sends its jobs the normal way.

const REPOSITORY_STATE = `CREATE TABLE IF NOT EXISTS sync_repository (
  workspace_id TEXT NOT NULL, repo TEXT NOT NULL,
  "switch" TEXT CHECK ("switch" IS NULL OR "switch" IN ('on', 'off')),
  state TEXT NOT NULL DEFAULT 'none' CHECK (state IN ('registered', 'pending', 'declined', 'none')),
  related TEXT, shared_at TEXT, read_at TEXT, PRIMARY KEY (workspace_id, repo))`;

const REPO_STATES = new Set(['registered', 'pending', 'declined', 'none']);
const GITHUB_SLUG = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}$/;

/**
 * `Map<repo, { switch, state, shared_at, read_at }>` of what is kept for `workspaceId`, or null when the index is
 * unavailable. Never throws.
 */
export function repoStatesFor(workspaceId, path) {
  return withIndex((db) => {
    db.exec(REPOSITORY_STATE);
    const map = new Map();
    for (const row of rows(db, 'SELECT repo, "switch", state, shared_at, read_at FROM sync_repository WHERE workspace_id = ?', String(workspaceId))) {
      map.set(row.repo, { switch: row.switch ?? null, state: row.state, shared_at: row.shared_at ?? null, read_at: row.read_at ?? null });
    }
    return map;
  }, path);
}

/** Sets the switch (`on`, `off` or null) of each repository for `workspaceId`. True when it wrote. Never throws. */
export function setSwitch(workspaceId, repos, value, path) {
  if (value !== null && value !== 'on' && value !== 'off') return false;
  return withIndex((db) => {
    db.exec(REPOSITORY_STATE);
    return transaction(db, () => {
      const upsert = db.prepare(`INSERT INTO sync_repository (workspace_id, repo, "switch") VALUES (?, ?, ?)
        ON CONFLICT(workspace_id, repo) DO UPDATE SET "switch" = excluded."switch"`);
      for (const repo of repos) upsert.run(String(workspaceId), String(repo).toLowerCase(), value);
      return true;
    });
  }, path) === true;
}

/**
 * Records a request the web accepted for `repo`: its state (`registered` or `pending`) and when. True when it wrote. Never throws.
 */
export function recordShared(workspaceId, repo, { state, at = new Date().toISOString() }, path) {
  if (!REPO_STATES.has(state)) return false;
  return withIndex((db) => {
    db.exec(REPOSITORY_STATE);
    db.prepare(`INSERT INTO sync_repository (workspace_id, repo, state, shared_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(workspace_id, repo) DO UPDATE SET state = excluded.state, shared_at = excluded.shared_at`)
      .run(String(workspaceId), String(repo).toLowerCase(), state, String(at));
    return true;
  }, path) === true;
}

/** The state of `repo` in a GET /v1/sync/repositories answer: `registered` wins over `pending`, which wins over `declined`. */
export function remoteState(remote, repo) {
  const has = (list) => (Array.isArray(list) ? list : []).some((r) => r.host === 'github.com' && `${r.owner}/${r.name}`.toLowerCase() === repo);
  if (has(remote?.repositories)) return 'registered';
  if (has(remote?.pending)) return 'pending';
  if (has(remote?.declined)) return 'declined';
  return 'none';
}

/**
 * Records the state of each repository from a GET /v1/sync/repositories answer (`remote`, as remoteOf returns it): every
 * repository in `pending` or `declined`, every one that already has a row and every GitHub repository with jobs in the
 * index. A row that is in no list becomes `none`. The switch and `shared_at` are kept. True when it wrote.
 * Never throws.
 */
export function recordRemoteStates(workspaceId, remote, at = new Date().toISOString(), path) {
  return withIndex((db) => {
    db.exec(REPOSITORY_STATE);
    return transaction(db, () => {
      const slugs = (list) => (Array.isArray(list) ? list : []).filter((r) => r.host === 'github.com').map((r) => `${r.owner}/${r.name}`.toLowerCase());
      const repos = new Set([...slugs(remote?.pending), ...slugs(remote?.declined)]);
      for (const { repo } of rows(db, 'SELECT repo FROM sync_repository WHERE workspace_id = ?', String(workspaceId))) repos.add(repo);
      for (const { id } of rows(db, 'SELECT DISTINCT repository_id AS id FROM job')) if (GITHUB_SLUG.test(String(id))) repos.add(String(id));
      const upsert = db.prepare(`INSERT INTO sync_repository (workspace_id, repo, state, read_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(workspace_id, repo) DO UPDATE SET state = excluded.state, read_at = excluded.read_at`);
      for (const repo of repos) upsert.run(String(workspaceId), repo, remoteState(remote, repo), String(at));
      return true;
    });
  }, path) === true;
}
